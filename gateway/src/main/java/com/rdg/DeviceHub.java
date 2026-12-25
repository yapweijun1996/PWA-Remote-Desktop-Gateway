package com.rdg;

import com.fasterxml.jackson.databind.JsonNode;
import java.nio.ByteBuffer;
import java.security.SecureRandom;
import java.time.*;
import java.util.*;

/**
 * Device-initiated connections (docs/20 V1-a). An agent dials out, proves possession of its device key by signing a server
 * nonce, and only then becomes reachable by Device ID. Status is derived here from a live verified connection plus a fresh
 * heartbeat; it is never ONLINE otherwise. One controller session per device (owner decision D4).
 *
 * Connection states: HELLO → PROOF → READY ⇄ SESSION → ENDING → READY. In ENDING the hub discards whatever the agent still
 * sends until it answers {@code ended}, so frames of a finished session can never reach the next one.
 * Sinks are always called outside the hub lock: a sink writes to a browser and may block or end a desktop.
 */
final class DeviceHub {
    interface Channel {void send(String json);void close();}
    /** Receiver of one controller session. Called on the device transport thread, never under the hub lock. */
    interface Sink {void text(String json);void binary(ByteBuffer frame);void closed();
        /** The device was revoked while this session was live; the default treats it like any other close. */
        default void revoked(){closed();}}
    static final Duration HANDSHAKE_TIMEOUT=Duration.ofSeconds(5), HEARTBEAT_STALE=Duration.ofSeconds(30), ENDING_TIMEOUT=Duration.ofSeconds(5), METRICS_STALE=Duration.ofSeconds(30);
    /** At most one receipt per interval; far enough inside the agent's 15 s liveness deadline to absorb one 5 s browser write. */
    static final Duration RECEIPT_INTERVAL=Duration.ofSeconds(5);
    static final String PROTOCOL="rdg-device.v1";
    static final int MAX_PENDING=16, MAX_METRICS_TEXT=512;
    /** {@code metrics:1} tells an agent that this gateway accepts load numbers; older agents read only {@code t}. */
    static final String READY_MESSAGE="{\"t\":\"ready\",\"metrics\":1}";
    private static final SecureRandom RANDOM=new SecureRandom();
    private final DeviceRegistry registry;
    private final Clock clock;
    private final Map<String,Connection> ready=new HashMap<>();
    private final Map<String,Instant> heartbeats=new HashMap<>();
    private final Set<Connection> pending=new HashSet<>();
    private final List<Sink> closedSinks=new ArrayList<>();

    DeviceHub(DeviceRegistry registry,Clock clock){this.registry=registry;this.clock=clock;}

    /** What the launcher shows for one device: status and load from the same moment. {@code metrics} is null unless ONLINE and fresh. */
    record Snapshot(String status,DeviceMetrics metrics,Long metricsAgeSeconds){}

    /** One controller's hold on a device. */
    final class Link {
        private final Connection connection;private final Sink sink;
        private Link(Connection connection,Sink sink){this.connection=connection;this.sink=sink;}
        /** Forwards one already validated message. Nothing is queued: a link that is no longer current fails. */
        void send(String json) {
            try{synchronized(DeviceHub.this) {
                if(connection.sink!=sink||!connection.state.equals("SESSION"))throw new IllegalStateException("LINK_CLOSED");
                connection.channel.send(json);
            }}finally{flush();}   // a failed write can close the connection, and that ends this session
        }
        /** Ends the session but keeps the device connection; the agent releases every key and answers {@code ended}. */
        void end() {
            synchronized(DeviceHub.this) {
                if(connection.sink!=sink||!connection.state.equals("SESSION"))return;
                connection.sink=null;connection.state="ENDING";connection.endingSince=clock.instant();
                try{connection.channel.send("{\"t\":\"end\"}");}catch(Exception e){connection.drop();}
            }
            // No flush: this link's sink is already detached, and Desktop.end calls this with its desktop locked.
        }
    }

    /** One agent connection. Feed it messages; call {@link #onClose} when the transport ends. */
    final class Connection {
        private final Channel channel;private final Instant opened=clock.instant();
        private String state="HELLO",deviceId;private byte[] nonce;private Sink sink;private Instant endingSince,receiptAt;
        private DeviceMetrics metrics;private Instant metricsAt;   // kept on the connection, so a lost, replaced or revoked link takes them along
        private Connection(Channel channel){this.channel=channel;}

