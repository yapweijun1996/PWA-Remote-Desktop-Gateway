package com.rdg;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import com.nimbusds.jose.jwk.JWKSet;
import java.net.*;
import java.net.http.*;
import java.nio.file.*;
import java.security.*;
import java.time.Instant;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

/** Real loopback HTTP boundary for the device registry API: identity, session, CSRF and origin are enforced before any handler runs. */
class DeviceRegistryGatewayTest {
    @TempDir Path directory;
    Config config;Main.Runtime runtime;HttpClient client;DeviceRegistry registry;
    String token,wrongOwner,cookie,csrf;
    static final String HOST="gateway.fixture.test";

    @BeforeEach void setup() throws Exception {
        System.setProperty("jdk.httpclient.allowRestrictedHeaders","host");java.util.logging.LogManager.getLogManager().reset();
        config=Fixtures.ownerSetupConfig(directory,"https://"+HOST);var clock=new Fixtures.Time();clock.now=Instant.now();var key=Fixtures.key("registry-fixture");
        registry=new DeviceRegistry(directory.resolve("registry"),clock);
        runtime=new Main.Runtime(config,new AccessVerifier(config,clock,()->new JWKSet(key.toPublicJWK()).toString()),new GuacdConnector(config),clock,clock.nano::get,null,registry,
            HostMetrics.load(Map.of("RDG_HOST_METRICS_ENABLED","true"),proc(),directory,clock));
        client=HttpClient.newHttpClient();token=Fixtures.token(config,key,clock.instant(),3600,Map.of());
        wrongOwner=Fixtures.token(config,key,clock.instant(),3600,Map.of("email","other@fixture.test"));
        var response=request("POST","/api/session/bootstrap","{}",token,null,null,config.origin());assertEquals(200,response.statusCode());
        cookie=response.headers().firstValue("Set-Cookie").orElseThrow().split(";")[0];csrf=Config.JSON.readTree(response.body()).path("csrfToken").asText();
    }
    private Path proc() throws Exception {
        var proc=Files.createDirectory(directory.resolve("proc"));Files.writeString(proc.resolve("stat"),"cpu 1 1 1 1 1 1 1 1 0 0\n");
        Files.writeString(proc.resolve("meminfo"),"MemTotal: 1000 kB\nMemAvailable: 400 kB\n");return proc;
    }
    @AfterEach void close() throws Exception {if(runtime!=null)runtime.close();}

