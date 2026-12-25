package com.rdg;

import com.fasterxml.jackson.databind.JsonNode;
import javax.servlet.http.*;
import java.io.IOException;
import java.util.*;

/**
 * Browser side of the device registry: mint a pairing code, list and revoke the signed-in owner's devices. It sits behind the
 * normal gateway filter (verified identity, session, CSRF, origin). The agent-side redeem call is deliberately NOT mounted here:
 * how `/agent/*` authenticates is owner decision D3.
 */
final class DeviceRegistryServlet extends HttpServlet {
    private final DeviceRegistry registry;private final DeviceHub hub;private final Audit audit;
    DeviceRegistryServlet(DeviceRegistry registry,DeviceHub hub,Audit audit){this.registry=registry;this.hub=hub;this.audit=audit;}
    private static void send(HttpServletResponse r,int code,Object value)throws IOException{r.setStatus(code);r.setContentType("application/json;charset=UTF-8");Config.JSON.writeValue(r.getOutputStream(),value);}
    @Override protected void service(HttpServletRequest request,HttpServletResponse response)throws IOException {
        try {
            String subject=((AccessVerifier.Identity)request.getAttribute("identity")).subject();
            String path=request.getRequestURI(),method=request.getMethod();
            if(path.equals("/api/registry/devices")&&method.equals("GET")) {
                var list=new ArrayList<Map<String,Object>>();
                for(var d:registry.list(subject))list.add(view(d,hub.snapshot(d.id())));
                send(response,200,list);
            }else if(path.equals("/api/registry/pairing-codes")&&method.equals("POST")) {
                JsonNode b=body(request);Config.fields(b,Set.of("label","targetOs"));
                var pairing=registry.issue(subject,text(b,"label"),text(b,"targetOs"));
                audit.record(ref(request),"PAIR_CODE","ISSUED");   // unrecorded means undisclosed
                send(response,201,Map.of("code",pairing.code(),"expiresAt",pairing.expiresAt().toString()));
            }else if(path.startsWith("/api/registry/devices/")&&method.equals("DELETE")) {
                String id=path.substring("/api/registry/devices/".length());
                if(!id.matches("dev_[0-9a-f]{24}"))throw new Failure(404,"DEVICE_NOT_FOUND");
                hub.revoke(subject,id);audit.note(ref(request),"REVOKE","DEVICE_REVOKED",id);send(response,200,Map.of("revoked",true));
            }else throw new Failure(404,"NOT_FOUND");
        }catch(Failure f){audit.refused(ref(request),f);GatewayFilter.error(response,f);}
        catch(Exception e){GatewayFilter.error(response,new Failure(500,"INTERNAL_ERROR"));}
    }
    /** {@code metrics} is always present: null when the device is not ONLINE, sends none, or the last sample is too old. */
    private static Map<String,Object> view(DeviceRegistry.DeviceInfo d,DeviceHub.Snapshot now) {
        var view=new LinkedHashMap<String,Object>();   // Map.of refuses null
        view.put("id",d.id());view.put("label",d.label());view.put("targetOs",d.targetOs());view.put("status",now.status());view.put("createdAt",d.createdAt().toString());
        view.put("metrics",now.metrics()==null?null:now.metrics().view(now.metricsAgeSeconds()));return view;
    }
    private static String ref(HttpServletRequest r){return ((Sessions.App)r.getAttribute("app")).ref;}
    private static String text(JsonNode n,String key){if(!n.path(key).isTextual()||n.path(key).textValue().length()>80)throw new Failure(400,"INVALID_REQUEST");return n.path(key).textValue();}
    private static JsonNode body(HttpServletRequest r)throws IOException {
        if(!GatewayFilter.json(r))throw new Failure(415,"INVALID_REQUEST");
        byte[] bytes=r.getInputStream().readNBytes(1025);if(bytes.length>1024)throw new Failure(413,"INVALID_REQUEST");
        try{JsonNode n=Config.JSON.readTree(bytes);if(n==null||!n.isObject())throw new Failure(400,"INVALID_REQUEST");return n;}
        catch(com.fasterxml.jackson.core.JsonProcessingException e){throw new Failure(400,"INVALID_REQUEST");}
    }
}
