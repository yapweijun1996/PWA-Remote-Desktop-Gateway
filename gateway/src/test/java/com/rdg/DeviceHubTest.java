package com.rdg;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

class DeviceHubTest {
    @TempDir Path dir;
    Fixtures.Time clock=new Fixtures.Time();
    DeviceRegistry registry;DeviceHub hub;

    /** Behaves like Tomcat's socket: closing it calls onClose at once, on the closing thread. */
    static final class Peer implements DeviceHub.Channel {
        final List<String> received=new ArrayList<>();boolean closed;DeviceHub.Connection connection;Runnable closing=()->{};
        /** Writing a message with this text fails: the socket closes and, unless {@code silent}, the write throws. */
        String failing;boolean silent;
        public void send(String json) {
            if(closed)throw new IllegalStateException();
            if(failing==null||!json.contains(failing)){received.add(json);return;}
            close();if(!silent)throw new IllegalStateException();
        }
        public void close(){if(closed)return;closed=true;closing.run();if(connection!=null)connection.onClose();}
    }
    record Device(String id,KeyPair keys){}

    @BeforeEach void open() throws Exception {registry=new DeviceRegistry(dir.resolve("reg"),clock);hub=new DeviceHub(registry,clock);}
    @AfterEach void close() throws Exception {registry.close();}

    Device pair(String owner,String label) throws Exception {
        var kp=KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        return new Device(registry.redeem(registry.issue(owner,label,"macos").code(),Base64.getEncoder().encodeToString(kp.getPublic().getEncoded()),"src-"+label),kp);
    }
    String nonceOf(Peer peer)throws Exception{JsonNode m=Config.JSON.readTree(peer.received.get(peer.received.size()-1));assertEquals("challenge",m.path("t").asText());return m.path("nonce").asText();}
    String sign(KeyPair keys,String nonceB64)throws Exception{var s=Signature.getInstance("Ed25519");s.initSign(keys.getPrivate());s.update(Base64.getDecoder().decode(nonceB64));return Base64.getEncoder().encodeToString(s.sign());}
    DeviceHub.Connection connect(Device d,Peer peer)throws Exception {
        var c=hub.open(peer);peer.connection=c;c.onMessage("{\"t\":\"hello\",\"deviceId\":\""+d.id()+"\"}");
        c.onMessage("{\"t\":\"proof\",\"signature\":\""+sign(d.keys(),nonceOf(peer))+"\"}");return c;
    }

    @Test void verifiedAgentBecomesOnlineThenOfflineWhenHeartbeatIsStale() throws Exception {
        var d=pair("o","Mac");assertEquals("UNKNOWN",hub.status(d.id()));
        var peer=new Peer();var c=connect(d,peer);
        assertEquals("{\"t\":\"ready\",\"metrics\":1}",peer.received.get(1));assertEquals("ONLINE",hub.status(d.id()));
        clock.advance(DeviceHub.HEARTBEAT_STALE.toSeconds()+1);assertEquals("OFFLINE",hub.status(d.id()));
        c.onMessage("{\"t\":\"heartbeat\"}");assertEquals("ONLINE",hub.status(d.id()));
        c.onClose();assertEquals("UNKNOWN",hub.status(d.id()));
    }

    @Test void wrongKeyUnknownDeviceAndMalformedMessagesAreDropped() throws Exception {
        var d=pair("o","Mac");
        var other=KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        var peer=new Peer();var c=hub.open(peer);c.onMessage("{\"t\":\"hello\",\"deviceId\":\""+d.id()+"\"}");
        c.onMessage("{\"t\":\"proof\",\"signature\":\""+sign(other,nonceOf(peer))+"\"}");
        assertTrue(peer.closed);assertEquals("UNKNOWN",hub.status(d.id()));
        var p2=new Peer();var c2=hub.open(p2);c2.onMessage("{\"t\":\"hello\",\"deviceId\":\"dev_"+"a".repeat(24)+"\"}");
        c2.onMessage("{\"t\":\"proof\",\"signature\":\""+sign(other,nonceOf(p2))+"\"}");assertTrue(p2.closed);
        for(String bad:new String[]{"not json","{\"t\":\"hello\",\"deviceId\":\"../etc\"}","{\"t\":\"proof\",\"signature\":\"x\"}","{\"t\":\"heartbeat\"}","[]","x".repeat(5000)}) {
            var p=new Peer();hub.open(p).onMessage(bad);assertTrue(p.closed,bad.length()>40?"oversized":bad);
        }
        var p3=new Peer();var c3=hub.open(p3);c3.onMessage("{\"t\":\"hello\",\"deviceId\":\""+d.id()+"\"}");c3.onMessage("{\"t\":\"proof\",\"signature\":\"%%%\"}");assertTrue(p3.closed);
    }

