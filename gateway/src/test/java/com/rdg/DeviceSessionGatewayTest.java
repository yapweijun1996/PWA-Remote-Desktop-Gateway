package com.rdg;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import com.fasterxml.jackson.databind.JsonNode;
import com.nimbusds.jose.jwk.JWKSet;
import java.net.*;
import java.net.http.*;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.security.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Multi-device mode end to end on loopback: real gateway runtime, real HTTP/WebSocket stack, a disposable dial-in device.
 * It proves pairing, device authentication, routing and teardown. It is not a real agent: no capture, no real input.
 */
class DeviceSessionGatewayTest {
    static final String HOST="gateway.fixture.test";
    @TempDir Path dir;Main.Runtime runtime;Config c;DeviceRegistry registry;HttpClient client;Fixtures.Time time;int port;
    String token,cookie,csrf;com.nimbusds.jose.jwk.RSAKey key;

    @BeforeEach void setup() throws Exception {
        System.setProperty("jdk.httpclient.allowRestrictedHeaders","host");java.util.logging.LogManager.getLogManager().reset();
        c=Fixtures.ownerSetupConfig(dir,"https://"+HOST);time=new Fixtures.Time();time.now=Instant.now();key=Fixtures.key("device-fixture");
        registry=new DeviceRegistry(dir.resolve("registry"),time);client=HttpClient.newHttpClient();
        runtime=new Main.Runtime(c,new AccessVerifier(c,time,()->new JWKSet(key.toPublicJWK()).toString()),new GuacdConnector(c),time,time.nano::get,null,registry);
        port=runtime.port();token=Fixtures.token(c,key,time.instant(),3600,Map.of());
        var response=request("POST","/api/session/bootstrap","{}",token,null,null,c.origin());assertEquals(200,response.statusCode(),response.body());
        cookie=response.headers().firstValue("Set-Cookie").orElseThrow().split(";")[0];csrf=Config.JSON.readTree(response.body()).path("csrfToken").asText();
    }
    @AfterEach void close() throws Exception {if(runtime!=null)runtime.close();}