        void onMessage(String text) {
            Sink forward=null;
            try{synchronized(DeviceHub.this) {
                if(state.equals("CLOSED")){/* already dropped: nothing more is read from it */}
                else if(text==null||text.length()>(state.equals("SESSION")||state.equals("ENDING")?AgentPolicy.MAX_TEXT:4096)){drop();}
                else if(live()&&acceptMetrics(text)){/* load numbers stay in the hub in every state */}
                else if(state.equals("SESSION")&&!isControl(text))forward=sink;
                else if(state.equals("ENDING")&&!isControl(text)){/* late traffic of the finished session: discarded */}
                else control(text);
            }}finally{flush();}
            if(forward!=null){forward.text(text);delivered(forward);}
        }
        void onBinary(ByteBuffer frame) {
            Sink forward=null;
            synchronized(DeviceHub.this) {
                if(state.equals("SESSION"))forward=sink;
                else if(!state.equals("ENDING"))drop();
            }
            flush();
            if(forward!=null){forward.binary(frame);delivered(forward);}
        }
        /**
         * The browser has taken a message of this session. A slow browser holds up everything behind it on this socket, the
         * agent's ping included, and the agent would take a healthy link for a dead one. The way back is free, so the agent is
         * told there. Sent only for traffic just read from the device, never by a timer: a dead link still goes silent.
         */
        private void delivered(Sink to) {
            synchronized(DeviceHub.this) {
                Instant now=clock.instant();
                // The interval counts only while the clock runs forward; set back, it would pause the receipts until it caught up.
                if(sink!=to||!state.equals("SESSION")||(!now.isBefore(receiptAt)&&now.isBefore(receiptAt.plus(RECEIPT_INTERVAL))))return;
                receiptAt=now;
                try{channel.send("{\"t\":\"alive\"}");}catch(Exception e){drop();}
            }
            flush();
        }
        void onClose(){synchronized(DeviceHub.this){release();}flush();}

        /** Hub-level messages are tiny; everything else in a session belongs to the session protocol (docs/19). */
        private boolean isControl(String text){return text.length()<=32&&(text.contains("\"heartbeat\"")||text.contains("\"ended\""));}
        private boolean live(){return state.equals("READY")||state.equals("SESSION")||state.equals("ENDING");}
        /**
         * True when the message is a metrics message. Decided by the parsed type, not by a text match: a clipboard text that
         * mentions "metrics" belongs to the session. An invalid sample clears the last one but never ends a remote desktop.
         */
        private boolean acceptMetrics(String text) {
            if(text.length()>MAX_METRICS_TEXT||!text.contains("\"metrics\""))return false;
            JsonNode m;try{m=Config.JSON.readTree(text);}catch(Exception e){return false;}
            if(m==null||!m.isObject()||!m.path("t").isTextual()||!m.path("t").textValue().equals("metrics"))return false;
            metrics=DeviceMetrics.parse(m);metricsAt=metrics==null?null:clock.instant();return true;
        }
        private void control(String text) {
            JsonNode m;try{m=Config.JSON.readTree(text);}catch(Exception e){drop();return;}
            String type=m==null||!m.isObject()?"":m.path("t").asText("");
            if(state.equals("HELLO")&&type.equals("hello")&&m.path("deviceId").isTextual()&&m.path("deviceId").asText().matches("dev_[0-9a-f]{24}")) {
                deviceId=m.path("deviceId").asText();nonce=new byte[24];RANDOM.nextBytes(nonce);state="PROOF";
                channel.send("{\"t\":\"challenge\",\"nonce\":\""+Base64.getEncoder().encodeToString(nonce)+"\"}");return;
            }
            if(state.equals("PROOF")&&type.equals("proof")&&m.path("signature").isTextual()) {
                byte[] signature;try{signature=Base64.getDecoder().decode(m.path("signature").asText());}catch(Exception e){drop();return;}
                if(!registry.verify(deviceId,nonce,signature)){drop();return;}
                Connection previous=ready.put(deviceId,this);if(previous!=null&&previous!=this)previous.drop();   // newest verified connection wins
                pending.remove(this);heartbeats.put(deviceId,clock.instant());state="READY";channel.send(READY_MESSAGE);return;
            }
            if(live()&&type.equals("heartbeat")){if(registry.active(deviceId))heartbeats.put(deviceId,clock.instant());else drop();return;}
            if(state.equals("ENDING")&&type.equals("ended")){state="READY";endingSince=null;return;}
            drop();   // anything else, including a message in the wrong state, ends the connection
        }
        private void drop(){release();try{channel.close();}catch(Exception ignored){}}
        private void release() {
            pending.remove(this);
            if(deviceId!=null&&ready.get(deviceId)==this){ready.remove(deviceId);heartbeats.remove(deviceId);}
            if(sink!=null){closedSinks.add(sink);sink=null;}
            state="CLOSED";
        }
    }