    @Test void proofReplayWithAFreshNonceFailsAndHandshakeTimesOut() throws Exception {
        var d=pair("o","Mac");var p1=new Peer();var c1=hub.open(p1);c1.onMessage("{\"t\":\"hello\",\"deviceId\":\""+d.id()+"\"}");
        String oldSignature=sign(d.keys(),nonceOf(p1));
        var p2=new Peer();var c2=hub.open(p2);c2.onMessage("{\"t\":\"hello\",\"deviceId\":\""+d.id()+"\"}");
        c2.onMessage("{\"t\":\"proof\",\"signature\":\""+oldSignature+"\"}");assertTrue(p2.closed,"a signature for another nonce is refused");
        assertFalse(p1.closed);clock.advance(DeviceHub.HANDSHAKE_TIMEOUT.toSeconds()+1);hub.sweep();assertTrue(p1.closed,"unfinished handshake is closed");
    }

    static final class Recorder implements DeviceHub.Sink {
        final List<String> texts=new ArrayList<>();int binaries,closed;
        public void text(String json){texts.add(json);}
        public void binary(java.nio.ByteBuffer frame){binaries++;}
        public void closed(){closed++;}
    }

    @Test void newerVerifiedConnectionReplacesTheOldOneAndEndsItsSession() throws Exception {
        var d=pair("o","Mac");var first=new Peer();var second=new Peer();
        var c1=connect(d,first);var sink=new Recorder();hub.attach(d.id(),sink);
        connect(d,second);
        assertTrue(first.closed);assertFalse(second.closed);assertEquals("ONLINE",hub.status(d.id()));assertEquals(1,sink.closed,"the session on the replaced connection ends");
        c1.onClose();assertEquals("ONLINE",hub.status(d.id()),"closing the replaced connection does not take the device offline");
    }

    @Test void attachNeedsAnOnlineDeviceAndIsExclusive() throws Exception {
        var d=pair("o","Mac");
        assertEquals("AGENT_UNAVAILABLE",assertThrows(Failure.class,()->hub.attach(d.id(),new Recorder())).code,"not connected");
        var peer=new Peer();connect(d,peer);
        var link=hub.attach(d.id(),new Recorder());
        assertEquals("CONTROL_BUSY",assertThrows(Failure.class,()->hub.attach(d.id(),new Recorder())).code,"one controller per device");
        link.send("{\"t\":\"k\"}");assertEquals("{\"t\":\"k\"}",peer.received.get(peer.received.size()-1));
        clock.advance(DeviceHub.HEARTBEAT_STALE.toSeconds()+1);
        link.end();
        assertEquals("AGENT_UNAVAILABLE",assertThrows(Failure.class,()->hub.attach(d.id(),new Recorder())).code,"stale heartbeat is not ONLINE");
    }