    HttpResponse<String> request(String method,String path,String body,String assertion,String appCookie,String csrfValue,String origin) throws Exception {
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+runtime.port()+path)).header("Host",HOST).header("Content-Type","application/json");
        if(assertion!=null)b.header("Cf-Access-Jwt-Assertion",assertion);if(appCookie!=null)b.header("Cookie",appCookie);
        if(csrfValue!=null)b.header("X-RDG-CSRF",csrfValue);if(origin!=null)b.header("Origin",origin);
        return client.send(b.method(method,body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString());
    }
    HttpResponse<String> ok(String method,String path,String body) throws Exception {return request(method,path,body,token,cookie,csrf,config.origin());}

    @Test void everyRegistryRouteRequiresIdentitySessionCsrfAndOrigin() throws Exception {
        String body="{\"label\":\"Mac\",\"targetOs\":\"macos\"}";
        assertEquals(401,request("POST","/api/registry/pairing-codes",body,null,cookie,csrf,config.origin()).statusCode());
        assertEquals(401,request("POST","/api/registry/pairing-codes",body,"forged",cookie,csrf,config.origin()).statusCode());
        assertEquals(403,request("POST","/api/registry/pairing-codes",body,wrongOwner,cookie,csrf,config.origin()).statusCode());
        assertEquals(401,request("POST","/api/registry/pairing-codes",body,token,null,csrf,config.origin()).statusCode());
        assertEquals(403,request("POST","/api/registry/pairing-codes",body,token,cookie,"wrong",config.origin()).statusCode());
        assertEquals(403,request("POST","/api/registry/pairing-codes",body,token,cookie,csrf,"https://other.fixture.test").statusCode());
        assertEquals(401,request("GET","/api/registry/devices",null,null,cookie,null,null).statusCode());
        assertEquals(403,request("GET","/api/registry/devices",null,wrongOwner,cookie,null,null).statusCode());
        assertEquals(403,request("DELETE","/api/registry/devices/dev_"+"0".repeat(24),null,token,cookie,"wrong",config.origin()).statusCode());
        assertEquals(0,Config.JSON.readTree(ok("GET","/api/registry/devices",null).body()).size());
    }

    @Test void hostLoadIsOnTheLocalDeviceOnlyAndNeedsTheOwner() throws Exception {
        assertEquals(401,request("GET","/api/devices",null,null,cookie,null,null).statusCode());
        assertEquals(403,request("GET","/api/devices",null,wrongOwner,cookie,null,null).statusCode());
        var local=Config.JSON.readTree(ok("GET","/api/devices",null).body()).get(0);
        assertEquals(600L*1024,local.path("metrics").path("memory").path("used").longValue());assertTrue(local.path("metrics").path("gpu").isNull());
        assertEquals(Set.of("ageSeconds","cpu","gpu","memory","disk"),new TreeSet<>(iterable(local.path("metrics").fieldNames())),"no path or host name");
    }

    @Test void pairingCodeIsMintedForTheOwnerAndOnlyTheOwnerSeesTheDevice() throws Exception {
        var response=ok("POST","/api/registry/pairing-codes","{\"label\":\"Mac mini\",\"targetOs\":\"macos\"}");
        assertEquals(201,response.statusCode());var json=Config.JSON.readTree(response.body());
        assertTrue(json.path("code").asText().matches("[A-Z2-9]{10}"));assertEquals(Set.of("code","expiresAt"),new TreeSet<>(iterable(json.fieldNames())));
        var kp=KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        String id=registry.redeem(json.path("code").asText(),Base64.getEncoder().encodeToString(kp.getPublic().getEncoded()),"agent");
        var list=Config.JSON.readTree(ok("GET","/api/registry/devices",null).body());
        assertEquals(1,list.size());assertEquals(id,list.get(0).path("id").asText());assertEquals("UNKNOWN",list.get(0).path("status").asText(),"never fabricated ONLINE");
        assertTrue(list.get(0).has("metrics")&&list.get(0).path("metrics").isNull(),"no numbers without a live device");
        String text=list.toString();for(String banned:List.of("host","port","address","publicKey","password","token","ip"))assertFalse(text.toLowerCase().contains("\""+banned+"\""),banned);
    }
    static List<String> iterable(Iterator<String> it){var l=new ArrayList<String>();it.forEachRemaining(l::add);return l;}

    @Test void closedBodyRejectsTargetInjectionAndBadValues() throws Exception {
        for(String body:List.of("{\"label\":\"Mac\",\"targetOs\":\"macos\",\"host\":\"10.0.0.5\"}","{\"label\":\"Mac\",\"targetOs\":\"macos\",\"port\":5900}",
                "{\"label\":\"Mac\"}","{\"targetOs\":\"macos\"}","{\"label\":\"Mac\",\"targetOs\":\"freebsd\"}","{\"label\":\"\",\"targetOs\":\"macos\"}",
                "{\"label\":3,\"targetOs\":\"macos\"}","{\"label\":\"Mac\",\"label\":\"x\",\"targetOs\":\"macos\"}","[]","not json"))
            assertEquals(400,ok("POST","/api/registry/pairing-codes",body).statusCode(),body);
        for(int i=0;i<DeviceRegistry.MAX_ACTIVE_CODES;i++)assertEquals(201,ok("POST","/api/registry/pairing-codes","{\"label\":\"M"+i+"\",\"targetOs\":\"linux\"}").statusCode());
        assertEquals(429,ok("POST","/api/registry/pairing-codes","{\"label\":\"more\",\"targetOs\":\"linux\"}").statusCode());
    }

    @Test void revokeIsFixedCodeForMissingMalformedAndForeignIds() throws Exception {
        for(String id:List.of("dev_"+"0".repeat(24),"dev_short","..%2Fetc","DEV_"+"0".repeat(24),"x".repeat(200))) {
            var response=ok("DELETE","/api/registry/devices/"+id,null);
            assertTrue(response.statusCode()==404||response.statusCode()==400||response.statusCode()==403,id+" "+response.statusCode());
        }
        var code=Config.JSON.readTree(ok("POST","/api/registry/pairing-codes","{\"label\":\"Mac\",\"targetOs\":\"macos\"}").body()).path("code").asText();
        var kp=KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        String id=registry.redeem(code,Base64.getEncoder().encodeToString(kp.getPublic().getEncoded()),"agent");
        assertEquals(200,ok("DELETE","/api/registry/devices/"+id,null).statusCode());
        assertEquals(404,ok("DELETE","/api/registry/devices/"+id,null).statusCode());
        assertEquals(0,Config.JSON.readTree(ok("GET","/api/registry/devices",null).body()).size());
    }

    @Test void thereIsNoPublicAgentRedeemRoute() throws Exception {
        for(String path:List.of("/api/registry/redeem","/api/registry/pair","/api/agent/pair","/api/registry/devices/dev_"+"0".repeat(24)+"/connect"))
            assertEquals(404,ok("POST",path,"{\"code\":\"AAAAAAAAAA\"}").statusCode(),path);
    }
}
