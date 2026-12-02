package com.rdg;

import org.junit.jupiter.api.Test;
import java.util.*;
import java.util.function.Consumer;
import static org.junit.jupiter.api.Assertions.*;

class SerialSenderTest {
    /** A transport that refuses overlapping writes, like the WebSocket container does. */
    static final class Wire implements SerialSender.Writer {
        final List<String> written=new ArrayList<>();Consumer<Boolean> inFlight;int failures;boolean inline;
        public void write(String text,Consumer<Boolean> done) {
            if(inFlight!=null)throw new AssertionError("overlapping write");
            written.add(text);
            if(inline)done.accept(true);else inFlight=done;
        }
        void complete(boolean ok){var done=inFlight;inFlight=null;done.accept(ok);}
    }

    @Test void writesNeverOverlapAndKeepTheirOrder() {
        var wire=new Wire();var sender=new SerialSender(wire,()->wire.failures++);
        sender.send("a");sender.send("b");sender.send("c");
        assertEquals(List.of("a"),wire.written,"the second message waits for the first write");
        wire.complete(true);assertEquals(List.of("a","b"),wire.written);
        wire.complete(true);wire.complete(true);assertEquals(List.of("a","b","c"),wire.written);
        assertNull(wire.inFlight);sender.send("d");assertEquals("d",wire.written.get(3));assertEquals(0,wire.failures);
    }
    @Test void inlineCompletionsDrainWithoutWaiting() {
        var wire=new Wire();wire.inline=true;var sender=new SerialSender(wire,()->wire.failures++);
        for(int n=0;n<100;n++)sender.send("m"+n);
        assertEquals(100,wire.written.size());assertEquals(0,wire.failures);
    }
    @Test void aFailedWriteClosesOnceAndDropsWhatWasWaiting() {
        var wire=new Wire();var sender=new SerialSender(wire,()->wire.failures++);
        sender.send("a");sender.send("b");wire.complete(false);
        assertEquals(List.of("a"),wire.written,"nothing waiting is written after a failure");assertEquals(1,wire.failures);
        assertThrows(IllegalStateException.class,()->sender.send("c"));assertEquals(1,wire.failures);
    }
    @Test void aStalledDeviceIsClosedInsteadOfBufferedWithoutBound() {
        var wire=new Wire();var sender=new SerialSender(wire,()->wire.failures++);
        sender.send("first");for(int n=0;n<SerialSender.MAX_WAITING;n++)sender.send("w"+n);
        assertThrows(IllegalStateException.class,()->sender.send("one too many"));assertEquals(1,wire.failures);
        wire.complete(true);assertEquals(List.of("first"),wire.written,"the wait list was discarded");
    }
    @Test void closingForgetsWaitingMessages() {
        var wire=new Wire();var sender=new SerialSender(wire,()->wire.failures++);
        sender.send("a");sender.send("b");sender.close();wire.complete(true);
        assertEquals(List.of("a"),wire.written);assertEquals(0,wire.failures);
        assertThrows(IllegalStateException.class,()->sender.send("c"));
    }
}
