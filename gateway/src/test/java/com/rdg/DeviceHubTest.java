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

    static final class Peer implements DeviceHub.Channel {
        final List<String> received=new ArrayList<>();boolean closed;
        public void send(String json){if(closed)throw new IllegalStateException();received.add(json);}
        public void close(){closed=true;}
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
        var c=hub.open(peer);c.onMessage("{\"t\":\"hello\",\"deviceId\":\""+d.id()+"\"}");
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