    /**
     * Tells the sinks of ended sessions. Every locked step that can close a connection is followed by this, with neither the hub
     * nor a desktop locked: a sink ends its desktop, which takes other locks. Closing a socket calls onClose on the same thread
     * before it returns, so this is reached under the hub lock too; then the caller that took the lock flushes after releasing it.
     */
    private void flush() {
        if(Thread.holdsLock(this))return;
        List<Sink> sinks;
        synchronized(this){if(closedSinks.isEmpty())return;sinks=List.copyOf(closedSinks);closedSinks.clear();}
        for(Sink s:sinks)try{s.closed();}catch(Exception ignored){}
    }

    /** Unverified connections are capped so strangers cannot hold every connection slot of the gateway; over the cap a new one is closed at once. */
    Connection open(Channel channel) {
        synchronized(this) {
            var c=new Connection(channel);
            if(pending.size()>=MAX_PENDING)c.drop();else pending.add(c);
            return c;
        }
    }

    /** Closes connections that did not finish the handshake, or did not confirm the end of a session, in time. Call periodically. */
    void sweep() {
        synchronized(this) {
            Instant now=clock.instant();
            for(Connection c:List.copyOf(pending))if(c.opened.isBefore(now.minus(HANDSHAKE_TIMEOUT)))c.drop();
            for(Connection c:List.copyOf(ready.values()))if(c.endingSince!=null&&c.endingSince.isBefore(now.minus(ENDING_TIMEOUT)))c.drop();
        }
        flush();
    }

    /** UNKNOWN until verified; ONLINE only with a live channel and a fresh heartbeat; OFFLINE when the heartbeat is stale. */
    synchronized String status(String deviceId) {
        if(!ready.containsKey(deviceId))return "UNKNOWN";
        Instant beat=heartbeats.get(deviceId);
        return beat!=null&&!beat.isBefore(clock.instant().minus(HEARTBEAT_STALE))?"ONLINE":"OFFLINE";
    }

    /** Age is measured with the gateway clock from the moment of arrival; the device's own clock is never used. */
    synchronized Snapshot snapshot(String deviceId) {
        String status=status(deviceId);Connection c=ready.get(deviceId);
        if(!status.equals("ONLINE")||c.metrics==null)return new Snapshot(status,null,null);
        long age=Math.max(0,Duration.between(c.metricsAt,clock.instant()).toSeconds());
        return age>METRICS_STALE.toSeconds()?new Snapshot(status,null,null):new Snapshot(status,c.metrics,age);
    }

    /** Exclusive controller session on an ONLINE device. Fixed codes: AGENT_UNAVAILABLE, CONTROL_BUSY. */
    synchronized Link attach(String deviceId,Sink sink) {
        Connection c=ready.get(deviceId);
        if(c==null||!status(deviceId).equals("ONLINE")||!registry.active(deviceId))throw new Failure(502,"AGENT_UNAVAILABLE");
        if(!c.state.equals("READY"))throw new Failure(409,"CONTROL_BUSY");
        c.state="SESSION";c.sink=sink;c.receiptAt=clock.instant();return new Link(c,sink);
    }

    /** Revocation: drop the live connection (and its session) at once; the registry refuses any reconnect. */
    void revoke(String subject,String deviceId) {
        Sink revokedSink=null;
        synchronized(this) {
            registry.revoke(subject,deviceId);
            Connection c=ready.get(deviceId);
            if(c!=null){revokedSink=c.sink;c.sink=null;c.drop();}
        }
        if(revokedSink!=null)try{revokedSink.revoked();}catch(Exception ignored){}   // outside the lock, like flush()
        flush();
    }
}
