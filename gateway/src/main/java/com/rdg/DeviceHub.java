package com.rdg;

import com.fasterxml.jackson.databind.JsonNode;
import java.security.SecureRandom;
import java.time.*;
import java.util.*;

/**
 * Device-initiated connections (docs/20 V1-a). An agent dials out, proves possession of its device key by signing a server
 * nonce, and only then becomes reachable by Device ID. Status is derived here from a live verified connection plus a fresh
 * heartbeat; it is never ONLINE otherwise. Transport-neutral: a WebSocket endpoint supplies a {@link Channel}.
 */
final class DeviceHub {
    interface Channel {void send(String json);void close();}
    static final Duration HANDSHAKE_TIMEOUT=Duration.ofSeconds(5), HEARTBEAT_STALE=Duration.ofSeconds(30);
    private static final SecureRandom RANDOM=new SecureRandom();
    private final DeviceRegistry registry;
    private final Clock clock;
    private final Map<String,Connection> ready=new HashMap<>();
    private final Map<String,Instant> heartbeats=new HashMap<>();
    private final Set<Connection> pending=new HashSet<>();

    DeviceHub(DeviceRegistry registry,Clock clock){this.registry=registry;this.clock=clock;}

    /** One agent connection. Feed it messages with {@link #onMessage}; call {@link #onClose} when the transport ends. */
    final class Connection {
        private final Channel channel;private final Instant opened=clock.instant();
        private String state="HELLO",deviceId;private byte[] nonce;
        private Connection(Channel channel){this.channel=channel;}
        void onMessage(String text) {
            synchronized(DeviceHub.this) {
                if(text==null||text.length()>4096){drop();return;}
                JsonNode m;try{m=Config.JSON.readTree(text);}catch(Exception e){drop();return;}
                String type=m==null?"":m.path("t").asText("");
                if(state.equals("HELLO")&&type.equals("hello")&&m.path("deviceId").isTextual()&&m.path("deviceId").asText().matches("dev_[0-9a-f]{24}")) {
                    deviceId=m.path("deviceId").asText();nonce=new byte[24];RANDOM.nextBytes(nonce);state="PROOF";
                    channel.send("{\"t\":\"challenge\",\"nonce\":\""+Base64.getEncoder().encodeToString(nonce)+"\"}");return;
                }
                if(state.equals("PROOF")&&type.equals("proof")&&m.path("signature").isTextual()) {
                    byte[] signature;try{signature=Base64.getDecoder().decode(m.path("signature").asText());}catch(Exception e){drop();return;}
                    if(!registry.verify(deviceId,nonce,signature)){drop();return;}
                    Connection previous=ready.put(deviceId,this);if(previous!=null&&previous!=this)previous.drop();   // newest verified connection wins
                    pending.remove(this);heartbeats.put(deviceId,clock.instant());state="READY";channel.send("{\"t\":\"ready\"}");return;
                }
                if(state.equals("READY")&&type.equals("heartbeat")) {
                    if(registryAllows(deviceId))heartbeats.put(deviceId,clock.instant());else drop();return;
                }
                drop();   // anything else, including a message in the wrong state, ends the connection
            }
        }
        void onClose(){synchronized(DeviceHub.this){release();}}
        private void drop(){release();try{channel.close();}catch(Exception ignored){}}
        private void release(){pending.remove(this);if(deviceId!=null&&ready.get(deviceId)==this){ready.remove(deviceId);heartbeats.remove(deviceId);}state="CLOSED";}
    }

    synchronized Connection open(Channel channel){var c=new Connection(channel);pending.add(c);return c;}

    /** Closes connections that did not finish the handshake in time. Call periodically. */
    synchronized void sweep() {
        Instant limit=clock.instant().minus(HANDSHAKE_TIMEOUT);
        for(Connection c:List.copyOf(pending))if(c.opened.isBefore(limit))c.drop();
    }

    /** UNKNOWN until verified; ONLINE only with a live channel and a fresh heartbeat; OFFLINE when the heartbeat is stale. */
    synchronized String status(String deviceId) {
        if(!ready.containsKey(deviceId))return "UNKNOWN";
        Instant beat=heartbeats.get(deviceId);
        return beat!=null&&!beat.isBefore(clock.instant().minus(HEARTBEAT_STALE))?"ONLINE":"OFFLINE";
    }

    /** Sends to the verified agent only. False when it is not connected; nothing is queued for later. */
    synchronized boolean sendToAgent(String deviceId,String json) {
        Connection c=ready.get(deviceId);if(c==null)return false;
        try{c.channel.send(json);return true;}catch(Exception e){c.drop();return false;}
    }

    /** Revocation: drop the live connection at once; the registry refuses any reconnect. */
    synchronized void revoke(String subject,String deviceId) {
        registry.revoke(subject,deviceId);
        Connection c=ready.get(deviceId);if(c!=null)c.drop();
    }
    private boolean registryAllows(String deviceId){return registry.active(deviceId);}
}
