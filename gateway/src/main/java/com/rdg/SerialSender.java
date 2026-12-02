package com.rdg;

import java.util.ArrayDeque;
import java.util.function.Consumer;

/**
 * Writes text messages to one live WebSocket strictly one at a time and in order. The container refuses a second asynchronous
 * send while one is still in flight, so without this a burst (input followed at once by the hub's {@code end}) would fail and
 * drop a healthy device. The wait list is bounded transport buffering for the live connection only: it is discarded when the
 * connection closes and nothing is ever replayed on another connection. A device that cannot keep up is closed, never blocked on.
 */
final class SerialSender {
    /** One asynchronous write; {@code done} receives true when the message was written. */
    interface Writer {void write(String text,Consumer<Boolean> done);}
    static final int MAX_WAITING=32;
    private final Writer writer;
    private final Runnable onFailure;
    private final ArrayDeque<String> waiting=new ArrayDeque<>();
    private boolean writing,closed;

    /** {@code onFailure} closes the transport; it runs at most once, outside this object's lock. */
    SerialSender(Writer writer,Runnable onFailure){this.writer=writer;this.onFailure=onFailure;}

    void send(String text) {
        boolean overflow=false;
        synchronized(this) {
            if(closed)throw new IllegalStateException("TRANSPORT_CLOSED");
            if(writing) {
                if(waiting.size()<MAX_WAITING){waiting.addLast(text);return;}
                closed=true;waiting.clear();overflow=true;
            } else writing=true;
        }
        if(overflow){onFailure.run();throw new IllegalStateException("TRANSPORT_STALLED");}
        write(text);
    }

    private void write(String text) {
        try{writer.write(text,this::done);}
        catch(RuntimeException e){done(false);}
    }

    private void done(boolean written) {
        String next=null;boolean failed=false;
        synchronized(this) {
            if(closed){writing=false;return;}
            if(!written){closed=true;waiting.clear();writing=false;failed=true;}
            else {next=waiting.pollFirst();if(next==null)writing=false;}
        }
        if(failed)onFailure.run();
        else if(next!=null)write(next);
    }

    /** The transport ended: forget whatever was still waiting. */
    synchronized void close(){closed=true;waiting.clear();}
}
