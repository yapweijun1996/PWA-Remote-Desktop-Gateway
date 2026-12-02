package com.rdg;

import javax.websocket.*;
import java.nio.ByteBuffer;

/** WebSocket transport for a device that dials in (docs/20). Authentication is the hub's signed-nonce handshake, not this class. */
public final class DeviceEndpoint extends Endpoint {
    private final DeviceHub hub;
    private DeviceHub.Connection connection;
    DeviceEndpoint(DeviceHub hub){this.hub=hub;}
    @Override public void onOpen(Session ws,EndpointConfig endpoint) {
        ws.setMaxTextMessageBufferSize(AgentPolicy.MAX_TEXT+1024);
        ws.setMaxBinaryMessageBufferSize(AgentPolicy.MAX_VIDEO+AgentPolicy.VIDEO_HEADER);
        ws.setMaxIdleTimeout(45000);   // a healthy agent sends a heartbeat well inside this window
        connection=hub.open(new DeviceHub.Channel() {
            @Override public void send(String json) {
                if(!ws.isOpen())throw new IllegalStateException("TRANSPORT_CLOSED");
                // Asynchronous with the container send timeout: a stalled device must never block the hub.
                ws.getAsyncRemote().sendText(json,result->{if(!result.isOK())try{ws.close();}catch(Exception ignored){}});
            }
            @Override public void close(){try{ws.close(new CloseReason(CloseReason.CloseCodes.VIOLATED_POLICY,""));}catch(Exception ignored){}}
        });
        ws.addMessageHandler(String.class,connection::onMessage);
        ws.addMessageHandler(ByteBuffer.class,connection::onBinary);
    }
    @Override public void onClose(Session ws,CloseReason reason){if(connection!=null)connection.onClose();}
    @Override public void onError(Session ws,Throwable error){if(connection!=null)connection.onClose();try{ws.close();}catch(Exception ignored){}}
}