    @Test void sessionTrafficIsForwardedAndLateTrafficAfterEndNeverReachesTheNextSession() throws Exception {
        var d=pair("o","Mac");var peer=new Peer();var c=connect(d,peer);
        var one=new Recorder();var link=hub.attach(d.id(),one);
        c.onMessage("{\"t\":\"status\",\"x\":1}");c.onBinary(java.nio.ByteBuffer.allocate(20));c.onMessage("{\"t\":\"heartbeat\"}");
        assertEquals(List.of("{\"t\":\"status\",\"x\":1}"),one.texts,"heartbeats stay in the hub");assertEquals(1,one.binaries);
        link.end();assertEquals("{\"t\":\"end\"}",peer.received.get(peer.received.size()-1));
        assertThrows(IllegalStateException.class,()->link.send("{\"t\":\"k\"}"),"an ended link cannot send; nothing is queued");
        assertEquals("CONTROL_BUSY",assertThrows(Failure.class,()->hub.attach(d.id(),new Recorder())).code,"busy until the agent confirms");
        c.onBinary(java.nio.ByteBuffer.allocate(20));c.onMessage("{\"t\":\"status\",\"x\":2}");   // still in flight from the old session
        assertEquals(1,one.binaries);assertEquals(1,one.texts.size());assertFalse(peer.closed,"late traffic is discarded, not a violation");
        c.onMessage("{\"t\":\"ended\"}");
        var two=new Recorder();hub.attach(d.id(),two);
        assertTrue(two.texts.isEmpty());assertEquals(0,two.binaries);assertEquals(0,one.closed);
    }

    @Test void anAgentThatNeverConfirmsTheEndIsDropped() throws Exception {
        var d=pair("o","Mac");var peer=new Peer();connect(d,peer);
        hub.attach(d.id(),new Recorder()).end();
        clock.advance(DeviceHub.ENDING_TIMEOUT.toSeconds()+1);hub.sweep();
        assertTrue(peer.closed);assertEquals("UNKNOWN",hub.status(d.id()));
    }

    /** A slow browser delays everything behind the video on the device's socket, its ping included; the receipt goes the other way. */
    @Test void deliveredSessionTrafficIsAcknowledgedAtABoundedRateAndSilenceNeverIs() throws Exception {
        String alive="{\"t\":\"alive\"}";var d=pair("o","Mac");var peer=new Peer();var c=connect(d,peer);
        java.util.function.LongSupplier receipts=()->peer.received.stream().filter(alive::equals).count();
        clock.advance(60);c.onMessage("{\"t\":\"heartbeat\"}");assertEquals(0,receipts.getAsLong(),"an idle device is not acknowledged: its pings are answered");
        var seen=new ArrayList<Long>();
        var link=hub.attach(d.id(),new DeviceHub.Sink() {
            public void text(String json){}
            public void binary(java.nio.ByteBuffer frame){seen.add(receipts.getAsLong());}
            public void closed(){}
        });
        c.onBinary(java.nio.ByteBuffer.allocate(20));assertEquals(0,receipts.getAsLong(),"none at the start of a session");
        clock.advance(DeviceHub.RECEIPT_INTERVAL.toSeconds());assertEquals(0,receipts.getAsLong(),"time alone sends nothing, so a dead link stays silent");
        c.onBinary(java.nio.ByteBuffer.allocate(20));assertEquals(1,receipts.getAsLong());assertEquals(List.of(0L,0L),seen,"only after the browser has taken the message");
        for(int n=0;n<100;n++)c.onBinary(java.nio.ByteBuffer.allocate(20));assertEquals(1,receipts.getAsLong(),"not one per frame");
        clock.advance(DeviceHub.RECEIPT_INTERVAL.toSeconds());c.onMessage("{\"t\":\"status\",\"secureInput\":false,\"sent\":1}");assertEquals(2,receipts.getAsLong(),"text counts too");
        clock.advance(DeviceHub.RECEIPT_INTERVAL.toSeconds());link.end();c.onBinary(java.nio.ByteBuffer.allocate(20));
        assertEquals(2,receipts.getAsLong(),"nothing after the end of the session");assertEquals("{\"t\":\"end\"}",peer.received.get(peer.received.size()-1));
    }

