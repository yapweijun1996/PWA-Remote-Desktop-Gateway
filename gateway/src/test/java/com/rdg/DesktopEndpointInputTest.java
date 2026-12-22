package com.rdg;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.apache.guacamole.io.*;
import org.apache.guacamole.net.*;
import org.apache.guacamole.protocol.GuacamoleInstruction;
import com.nimbusds.jose.jwk.*;
import javax.websocket.*;
import java.lang.reflect.Proxy;
import java.net.*;
import java.net.http.*;
import java.nio.file.Path;
import java.security.Principal;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.BooleanSupplier;
import static org.junit.jupiter.api.Assertions.*;

/** A display send that is stuck on a slow browser link must not hold back input. */
class DesktopEndpointInputTest {
    private static final String KEY="3.key,2.65,1.1;",PING="0.,4.ping,13.1700000000000;";
    @TempDir Path dir;

    /** Upstream that records writes and produces display data only as fast as the gateway reads it. */
    private static final class Upstream extends GuacdConnector {
        final BlockingQueue<GuacamoleInstruction> display=new LinkedBlockingQueue<>();
        final List<String> written=new CopyOnWriteArrayList<>();
        final AtomicLong reads=new AtomicLong();
        volatile String flood;
        volatile boolean closed;
        Upstream(Config config){super(config);}
        @Override GuacamoleTunnel open(Sessions.Desktop desktop) {
            GuacamoleReader reader=new GuacamoleReader() {
                public boolean available(){return !display.isEmpty();}
                public char[] read(){throw new UnsupportedOperationException();}
                public GuacamoleInstruction readInstruction() {
                    try {
                        while(!closed) {
                            GuacamoleInstruction next=flood!=null?new GuacamoleInstruction("blob","1",flood):display.poll(10,TimeUnit.MILLISECONDS);
                            if(next!=null){reads.incrementAndGet();return next;}
                        }
                    }catch(InterruptedException e){Thread.currentThread().interrupt();}
                    return null;
                }
            };
            GuacamoleWriter writer=new GuacamoleWriter() {
                public void write(char[] chunk,int offset,int length){written.add(new String(chunk,offset,length));}
                public void write(char[] chunk){write(chunk,0,chunk.length);}
                public void writeInstruction(GuacamoleInstruction i){written.add(i.toString());}
            };
            return new SimpleGuacamoleTunnel(new GuacamoleSocket() {
                public GuacamoleReader getReader(){return reader;}
                public GuacamoleWriter getWriter(){return writer;}
                public void close(){closed=true;}
                public boolean isOpen(){return !closed;}
            });
        }
    }

    /** Browser whose sends can be made to block, as a full socket buffer does. */
    private static final class SlowBrowser {
        final List<String> sent=new CopyOnWriteArrayList<>();
        final CountDownLatch release=new CountDownLatch(1),blocked=new CountDownLatch(1);
        final AtomicInteger sending=new AtomicInteger();
        final AtomicBoolean overlapped=new AtomicBoolean();
        volatile boolean stall,open=true;
        final Session session;
        SlowBrowser(String intentId,String subject) {
            Principal principal=()->subject;
            var remote=proxy(RemoteEndpoint.Basic.class,(method,args)->{
                if(method.equals("sendText")) {
                    if(sending.incrementAndGet()>1)overlapped.set(true);
                    try {
                        if(stall){blocked.countDown();release.await(10,TimeUnit.SECONDS);}
                        sent.add((String)args[0]);
                    }finally{sending.decrementAndGet();}
                }
                return null;
            });
            var properties=new HashMap<String,Object>();
            session=proxy(Session.class,(method,args)->switch(method) {
                case "getUserPrincipal" -> principal;
                case "getPathParameters" -> Map.of("intentId",intentId);
                case "getUserProperties" -> properties;
                case "getBasicRemote" -> remote;
                case "isOpen" -> open;
                case "close" -> {open=false;yield null;}
                default -> null;
            });
        }
        private static <T> T proxy(Class<T> type,Call call) {
            return type.cast(Proxy.newProxyInstance(type.getClassLoader(),new Class<?>[]{type},(self,method,args)->call.invoke(method.getName(),args)));
        }
        private interface Call {Object invoke(String method,Object[] args) throws Exception;}
    }