    HttpResponse<String> request(String method,String path,String body,String assertion,String appCookie,String csrfValue,String origin) throws Exception {
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+path)).header("Host",HOST).header("Content-Type","application/json");
        if(assertion!=null)b.header("Cf-Access-Jwt-Assertion",assertion);if(appCookie!=null)b.header("Cookie",appCookie);if(csrfValue!=null)b.header("X-RDG-CSRF",csrfValue);if(origin!=null)b.header("Origin",origin);
        return client.send(b.method(method,body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString());
    }
    HttpResponse<String> call(String method,String path,String body) throws Exception {return request(method,path,body,token,cookie,csrf,c.origin());}
    /** What an agent sends: no identity, no cookie, no Origin. */
    HttpResponse<String> agentPost(String path,String body,String... headers) throws Exception {
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+path)).header("Host",HOST).header("Content-Type","application/json");
        for(int i=0;i<headers.length;i+=2)b.header(headers[i],headers[i+1]);
        return client.send(b.POST(HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString());
    }
    static void until(java.util.function.BooleanSupplier condition) throws Exception {
        long end=System.nanoTime()+Duration.ofSeconds(5).toNanos();while(!condition.getAsBoolean()&&System.nanoTime()<end)Thread.sleep(20);assertTrue(condition.getAsBoolean());
    }

    /** Disposable dial-in device speaking the hub handshake and a minimal docs/19 session. */
    final class Device implements WebSocket.Listener {
        final KeyPair keys;String id;volatile WebSocket socket;final List<String> received=new CopyOnWriteArrayList<>();
        final AtomicBoolean closed=new AtomicBoolean(),ready=new AtomicBoolean();final AtomicInteger sessions=new AtomicInteger(),ends=new AtomicInteger();
        volatile boolean confirmEnd=true;private final StringBuilder partial=new StringBuilder();
        Device() throws Exception {keys=KeyPairGenerator.getInstance("Ed25519").generateKeyPair();}
        String publicKey(){return Base64.getEncoder().encodeToString(keys.getPublic().getEncoded());}
        Device pair() throws Exception {
            var code=Config.JSON.readTree(call("POST","/api/registry/pairing-codes","{\"label\":\"Fixture device\",\"targetOs\":\"macos\"}").body()).path("code").asText();
            var response=agentPost("/agent/pair","{\"code\":\""+code+"\",\"publicKey\":\""+publicKey()+"\"}");assertEquals(201,response.statusCode(),response.body());
            id=Config.JSON.readTree(response.body()).path("deviceId").asText();return this;
        }
        Device connect() throws Exception {
            socket=client.newWebSocketBuilder().header("Host",HOST).subprotocols(DeviceHub.PROTOCOL).buildAsync(URI.create("ws://127.0.0.1:"+port+"/agent/connect"),this).get(4,TimeUnit.SECONDS);
            socket.sendText("{\"t\":\"hello\",\"deviceId\":\""+id+"\"}",true).get(2,TimeUnit.SECONDS);until(()->ready.get()||closed.get());return this;
        }
        @Override public void onOpen(WebSocket ws){ws.request(1);}
        final AtomicInteger pongs=new AtomicInteger(),pongsAtReceipt=new AtomicInteger(-1);
        @Override public CompletionStage<?> onPong(WebSocket ws,ByteBuffer data){pongs.incrementAndGet();ws.request(1);return null;}
        @Override public CompletionStage<?> onText(WebSocket ws,CharSequence data,boolean last) {
            partial.append(data);ws.request(1);if(!last)return null;
            String text=partial.toString();partial.setLength(0);
            try {
                JsonNode m=Config.JSON.readTree(text);
                switch(m.path("t").asText()) {
                    case "challenge" -> {var s=Signature.getInstance("Ed25519");s.initSign(keys.getPrivate());s.update(Base64.getDecoder().decode(m.path("nonce").asText()));
                        ws.sendText("{\"t\":\"proof\",\"signature\":\""+Base64.getEncoder().encodeToString(s.sign())+"\"}",true);}
                    case "ready" -> ready.set(true);
                    case "hello" -> {   // a controller session starts (docs/19, no token in multi-device mode)
                        sessions.incrementAndGet();received.add(text);
                        ws.sendText(AgentFixture.ready(m.path("control").asBoolean(),m.path("clipboard").asBoolean()),true).join();
                        ws.sendText(AgentFixture.CONFIG,true).join();ws.sendBinary(ByteBuffer.wrap(AgentFixture.frame(true,0,64)),true).join();
                    }
                    case "end" -> {ends.incrementAndGet();if(confirmEnd)ws.sendText("{\"t\":\"ended\"}",true);}
                    case "alive" -> pongsAtReceipt.compareAndSet(-1,pongs.get());
                    default -> received.add(text);
                }
            }catch(Exception e){throw new AssertionError(e);}
            return null;
        }
        @Override public CompletionStage<?> onClose(WebSocket ws,int code,String reason){closed.set(true);return null;}
        @Override public void onError(WebSocket ws,Throwable t){closed.set(true);}
    }
    static final class Browser implements WebSocket.Listener {
        final List<String> texts=new CopyOnWriteArrayList<>();final AtomicLong binaries=new AtomicLong();final AtomicBoolean closed=new AtomicBoolean();volatile WebSocket socket;
        volatile long pauseMillis;   // a slow viewer: waits this long before it takes the next piece of video
        private final StringBuilder partial=new StringBuilder();
        @Override public void onOpen(WebSocket ws){socket=ws;ws.request(1);}
        @Override public CompletionStage<?> onText(WebSocket ws,CharSequence data,boolean last){partial.append(data);if(last){texts.add(partial.toString());partial.setLength(0);}ws.request(1);return null;}
        @Override public CompletionStage<?> onBinary(WebSocket ws,ByteBuffer data,boolean last){
            if(last)binaries.incrementAndGet();
            if(pauseMillis==0)ws.request(1);else CompletableFuture.delayedExecutor(pauseMillis,TimeUnit.MILLISECONDS).execute(()->ws.request(1));
            return null;
        }
        @Override public CompletionStage<?> onClose(WebSocket ws,int code,String reason){closed.set(true);return null;}
        @Override public void onError(WebSocket ws,Throwable t){closed.set(true);}
        boolean has(String type){return texts.stream().anyMatch(t->t.contains("\"t\":\""+type+"\""));}
        boolean code(String code){return texts.stream().anyMatch(t->t.contains("\"t\":\"error\"")&&t.contains("\"code\":\""+code+"\""));}
        String error(){return texts.stream().filter(t->t.contains("\"t\":\"error\"")).findFirst().orElse(null);}
    }
    HttpResponse<String> intentFor(String deviceId,String backend) throws Exception {
        return call("POST","/api/connect-intents","{\"deviceId\":\""+deviceId+"\",\"mode\":\"control\",\"keyboardProfile\":\"mac-native\",\"backend\":\""+backend+"\"}");
    }
    Browser browse(String intentId) throws Exception {
        var browser=new Browser();
        client.newWebSocketBuilder().header("Host",HOST).subprotocols(AgentPolicy.PROTOCOL).header("Cf-Access-Jwt-Assertion",token).header("Cookie",cookie).header("Origin",c.origin())
            .buildAsync(URI.create("ws://127.0.0.1:"+port+"/ws/agent/"+intentId),browser).get(4,TimeUnit.SECONDS);
        return browser;
    }
    /** True once the previous session has fully ended on the gateway side. */
    boolean registryIdle(String deviceId) throws Exception {return !Config.JSON.readTree(call("GET","/api/session",null).body()).path("activeDesktop").asBoolean();}
    String status(String deviceId) throws Exception {
        for(JsonNode d:Config.JSON.readTree(call("GET","/api/registry/devices",null).body()))if(d.path("id").asText().equals(deviceId))return d.path("status").asText();
        return null;
    }

    @Test void pairedDeviceDialsInAndABrowserSessionIsRelayedThenEndedWithoutDroppingTheDevice() throws Exception {
        var device=new Device().pair();assertEquals("UNKNOWN",status(device.id),"paired but not connected is never ONLINE");
        device.connect();assertTrue(device.ready.get());assertEquals("ONLINE",status(device.id));
        var created=intentFor(device.id,"agent");assertEquals(201,created.statusCode(),created.body());
        var browser=browse(Config.JSON.readTree(created.body()).path("intentId").asText());
        until(()->browser.has("ready")&&browser.has("config")&&browser.binaries.get()>=1);
        var hello=Config.JSON.readTree(device.received.get(0));assertEquals("",hello.path("token").asText(),"no shared token in multi-device mode");assertTrue(hello.path("control").asBoolean());
        browser.socket.sendText("{\"t\":\"k\",\"s\":99,\"d\":true}",true).get(2,TimeUnit.SECONDS);
        until(()->device.received.contains("{\"t\":\"k\",\"s\":99,\"d\":true}"));
        assertEquals(409,intentFor(device.id,"agent").statusCode(),"one controller per device");
        assertEquals(204,call("DELETE","/api/desktop-session",null).statusCode());
        var named=new HashSet<String>();
        for(JsonNode row:Config.JSON.readTree(call("GET","/api/history",null).body()))if(device.id.equals(row.path("deviceId").asText()))named.add(row.path("event").asText());
        assertTrue(named.containsAll(List.of("OPEN","CONNECT")),"the controlled device is on record: "+named);
        until(()->browser.closed.get()&&device.ends.get()==1);
        assertFalse(device.closed.get(),"the device stays connected after a session");assertEquals("ONLINE",status(device.id));
        // A second session on the same connection works and gets nothing from the first.
        until(()->{try{return registryIdle(device.id);}catch(Exception e){return false;}});
        var again=intentFor(device.id,"agent");assertEquals(201,again.statusCode(),again.body());
        var second=browse(Config.JSON.readTree(again.body()).path("intentId").asText());
        until(()->second.has("ready"));assertEquals(2,device.sessions.get());
    }

    /** The dial-out agent's liveness deadline (agent/macos) relies on this: the gateway sends nothing of its own while idle. */
    @Test void deviceSocketAnswersPingsWhileIdleAndInASession() throws Exception {
        var device=new Device().pair().connect();
        device.socket.sendPing(ByteBuffer.wrap(new byte[]{1})).get(2,TimeUnit.SECONDS);until(()->device.pongs.get()==1);
        var browser=browse(Config.JSON.readTree(intentFor(device.id,"agent").body()).path("intentId").asText());
        until(()->browser.has("ready"));
        device.socket.sendPing(ByteBuffer.wrap(new byte[]{2})).get(2,TimeUnit.SECONDS);until(()->device.pongs.get()==2);
        assertFalse(device.closed.get());
    }

    /** A viewer that drains slowly keeps the device's ping waiting behind video; the agent must still hear from the gateway in time. */
    @Test void aSlowViewerDelaysThePongButTheDeviceIsToldTheLinkIsAlive() throws Exception {
        var device=new Device().pair().connect();
        var browser=browse(Config.JSON.readTree(intentFor(device.id,"agent").body()).path("intentId").asText());
        until(()->browser.binaries.get()==1);browser.pauseMillis=5;
        time.advance(DeviceHub.RECEIPT_INTERVAL.toSeconds());
        int frames=24;var sent=CompletableFuture.<WebSocket>completedFuture(null);
        for(int n=1;n<=frames;n++){int sequence=n;sent=sent.thenCompose(ignored->device.socket.sendBinary(ByteBuffer.wrap(AgentFixture.frame(false,sequence,256*1024)),true));}
        sent.thenCompose(ignored->device.socket.sendPing(ByteBuffer.wrap(new byte[]{3})));
        until(()->device.pongs.get()==1);
        assertEquals(0,device.pongsAtReceipt.get(),"told while its ping was still waiting behind the video");
        until(()->browser.binaries.get()==frames+1);assertFalse(device.closed.get()||browser.closed.get(),"the slow session goes on");
    }

    @Test void pairingEndpointRefusesBrowsersBadBodiesAndBruteForce() throws Exception {
        var device=new Device();String good="{\"code\":\"AAAAAAAAAA\",\"publicKey\":\""+device.publicKey()+"\"}";
        assertEquals(403,agentPost("/agent/pair",good,"Origin",c.origin()).statusCode(),"a browser origin is refused");
        assertEquals(403,agentPost("/agent/pair",good,"Cookie",cookie).statusCode(),"cookies are refused");
        assertEquals(403,agentPost("/agent/pair?x=1",good).statusCode());
        assertEquals(404,agentPost("/agent/other",good).statusCode());assertEquals(404,agentPost("/agent/pair/extra",good).statusCode());
        for(String body:List.of("{}","[]","not json","{\"code\":\"AAAAAAAAAA\"}","{\"code\":\"AAAAAAAAAA\",\"publicKey\":\"x\",\"host\":\"10.0.0.1\"}","{\"code\":1,\"publicKey\":\"x\"}"))
            assertEquals(400,agentPost("/agent/pair",body,"Cf-Connecting-Ip","198.51.100.1").statusCode(),body);
        assertEquals(413,agentPost("/agent/pair","{\"code\":\""+"A".repeat(2000)+"\"}","Cf-Connecting-Ip","198.51.100.2").statusCode());
        // Wrong codes: the per-source limit applies to the edge address, and spoofing other addresses still hits the global cap.
        int limited=0;
        for(int i=0;i<DeviceRegistry.MAX_ATTEMPTS+2;i++){var r=agentPost("/agent/pair",good,"Cf-Connecting-Ip","203.0.113.9");assertTrue(r.statusCode()==403||r.statusCode()==429);if(r.statusCode()==429)limited++;}
        assertEquals(2,limited);
        boolean capped=false;
        for(int i=0;i<DeviceRegistry.MAX_GLOBAL_ATTEMPTS+5&&!capped;i++)capped=agentPost("/agent/pair",good,"Cf-Connecting-Ip","192.0.2."+(i%250+1)).statusCode()==429;
        assertTrue(capped,"global cap");
        assertEquals(0,Config.JSON.readTree(call("GET","/api/registry/devices",null).body()).size());
    }

    @Test void deviceSocketRefusesBrowsersWrongKeysAndUnknownDevices() throws Exception {
        var device=new Device().pair();
        // A browser-style upgrade (Origin present) and a wrong subprotocol never reach the hub.
        for(var builder:List.of(client.newWebSocketBuilder().header("Host",HOST).subprotocols(DeviceHub.PROTOCOL).header("Origin",c.origin()),
                client.newWebSocketBuilder().header("Host",HOST).subprotocols("guacamole"),client.newWebSocketBuilder().header("Host",HOST))) {
            var failure=assertThrows(ExecutionException.class,()->builder.buildAsync(URI.create("ws://127.0.0.1:"+port+"/agent/connect"),new Browser()).get(4,TimeUnit.SECONDS));
            assertInstanceOf(WebSocketHandshakeException.class,failure.getCause());
        }
        var impostor=new Device();impostor.id=device.id;impostor.connect();
        until(impostor.closed::get);assertFalse(impostor.ready.get());assertEquals("UNKNOWN",status(device.id),"a wrong key never brings the device ONLINE");
        var ghost=new Device();ghost.id="dev_"+"0".repeat(24);ghost.connect();until(ghost.closed::get);assertFalse(ghost.ready.get());
    }

    @Test void intentsAreRefusedForForeignUnknownOfflineAndWrongBackendDevices() throws Exception {
        var device=new Device().pair();
        assertEquals(404,intentFor("dev_"+"0".repeat(24),"agent").statusCode());
        assertEquals(404,intentFor("dev_../../etc","agent").statusCode());
        assertEquals(400,intentFor(device.id,"vnc").statusCode(),"registered devices have no VNC target");
        // Offline device: the intent is allowed (ownership holds) but the upgrade reports a fixed code and no desktop stays behind.
        var offline=intentFor(device.id,"agent");assertEquals(201,offline.statusCode());
        var browser=browse(Config.JSON.readTree(offline.body()).path("intentId").asText());
        until(()->browser.closed.get());assertTrue(String.valueOf(browser.error()).contains("AGENT_UNAVAILABLE"),String.valueOf(browser.texts));
        assertFalse(Config.JSON.readTree(call("GET","/api/session",null).body()).path("activeDesktop").asBoolean());
        // Another signed-in subject cannot use this device ID.
        var other=Fixtures.token(c,key,time.instant(),3600,Map.of("email","other@fixture.test"));
        assertEquals(403,request("POST","/api/connect-intents","{\"deviceId\":\""+device.id+"\",\"mode\":\"control\",\"keyboardProfile\":\"mac-native\",\"backend\":\"agent\"}",other,cookie,csrf,c.origin()).statusCode());
    }

    @Test void revokeEndsTheLiveSessionAndTheDeviceCannotReturn() throws Exception {
        var device=new Device().pair().connect();
        var browser=browse(Config.JSON.readTree(intentFor(device.id,"agent").body()).path("intentId").asText());until(()->browser.has("ready"));
        assertEquals(200,call("DELETE","/api/registry/devices/"+device.id,null).statusCode());
        until(()->device.closed.get()&&browser.closed.get());
        assertTrue(browser.code("DEVICE_REVOKED"),"the browser is told why the session ended");
        assertTrue(Config.JSON.readTree(call("GET","/api/diagnostics",null).body()).path("deviceRegistryEnabled").asBoolean());
        assertEquals(404,intentFor(device.id,"agent").statusCode());
        var returning=device;returning.closed.set(false);returning.ready.set(false);returning.connect();until(returning.closed::get);assertFalse(returning.ready.get());
        assertFalse(Config.JSON.readTree(call("GET","/api/session",null).body()).path("activeDesktop").asBoolean());
    }

    @Test void deviceLossEndsTheBrowserSessionAndInputIsNeverReplayed() throws Exception {
        var device=new Device().pair().connect();
        var browser=browse(Config.JSON.readTree(intentFor(device.id,"agent").body()).path("intentId").asText());until(()->browser.has("ready"));
        device.socket.abort();until(browser.closed::get);assertFalse(browser.code("DEVICE_REVOKED"),"an ordinary loss is not reported as a revocation");
        device.closed.set(false);device.ready.set(false);device.received.clear();device.connect();assertTrue(device.ready.get());
        Thread.sleep(200);assertTrue(device.received.isEmpty(),"no input or session is replayed to the reconnected device");
        assertEquals("ONLINE",status(device.id));
    }
    @Test void pairingRevokeAndRefusalsAreAuditedWithoutCodesOrKeys() throws Exception {
        var minted=Config.JSON.readTree(call("POST","/api/registry/pairing-codes","{\"label\":\"Fixture device\",\"targetOs\":\"macos\"}").body()).path("code").asText();
        var device=new Device();
        String body="{\"code\":\""+minted+"\",\"publicKey\":\""+device.publicKey()+"\"}";
        String id=Config.JSON.readTree(agentPost("/agent/pair",body).body()).path("deviceId").asText();
        assertEquals(403,agentPost("/agent/pair",body).statusCode());
        assertEquals(404,call("DELETE","/api/registry/devices/dev_"+"0".repeat(24),null).statusCode());
        assertEquals(200,call("DELETE","/api/registry/devices/"+id,null).statusCode());
        assertEquals(401,request("GET","/api/devices",null,"forged",cookie,null,null).statusCode());
        String history=call("GET","/api/history",null).body();var rows=new ArrayList<String>();
        for(JsonNode row:Config.JSON.readTree(history))rows.add(row.path("event").asText()+" "+row.path("reason").asText()+" "+row.path("deviceId").asText("-"));
        for(String expected:List.of("PAIR_CODE ISSUED -","PAIR PAIRED "+id,"REVOKE DEVICE_REVOKED "+id,"DENY PAIRING_INVALID -","DENY DEVICE_NOT_FOUND -","DENY AUTH_REQUIRED -"))
            assertTrue(rows.contains(expected),expected+" in "+rows);
        for(String secret:List.of(minted,device.publicKey(),token,csrf,cookie.substring(cookie.indexOf('=')+1)))assertFalse(history.contains(secret));
    }
}
