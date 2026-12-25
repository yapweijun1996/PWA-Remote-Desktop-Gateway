package com.rdg;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import com.fasterxml.jackson.databind.JsonNode;
import com.nimbusds.jose.jwk.JWKSet;
import java.net.*;
import java.net.http.*;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Optional loopback run of the REAL macOS agent binary in dial-out mode against this gateway (set RDG_AGENT_BINARY).
 * Proves pairing, the signed handshake, heartbeat status, session start and end on one socket, and loss detection.
 * It does not prove capture or input: without Screen Recording permission the agent answers a fixed error, which is accepted here.
 */
class RealAgentDialTest {
    @TempDir Path dir;Main.Runtime runtime;Config c;DeviceRegistry registry;HttpClient client=HttpClient.newHttpClient();Process agent;
    String token,cookie,csrf;int port;

    static void until(int seconds,java.util.function.BooleanSupplier condition,String what) throws Exception {
        long end=System.nanoTime()+Duration.ofSeconds(seconds).toNanos();while(!condition.getAsBoolean()&&System.nanoTime()<end)Thread.sleep(50);assertTrue(condition.getAsBoolean(),what);
    }
    HttpResponse<String> call(String method,String path,String body) throws Exception {
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+path)).header("Content-Type","application/json").header("Cf-Access-Jwt-Assertion",token).header("Origin",c.origin());
        if(cookie!=null)b.header("Cookie",cookie);if(csrf!=null)b.header("X-RDG-CSRF",csrf);
        return client.send(b.method(method,body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString());
    }
    String status(String id) {
        try{for(JsonNode d:Config.JSON.readTree(call("GET","/api/registry/devices",null).body()))if(d.path("id").asText().equals(id))return d.path("status").asText();}catch(Exception ignored){}
        return "";
    }
    JsonNode metrics(String id) {
        try{for(JsonNode d:Config.JSON.readTree(call("GET","/api/registry/devices",null).body()))if(d.path("id").asText().equals(id))return d.path("metrics");}catch(Exception ignored){}
        return com.fasterxml.jackson.databind.node.MissingNode.getInstance();
    }
    @AfterEach void close() throws Exception {if(agent!=null)agent.destroyForcibly();
        if(Files.exists(dir.resolve("agent.log")))System.out.println("AGENT_LOG "+Files.readString(dir.resolve("agent.log")).replace("\n"," | "));if(runtime!=null)runtime.close();}

    @Test void realAgentPairsDialsInServesASessionAndIsSeenGoingAway() throws Exception {
        String binary=System.getenv("RDG_AGENT_BINARY");
        Assumptions.assumeTrue(binary!=null&&Files.isExecutable(Path.of(binary)),"RDG_AGENT_BINARY not set");
        java.util.logging.LogManager.getLogManager().reset();
        try(var probe=new ServerSocket(0,1,InetAddress.getByName("127.0.0.1"))){port=probe.getLocalPort();}
        var base=Fixtures.ownerSetupConfig(dir,"https://127.0.0.1:"+port);
        c=new Config(base.nodeId(),"http://127.0.0.1:"+port,base.issuer(),base.audience(),base.ownerEmail(),base.ownerSubject(),base.deviceId(),base.label(),
            base.targetHost(),base.targetPort(),base.secret(),base.guacdHost(),base.guacdPort(),base.listenAddress(),port,base.stateDir(),
            base.webDir(),base.bookmarks(),base.keysyms(),base.desktopPolicy(),base.credentialStore(),base.agent());
        var time=new Fixtures.Time();time.now=Instant.now();var key=Fixtures.key("real-agent");
        registry=new DeviceRegistry(dir.resolve("registry"),time);
        runtime=new Main.Runtime(c,new AccessVerifier(c,time,()->new JWKSet(key.toPublicJWK()).toString()),new GuacdConnector(c),time,time.nano::get,null,registry);
        assertEquals(port,runtime.port());token=Fixtures.token(c,key,time.instant(),3600,Map.of());
        var boot=call("POST","/api/session/bootstrap","{}");assertEquals(200,boot.statusCode(),boot.body());
        cookie=boot.headers().firstValue("Set-Cookie").orElseThrow().split(";")[0];csrf=Config.JSON.readTree(boot.body()).path("csrfToken").asText();

        // 1. Pair: the code goes in on standard input, the identity file is owner-only and holds no plaintext code.
        String code=Config.JSON.readTree(call("POST","/api/registry/pairing-codes","{\"label\":\"Real agent\",\"targetOs\":\"macos\"}").body()).path("code").asText();
        Path identity=dir.resolve("device/device.json");
        var pair=new ProcessBuilder(binary,"--pair","--gateway","http://127.0.0.1:"+port,"--device-file",identity.toString()).redirectErrorStream(true).start();
        pair.getOutputStream().write((code+"\n").getBytes());pair.getOutputStream().close();
        assertTrue(pair.waitFor(20,TimeUnit.SECONDS));String pairOutput=new String(pair.getInputStream().readAllBytes());
        assertEquals(0,pair.exitValue(),pairOutput);assertFalse(pairOutput.contains(code),"the code is not echoed");
        assertEquals("rw-------",PosixFilePermissions.toString(Files.getPosixFilePermissions(identity)));
        var devices=Config.JSON.readTree(call("GET","/api/registry/devices",null).body());assertEquals(1,devices.size());String id=devices.get(0).path("id").asText();
        assertTrue(Files.readString(identity).contains(id));assertFalse(Files.readString(identity).contains(code));
        assertEquals("UNKNOWN",status(id));
        // A second pairing attempt must not replace the stored identity.
        var again=new ProcessBuilder(binary,"--pair","--gateway","http://127.0.0.1:"+port,"--device-file",identity.toString()).redirectErrorStream(true).start();
        again.getOutputStream().write("AAAAAAAAAA\n".getBytes());again.getOutputStream().close();assertTrue(again.waitFor(20,TimeUnit.SECONDS));assertNotEquals(0,again.exitValue());

        // 2. Dial out: signed handshake brings the device ONLINE.
        agent=new ProcessBuilder(binary,"--dial","--device-file",identity.toString()).redirectErrorStream(true).redirectOutput(dir.resolve("agent.log").toFile()).start();
        until(15,()->status(id).equals("ONLINE"),"device ONLINE after dial-out");
        // The real sampler: CPU, memory and disk must be readable on any Mac; GPU may be unknown (for example in a VM).
        until(10,()->metrics(id).path("cpu").isInt(),"load numbers arrive");var load=metrics(id);System.out.println("REAL_AGENT_METRICS "+load);
        assertTrue(load.path("memory").path("used").asLong()>0&&load.path("disk").path("used").asLong()>0,load.toString());
        assertTrue(load.path("gpu").isNull()||load.path("gpu").isInt(),load.toString());

        // 3. A controller session over the same socket: the agent answers `ready` (permissions granted) or one fixed error code.
        var texts=new CopyOnWriteArrayList<String>();var binaries=new AtomicLong();var closed=new AtomicBoolean();
        var listener=new WebSocket.Listener() {
            final StringBuilder partial=new StringBuilder();
            public void onOpen(WebSocket ws){ws.request(1);}
            public CompletionStage<?> onText(WebSocket ws,CharSequence data,boolean last){partial.append(data);if(last){texts.add(partial.toString());partial.setLength(0);}ws.request(1);return null;}
            public CompletionStage<?> onBinary(WebSocket ws,ByteBuffer data,boolean last){if(last)binaries.incrementAndGet();ws.request(1);return null;}
            public CompletionStage<?> onClose(WebSocket ws,int status,String reason){closed.set(true);return null;}
            public void onError(WebSocket ws,Throwable t){closed.set(true);}
        };
        var intent=call("POST","/api/connect-intents","{\"deviceId\":\""+id+"\",\"mode\":\"view\",\"keyboardProfile\":\"mac-native\",\"backend\":\"agent\"}");assertEquals(201,intent.statusCode(),intent.body());
        client.newWebSocketBuilder().subprotocols(AgentPolicy.PROTOCOL).header("Cf-Access-Jwt-Assertion",token).header("Cookie",cookie).header("Origin",c.origin())
            .buildAsync(URI.create("ws://127.0.0.1:"+port+"/ws/agent/"+Config.JSON.readTree(intent.body()).path("intentId").asText()),listener).get(5,TimeUnit.SECONDS);
        until(20,()->texts.stream().anyMatch(t->t.contains("\"t\":\"ready\"")||t.contains("\"t\":\"error\"")),"agent answered the session");
        boolean streaming=texts.stream().anyMatch(t->t.contains("\"t\":\"ready\""));
        System.out.println("REAL_AGENT_SESSION "+(streaming?"ready":texts.stream().filter(t->t.contains("error")).findFirst().orElse("")));
        if(streaming)until(15,()->binaries.get()>=1,"video frames arrive");
        else assertTrue(texts.stream().anyMatch(t->AgentPolicy.AGENT_ERRORS.stream().anyMatch(t::contains)),texts.toString());

        // 4. End the session: the socket stays, the device stays ONLINE and can serve the next session.
        call("DELETE","/api/desktop-session",null);until(10,closed::get,"browser side closed");
        // `until` evaluates its condition once more after success, and a second intent for a busy device is refused, so latch the result.
        var free=new AtomicBoolean();
        until(10,()->{try{if(!free.get())free.set(call("POST","/api/connect-intents","{\"deviceId\":\""+id+"\",\"mode\":\"view\",\"keyboardProfile\":\"mac-native\",\"backend\":\"agent\"}").statusCode()==201);if(!free.get())Thread.sleep(300);return free.get();}catch(Exception e){return false;}},"device free for the next session");
        assertEquals("ONLINE",status(id));assertTrue(agent.isAlive());

        // 5. The agent goes away: the gateway stops reporting ONLINE.
        agent.destroyForcibly().waitFor(5,TimeUnit.SECONDS);
        until(10,()->!status(id).equals("ONLINE"),"device no longer ONLINE");
        assertFalse(Files.readString(dir.resolve("agent.log")).contains(code));
    }
}
