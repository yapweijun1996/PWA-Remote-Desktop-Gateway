package com.rdg;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

/**
 * The latest load numbers of one device (docs/08). A null value means the agent could not read it. Held in memory only:
 * never stored, never logged, and never used for a decision.
 */
record DeviceMetrics(Integer cpu,Integer gpu,Long memUsed,Long memTotal,Long diskUsed,Long diskTotal) {
    private static final Set<String> FIELDS=Set.of("t","cpu","gpu","memUsed","memTotal","diskUsed","diskTotal");
    private static final long MAX_BYTES=(1L<<53)-1;   // exact in a browser number

    /** The sample, or null when any field is missing, extra or out of range. */
    static DeviceMetrics parse(JsonNode m) {
        if(m.size()!=FIELDS.size())return null;
        for(String field:FIELDS)if(!m.has(field))return null;
        try {
            Long cpu=number(m,"cpu",100),gpu=number(m,"gpu",100),memUsed=number(m,"memUsed",MAX_BYTES),memTotal=number(m,"memTotal",MAX_BYTES),
                diskUsed=number(m,"diskUsed",MAX_BYTES),diskTotal=number(m,"diskTotal",MAX_BYTES);
            if(!pair(memUsed,memTotal)||!pair(diskUsed,diskTotal))return null;
            return new DeviceMetrics(cpu==null?null:cpu.intValue(),gpu==null?null:gpu.intValue(),memUsed,memTotal,diskUsed,diskTotal);
        }catch(IllegalArgumentException e){return null;}
    }
    private static Long number(JsonNode m,String field,long max) {
        JsonNode n=m.get(field);if(n.isNull())return null;
        if(!n.isIntegralNumber()||!n.canConvertToLong()||n.longValue()<0||n.longValue()>max)throw new IllegalArgumentException(field);
        return n.longValue();
    }
    private static boolean pair(Long used,Long total){return used==null&&total==null||used!=null&&total!=null&&total>0&&used<=total;}

    /** The browser's view; percentages stay null and sizes become one object or null. */
    Map<String,Object> view(long ageSeconds) {
        var view=new LinkedHashMap<String,Object>();
        view.put("ageSeconds",ageSeconds);view.put("cpu",cpu);view.put("gpu",gpu);view.put("memory",size(memUsed,memTotal));view.put("disk",size(diskUsed,diskTotal));
        return view;
    }
    private static Map<String,Object> size(Long used,Long total){return used==null?null:Map.of("used",used,"total",total);}
}