    private static void until(BooleanSupplier condition) throws Exception {
        long end=System.nanoTime()+Duration.ofSeconds(2).toNanos();
        while(!condition.getAsBoolean()&&System.nanoTime()<end)Thread.sleep(10);
        assertTrue(condition.getAsBoolean());
    }

    private interface Scenario {void run(DesktopEndpoint endpoint,SlowBrowser browser,Upstream upstream,Sessions.Desktop desktop) throws Exception;}

    private void connected(Scenario scenario) throws Exception {
        var config=Fixtures.config(dir,4822,"https://gateway.fixture.test");var clock=new Fixtures.Time();
        try(var audit=new Audit(config.stateDir(),clock,config.nodeId());var sessions=new Sessions(config,clock,clock.nano::get,audit)) {
            var app=sessions.bootstrap(new AccessVerifier.Identity("fixture-owner",clock.instant().plusSeconds(3600)),null).getValue();
            var desktop=sessions.begin(app,sessions.intent(app,config.deviceId(),"control","mac-native").id);
            var upstream=new Upstream(config);var browser=new SlowBrowser(desktop.intentId,"fixture-owner");
            var endpoint=new DesktopEndpoint(sessions,upstream);endpoint.onOpen(browser.session,null);
            try {
                until(()->browser.sent.size()==1); // tunnel UUID
                scenario.run(endpoint,browser,upstream,desktop);
                assertFalse(browser.overlapped.get(),"browser sends must stay serialized");
            }finally{browser.release.countDown();upstream.closed=true;}
        }
    }

    private static void stallDisplay(SlowBrowser browser,Upstream upstream) throws Exception {
        browser.stall=true;upstream.display.add(new GuacamoleInstruction("sync","1"));
        assertTrue(browser.blocked.await(2,TimeUnit.SECONDS));
    }

    @Test void inputReachesUpstreamWhileADisplaySendIsBlocked() throws Exception {
        connected((endpoint,browser,upstream,desktop)->{
            stallDisplay(browser,upstream);
            CompletableFuture.runAsync(()->endpoint.onMessage(KEY)).get(2,TimeUnit.SECONDS);
            assertEquals(List.of(KEY),upstream.written);
            assertFalse(desktop.ended.get());
        });
    }

    @Test void pingEchoDoesNotHoldBackInputWhileADisplaySendIsBlocked() throws Exception {
        connected((endpoint,browser,upstream,desktop)->{
            stallDisplay(browser,upstream);
            CompletableFuture.runAsync(()->{endpoint.onMessage(PING+KEY);endpoint.onMessage(PING);endpoint.onMessage(KEY);}).get(2,TimeUnit.SECONDS);
            assertEquals(List.of(KEY,KEY),upstream.written);
            browser.release.countDown();
            until(()->browser.sent.contains(PING));
            assertFalse(desktop.ended.get());
        });
    }

    @Test void pingIsEchoedOnAnIdleLinkAndNeverForwardedUpstream() throws Exception {
        connected((endpoint,browser,upstream,desktop)->{
            endpoint.onMessage(PING);until(()->browser.sent.contains(PING));
            endpoint.onMessage(PING);until(()->Collections.frequency(browser.sent,PING)==2);
            assertTrue(upstream.written.isEmpty());
        });
    }

    @Test void eachInstructionInOneMessageKeepsItsOwnArguments() throws Exception {
        connected((endpoint,browser,upstream,desktop)->{
            endpoint.onMessage(KEY+"3.key,2.66,1.0;");
            assertEquals(List.of(KEY,"3.key,2.66,1.0;"),upstream.written);
        });
    }