    /** The gateway's clock can be set back during a session; an agent that hears nothing until it has caught up drops a healthy link. */
    @Test void aClockThatIsSetBackDoesNotPauseTheReceipts() throws Exception {
        String alive="{\"t\":\"alive\"}";var d=pair("o","Mac");var peer=new Peer();var c=connect(d,peer);hub.attach(d.id(),new Recorder());
        java.util.function.IntSupplier afterAFrame=()->{c.onBinary(java.nio.ByteBuffer.allocate(20));return Collections.frequency(peer.received,alive);};
        clock.advance(DeviceHub.RECEIPT_INTERVAL.toSeconds());assertEquals(1,afterAFrame.getAsInt());
        clock.now=clock.now.minusSeconds(20);assertEquals(2,afterAFrame.getAsInt(),"at once, not 25 s later");
        assertEquals(2,afterAFrame.getAsInt(),"still not one per frame");
        clock.advance(DeviceHub.RECEIPT_INTERVAL.toSeconds());assertEquals(3,afterAFrame.getAsInt());
    }

    interface Ending {void run(Device d,Peer peer,DeviceHub.Connection c,DeviceHub.Link link) throws Exception;}

    /** A sink ends a desktop, which takes other locks and may wait for a browser: with the hub lock held, every other device would wait too. */
    @Test void howeverASessionEndsItsSinkIsToldOnceAndNeverUnderTheHubLock() throws Exception {
        String key="{\"t\":\"k\"}";var ways=new LinkedHashMap<String,Ending>();
        ways.put("the device dials in again",(d,peer,c,link)->connect(d,new Peer()));
        ways.put("the device dials in again and is lost at once",(d,peer,c,link)->{var next=new Peer();next.failing="ready";assertThrows(IllegalStateException.class,()->connect(d,next));});
        ways.put("an oversized message",(d,peer,c,link)->c.onMessage("x".repeat(AgentPolicy.MAX_TEXT+1)));
        ways.put("a message in the wrong state",(d,peer,c,link)->c.onMessage("{\"t\":\"ended\"}"));
        ways.put("a receipt that cannot be written",(d,peer,c,link)->{peer.failing="alive";clock.advance(DeviceHub.RECEIPT_INTERVAL.toSeconds());c.onBinary(java.nio.ByteBuffer.allocate(20));});
        ways.put("input that cannot be written",(d,peer,c,link)->{peer.failing=key;assertThrows(IllegalStateException.class,()->link.send(key));});
        ways.put("input that is lost without an error",(d,peer,c,link)->{peer.failing=key;peer.silent=true;link.send(key);});
        for(var way:ways.entrySet()) {
            var d=pair("o",way.getKey());var peer=new Peer();var c=connect(d,peer);var underTheLock=new ArrayList<Boolean>();
            var link=hub.attach(d.id(),new DeviceHub.Sink() {
                public void text(String json){}
                public void binary(java.nio.ByteBuffer frame){}
                public void closed(){underTheLock.add(Thread.holdsLock(hub));}
            });
            way.getValue().run(d,peer,c,link);assertEquals(List.of(false),underTheLock,way.getKey());
        }
    }

    /** Link.end runs while its desktop is locked. Ending another desktop from there could wait for a thread that waits for the first one. */
    @Test void endingALinkLeavesOtherSessionsToTheThreadThatEndedThem() throws Exception {
        var a=pair("o","MacA");var b=pair("o","MacB");connect(a,new Peer());var cb=connect(b,new Peer());
        var link=hub.attach(a.id(),new Recorder());var other=new Recorder();hub.attach(b.id(),other);
        synchronized(hub){cb.onClose();}   // MacB is lost and its own thread has not told the session yet
        link.end();assertEquals(0,other.closed);
        hub.sweep();assertEquals(1,other.closed);
    }

    Sessions sessions(Config config,Audit audit) {var s=new Sessions(config,clock,clock.nano::get,audit);s.useRegistry(registry);return s;}
    /** Admitted for a browser of its own, not yet linked to the device. */
    Sessions.Desktop desktop(Sessions sessions,Device d) {
        var app=sessions.bootstrap(new AccessVerifier.Identity("o",clock.instant().plusSeconds(3600)),null).getValue();
        return sessions.begin(app,sessions.intent(app,d.id(),"control","mac-native",DisplayQuality.BALANCED.id,"agent").id,"agent");
    }

