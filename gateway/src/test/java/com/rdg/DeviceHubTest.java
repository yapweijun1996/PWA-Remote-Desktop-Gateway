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
        assertEquals("{\"t\":\"ready\"}",peer.received.get(1));assertEquals("ONLINE",hub.status(d.id()));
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

    @Test void newerVerifiedConnectionReplacesTheOldOne() throws Exception {
        var d=pair("o","Mac");var first=new Peer();var second=new Peer();
        var c1=connect(d,first);var c2=connect(d,second);
        assertTrue(first.closed);assertFalse(second.closed);assertEquals("ONLINE",hub.status(d.id()));
        c1.onClose();assertEquals("ONLINE",hub.status(d.id()),"closing the replaced connection does not take the device offline");
        assertTrue(hub.sendToAgent(d.id(),"{\"t\":\"x\"}"));assertEquals("{\"t\":\"x\"}",second.received.get(second.received.size()-1));
    }

    @Test void sendToAgentNeverQueuesForAnOfflineDevice() throws Exception {
        var d=pair("o","Mac");assertFalse(hub.sendToAgent(d.id(),"{\"t\":\"k\"}"));
        var peer=new Peer();var c=connect(d,peer);c.onClose();assertFalse(hub.sendToAgent(d.id(),"{\"t\":\"k\"}"));
        var again=new Peer();connect(d,again);assertFalse(again.received.stream().anyMatch(m->m.contains("\"k\"")),"nothing replayed after reconnect");
    }

    @Test void devicesAreIsolated() throws Exception {
        var a=pair("o","MacA");var b=pair("o","MacB");var pa=new Peer();var pb=new Peer();connect(a,pa);connect(b,pb);
        hub.sendToAgent(a.id(),"{\"t\":\"for-a\"}");
        assertTrue(pa.received.contains("{\"t\":\"for-a\"}"));assertFalse(pb.received.contains("{\"t\":\"for-a\"}"));
    }

    @Test void revokeDropsTheLiveConnectionAndRefusesReconnectAndForeignRevoke() throws Exception {
        var d=pair("owner","Mac");var peer=new Peer();connect(d,peer);
        assertEquals(404,assertThrows(Failure.class,()->hub.revoke("intruder",d.id())).status);assertEquals("ONLINE",hub.status(d.id()));
        hub.revoke("owner",d.id());assertTrue(peer.closed);assertEquals("UNKNOWN",hub.status(d.id()));
        var again=new Peer();connect(d,again);assertTrue(again.closed);assertEquals("UNKNOWN",hub.status(d.id()));
    }

    @Test void heartbeatFromARevokedDeviceEndsTheConnection() throws Exception {
        var d=pair("owner","Mac");var peer=new Peer();var c=connect(d,peer);
        registry.revoke("owner",d.id());   // revoked in the registry only, the hub was not told
        c.onMessage("{\"t\":\"heartbeat\"}");assertTrue(peer.closed);assertEquals("UNKNOWN",hub.status(d.id()));
    }
}