    @Test void endedSessionStillRefusesInputWhileADisplaySendIsBlocked() throws Exception {
        connected((endpoint,browser,upstream,desktop)->{
            stallDisplay(browser,upstream);
            desktop.end("USER_ENDED");
            CompletableFuture.runAsync(()->endpoint.onMessage(KEY)).get(2,TimeUnit.SECONDS);
            assertTrue(upstream.written.isEmpty());
        });
    }

    /** Same stall through the real container: a browser that stops reading while the display is busy. */
    @Test void inputArrivesThroughTomcatWhileTheBrowserIsNotReading() throws Exception {
        System.setProperty("jdk.httpclient.allowRestrictedHeaders","host");java.util.logging.LogManager.getLogManager().reset();
        var config=Fixtures.config(dir,4822,"https://gateway.fixture.test");var key=Fixtures.key("fixture");var time=new Fixtures.Time();time.now=Instant.now();
        var upstream=new Upstream(config);
        try(var runtime=new Main.Runtime(config,new AccessVerifier(config,time,()->new JWKSet(key.toPublicJWK()).toString()),upstream,time,time.nano::get)) {
            String token=Fixtures.token(config,key,time.instant(),3600,Map.of());var client=HttpClient.newHttpClient();
            var bootstrap=post(client,runtime,"/api/session/bootstrap","{}",token,null,null,config.origin());
            String cookie=bootstrap.headers().firstValue("Set-Cookie").orElseThrow().split(";")[0];
            String csrf=Config.JSON.readTree(bootstrap.body()).path("csrfToken").asText();
            var intent=post(client,runtime,"/api/connect-intents","{\"deviceId\":\"fixture-mac\",\"mode\":\"control\",\"keyboardProfile\":\"mac-native\"}",token,cookie,csrf,config.origin());
            String id=Config.JSON.readTree(intent.body()).path("intentId").asText();
            // No demand is ever requested, so the client stops draining the socket.
            var socket=client.newWebSocketBuilder().subprotocols("guacamole").header("Host","gateway.fixture.test").header("Origin",config.origin())
                .header("Cf-Access-Jwt-Assertion",token).header("Cookie",cookie)
                .buildAsync(URI.create("ws://127.0.0.1:"+runtime.port()+"/ws/sessions/"+id+"?"),new WebSocket.Listener(){@Override public void onOpen(WebSocket ws){}})
                .get(4,TimeUnit.SECONDS);
            try {
                upstream.flood="A".repeat(8000);
                // The display pump stops reading upstream once its send to the browser blocks.
                long end=System.nanoTime()+Duration.ofSeconds(3).toNanos(),last=0;
                while(System.nanoTime()<end){long now=upstream.reads.get();if(now>0&&now==last)break;last=now;Thread.sleep(300);}
                assertEquals(last,upstream.reads.get(),"display send never blocked");
                assertFalse(upstream.closed,"session ended before input was sent");
                long started=System.nanoTime();socket.sendText(PING+KEY,true).get(2,TimeUnit.SECONDS);
                until(()->upstream.written.contains(KEY));
                System.out.println("input delivered through Tomcat in "+(System.nanoTime()-started)/1_000_000+" ms while the display send was blocked");
            }finally{socket.abort();}
        }
    }

    private static HttpResponse<String> post(HttpClient client,Main.Runtime runtime,String path,String body,String token,String cookie,String csrf,String origin) throws Exception {
        var builder=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+runtime.port()+path)).header("Host","gateway.fixture.test")
            .header("Content-Type","application/json").header("Cf-Access-Jwt-Assertion",token).header("Origin",origin);
        if(cookie!=null)builder.header("Cookie",cookie);if(csrf!=null)builder.header("X-RDG-CSRF",csrf);
        var response=client.send(builder.POST(HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString());
        assertTrue(response.statusCode()<300,response.body());return response;
    }
}