    /**
     * Two Macs in session: one dials in again while the other's viewer ends. The first thread holds the hub lock and has a desktop to
     * end; the second is ending a desktop and wants the hub lock. If each waits for the other, the gateway answers nobody any more.
     */
    @Test void aReturningDeviceAndAnEndingSessionNeverWaitForEachOther() throws Exception {
        var a=pair("o","MacA");var b=pair("o","MacB");var replaced=new Peer();connect(a,replaced);connect(b,new Peer());
        var config=Fixtures.config(dir.resolve("gateway"),4822,"https://gateway.fixture.test");
        try(var audit=new Audit(config.stateDir(),clock,config.nodeId())) {
            var sessions=sessions(config,audit);var desktops=List.of(desktop(sessions,a),desktop(sessions,b));
            for(var desktop:desktops) {   // wired as in AgentRelay: a lost device ends the desktop, an ended desktop ends the link
                var link=hub.attach(desktop.device,new DeviceHub.Sink() {
                    public void text(String json){}
                    public void binary(java.nio.ByteBuffer frame){}
                    public void closed(){desktop.end("DISCONNECTED");}
                });
                desktop.attachUpstream(link::end);
            }
            var ending=new Thread(()->sessions.endDesktop(desktops.get(1).app,"USER_ENDED"));
            var returning=new Thread(()->{try{connect(a,new Peer());}catch(Exception e){throw new AssertionError(e);}});
            var threads=java.lang.management.ManagementFactory.getThreadMXBean();
            replaced.closing=()->{   // in the returning thread, with the hub lock held: go on once the other thread wants that lock
                ending.start();
                for(int n=0;n<10_000&&threads.getThreadInfo(ending.getId()).getLockOwnerId()!=returning.getId();n++)java.util.concurrent.locks.LockSupport.parkNanos(1_000_000);
            };
            ending.setDaemon(true);returning.setDaemon(true);returning.start();returning.join(10_000);ending.join(10_000);
            assertFalse(returning.isAlive()||ending.isAlive(),"each waits for a lock that the other one holds");
            for(var desktop:desktops)assertTrue(desktop.ended.get());
            assertEquals("ONLINE",hub.status(a.id()));
        }
    }

    /** The viewer gives up after the session was admitted and before the link to the Mac exists, so there was nothing to end yet. */
    @Test void aSessionCancelledWhileConnectingNeverStartsOnTheDevice() throws Exception {
        System.setProperty("jdk.httpclient.allowRestrictedHeaders","host");   // read once, when AgentRelay starts the JDK client; the gateway tests need it
        var d=pair("o","Mac");var peer=new Peer();var c=connect(d,peer);
        var config=Fixtures.config(dir.resolve("gateway"),4822,"https://gateway.fixture.test");
        try(var audit=new Audit(config.stateDir(),clock,config.nodeId())) {
            var desktop=desktop(sessions(config,audit),d);var relay=new AgentRelay(config,desktop,null,new AgentPolicy(desktop));
            desktop.pending(relay);desktop.end("USER_ENDED");
            var failure=assertThrows(Failure.class,()->relay.connectDevice(hub,d.id()));
            assertEquals(List.of("{\"t\":\"end\"}"),peer.received.subList(2,peer.received.size()),"after challenge and ready: no hello, so no capture");
            assertEquals("SESSION_EXPIRED",failure.code);
            c.onMessage("{\"t\":\"ended\"}");assertDoesNotThrow(()->hub.attach(d.id(),new Recorder()),"the Mac is free for the next viewer");
        }
    }

    @Test void sessionTrafficOutsideASessionIsAViolationAndDeviceLossClosesTheSink() throws Exception {
        var d=pair("o","Mac");var peer=new Peer();var c=connect(d,peer);
        c.onBinary(java.nio.ByteBuffer.allocate(20));assertTrue(peer.closed,"video with no controller attached");
        var p2=new Peer();var c2=connect(d,p2);var sink=new Recorder();var link=hub.attach(d.id(),sink);
        c2.onClose();assertEquals(1,sink.closed);assertThrows(IllegalStateException.class,()->link.send("{\"t\":\"k\"}"));
        var p3=new Peer();connect(d,p3);assertFalse(p3.received.stream().anyMatch(m->m.contains("\"k\"")),"nothing replayed after reconnect");
    }

