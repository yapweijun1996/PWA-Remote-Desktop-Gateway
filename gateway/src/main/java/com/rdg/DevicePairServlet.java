package com.rdg;

import com.fasterxml.jackson.databind.JsonNode;
import javax.servlet.http.*;
import java.io.IOException;
import java.util.*;

/**
 * Agent side of pairing (owner decision D3, option 1): no Access identity here, so the pairing code is the only credential.
 * It is single use, short lived and attempt limited per source and globally. The body is closed: code and public key only.
 */
final class DevicePairServlet extends HttpServlet {
    private final DeviceRegistry registry;private final Audit audit;
    DevicePairServlet(DeviceRegistry registry,Audit audit){this.registry=registry;this.audit=audit;}
    @Override protected void service(HttpServletRequest request,HttpServletResponse response)throws IOException {
        try {
            if(!request.getMethod().equals("POST")||!request.getRequestURI().equals("/agent/pair"))throw new Failure(404,"NOT_FOUND");
            if(!GatewayFilter.json(request))throw new Failure(415,"INVALID_REQUEST");
            byte[] bytes=request.getInputStream().readNBytes(1025);if(bytes.length>1024)throw new Failure(413,"INVALID_REQUEST");
            JsonNode body;
            try{body=Config.JSON.readTree(bytes);}catch(com.fasterxml.jackson.core.JsonProcessingException e){throw new Failure(400,"INVALID_REQUEST");}
            if(body==null||!body.isObject())throw new Failure(400,"INVALID_REQUEST");
            Config.fields(body,Set.of("code","publicKey"));
            if(!body.path("code").isTextual()||!body.path("publicKey").isTextual())throw new Failure(400,"INVALID_REQUEST");
            String id=registry.redeem(body.path("code").textValue(),body.path("publicKey").textValue(),source(request));
            // No identity exists on this route. The code is already spent, so a failed record does not undo the pairing.
            audit.note("anonymous","PAIR","PAIRED",id);
            response.setStatus(201);response.setContentType("application/json;charset=UTF-8");
            Config.JSON.writeValue(response.getOutputStream(),Map.of("deviceId",id));
        }catch(Failure f){audit.refused("anonymous",f);GatewayFilter.error(response,f);}
        catch(Exception e){GatewayFilter.error(response,new Failure(500,"INTERNAL_ERROR"));}
    }
    /** The edge-supplied client address when well formed, else the socket peer. Only a rate-limit key; never logged or trusted for access. */
    static String source(HttpServletRequest request) {
        String forwarded=request.getHeader("Cf-Connecting-Ip");
        if(forwarded!=null&&forwarded.matches("[0-9A-Fa-f:.]{3,45}"))return "ip:"+forwarded.toLowerCase(Locale.ROOT);
        return "peer:"+request.getRemoteAddr();
    }
}