    @Test void devicesAreIsolated() throws Exception {
        var a=pair("o","MacA");var b=pair("o","MacB");var pa=new Peer();var pb=new Peer();var ca=connect(a,pa);var cb=connect(b,pb);
        var sa=new Recorder();var sb=new Recorder();var la=hub.attach(a.id(),sa);hub.attach(b.id(),sb);
        la.send("{\"t\":\"for-a\"}");ca.onMessage("{\"t\":\"from-a\",\"pad\":\"0000000000000000\"}");
        assertTrue(pa.received.contains("{\"t\":\"for-a\"}"));assertFalse(pb.received.contains("{\"t\":\"for-a\"}"));
        assertEquals(1,sa.texts.size());assertTrue(sb.texts.isEmpty());
    }

    @Test void revokeDropsTheLiveConnectionAndRefusesReconnectAndForeignRevoke() throws Exception {
        var d=pair("owner","Mac");var peer=new Peer();connect(d,peer);
        assertEquals(404,assertThrows(Failure.class,()->hub.revoke("intruder",d.id())).status);assertEquals("ONLINE",hub.status(d.id()));
        var sink=new Recorder();hub.attach(d.id(),sink);
        hub.revoke("owner",d.id());assertTrue(peer.closed);assertEquals(1,sink.closed,"revocation ends the live session");assertEquals("UNKNOWN",hub.status(d.id()));
        var again=new Peer();connect(d,again);assertTrue(again.closed);assertEquals("UNKNOWN",hub.status(d.id()));
    }

    @Test void heartbeatFromARevokedDeviceEndsTheConnection() throws Exception {
        var d=pair("owner","Mac");var peer=new Peer();var c=connect(d,peer);
        registry.revoke("owner",d.id());   // revoked in the registry only, the hub was not told
        c.onMessage("{\"t\":\"heartbeat\"}");assertTrue(peer.closed);assertEquals("UNKNOWN",hub.status(d.id()));
    }
    @Test void unverifiedConnectionsAreCappedAndTheCapFreesAgain() throws Exception {
        var held=new ArrayList<Peer>();
        for(int n=0;n<DeviceHub.MAX_PENDING;n++){var p=new Peer();held.add(p);hub.open(p);assertFalse(p.closed);}
        var extra=new Peer();var refused=hub.open(extra);assertTrue(extra.closed,"over the cap a stranger is closed at once");
        refused.onMessage("{\"t\":\"hello\",\"deviceId\":\"dev_000000000000000000000000\"}");assertTrue(extra.received.isEmpty());
        clock.advance(DeviceHub.HANDSHAKE_TIMEOUT.toSeconds()+1);hub.sweep();assertTrue(held.stream().allMatch(p->p.closed));
        var d=pair("o","Mac");var peer=new Peer();connect(d,peer);assertEquals("ONLINE",hub.status(d.id()));
    }

    static final String SAMPLE="{\"t\":\"metrics\",\"cpu\":42,\"gpu\":null,\"memUsed\":12,\"memTotal\":32,\"diskUsed\":182,\"diskTotal\":245}";

    @Test void metricsAreShownOnlyWhileTheDeviceIsOnlineAndTheSampleIsFresh() throws Exception {
        var d=pair("o","Mac");assertEquals(new DeviceHub.Snapshot("UNKNOWN",null,null),hub.snapshot(d.id()));
        var peer=new Peer();var c=connect(d,peer);assertEquals(new DeviceHub.Snapshot("ONLINE",null,null),hub.snapshot(d.id()),"an agent that sends none");
        c.onMessage(SAMPLE);clock.advance(7);
        var now=hub.snapshot(d.id());assertEquals(7L,now.metricsAgeSeconds());assertEquals(new DeviceMetrics(42,null,12L,32L,182L,245L),now.metrics());
        clock.advance(DeviceHub.METRICS_STALE.toSeconds()-6);c.onMessage("{\"t\":\"heartbeat\"}");
        assertEquals(new DeviceHub.Snapshot("ONLINE",null,null),hub.snapshot(d.id()),"online, but the sample is too old");
        c.onMessage(SAMPLE);clock.advance(DeviceHub.HEARTBEAT_STALE.toSeconds()+1);c.onMessage(SAMPLE);
        assertEquals(new DeviceHub.Snapshot("OFFLINE",null,null),hub.snapshot(d.id()),"metrics are not a heartbeat");
        c.onMessage("{\"t\":\"heartbeat\"}");assertNotNull(hub.snapshot(d.id()).metrics());
        c.onClose();assertEquals(new DeviceHub.Snapshot("UNKNOWN",null,null),hub.snapshot(d.id()));
        connect(d,new Peer());assertNull(hub.snapshot(d.id()).metrics(),"a new link starts without the old numbers");
    }

    @Test void metricsStayInTheHubDuringAndAfterASessionButSessionTextMentioningThemIsForwarded() throws Exception {
        var d=pair("o","Mac");var peer=new Peer();var c=connect(d,peer);var sink=new Recorder();var link=hub.attach(d.id(),sink);
        c.onMessage(SAMPLE);assertTrue(sink.texts.isEmpty());assertEquals(42,hub.snapshot(d.id()).metrics().cpu());
        String clipboard="{\"t\":\"clipboard\",\"text\":\"metrics\"}";c.onMessage(clipboard);assertEquals(List.of(clipboard),sink.texts);
        link.end();c.onMessage(SAMPLE.replace("42","43"));assertFalse(peer.closed);assertEquals(43,hub.snapshot(d.id()).metrics().cpu());
        c.onMessage("{\"t\":\"ended\"}");assertEquals("ONLINE",hub.status(d.id()));assertEquals(0,sink.closed);
    }

    @Test void invalidMetricsClearTheLastSampleWithoutEndingTheSession() throws Exception {
        var d=pair("o","Mac");var peer=new Peer();var c=connect(d,peer);var sink=new Recorder();hub.attach(d.id(),sink);
        for(String bad:List.of(SAMPLE.replace("42","101"),SAMPLE.replace("42","-1"),SAMPLE.replace("42","4.5"),SAMPLE.replace("42","\"42\""),SAMPLE.replace("\"cpu\":42,",""),
                SAMPLE.replace("\"cpu\"","\"host\":\"x\",\"cpu\""),SAMPLE.replace(":12",":33"),SAMPLE.replace(":245",":0").replace(":182",":0"),SAMPLE.replace(":245",":9007199254740992"),SAMPLE.replace(":12",":null"))) {
            c.onMessage(SAMPLE);assertNotNull(hub.snapshot(d.id()).metrics());
            c.onMessage(bad);assertNull(hub.snapshot(d.id()).metrics(),bad);assertFalse(peer.closed,bad);
        }
        assertTrue(sink.texts.isEmpty());assertEquals(0,sink.closed);
    }

    @Test void metricsBeforeTheHandshakeAreRefusedAndDevicesReplacementsAndRevocationsAreIsolated() throws Exception {
        var early=new Peer();hub.open(early).onMessage(SAMPLE);assertTrue(early.closed);
        var a=pair("o","MacA");var b=pair("o","MacB");var ca=connect(a,new Peer());connect(b,new Peer());
        ca.onMessage(SAMPLE);assertNotNull(hub.snapshot(a.id()).metrics());assertNull(hub.snapshot(b.id()).metrics());
        var next=connect(a,new Peer());assertNull(hub.snapshot(a.id()).metrics());ca.onMessage(SAMPLE);assertNull(hub.snapshot(a.id()).metrics(),"the replaced link is not read");
        next.onMessage(SAMPLE);hub.revoke("o",a.id());assertEquals(new DeviceHub.Snapshot("UNKNOWN",null,null),hub.snapshot(a.id()));
    }
}
