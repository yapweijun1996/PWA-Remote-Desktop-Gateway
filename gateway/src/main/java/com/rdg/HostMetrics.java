package com.rdg;

import java.nio.file.*;
import java.time.*;
import java.util.*;

/**
 * Load of the Linux computer this gateway runs on (docs/08). Off by default: it is right only when that computer is also the
 * local desktop, which the gateway cannot find out by itself (with Docker on a Mac it runs in a hidden Linux guest).
 * Reads /proc and the size of the state directory's file system, so a container needs no extra mount or privilege.
 */
final class HostMetrics {
    static final int SAMPLE_SECONDS=5;
    static final Duration STALE=Duration.ofSeconds(30);
    private record Sample(DeviceMetrics metrics,Instant at){}
    private final Path stat,meminfo,disk;private final Clock clock;
    private long[] lastCpu;private volatile Sample latest;

    HostMetrics(Path proc,Path disk,Clock clock){stat=proc.resolve("stat");meminfo=proc.resolve("meminfo");this.disk=disk;this.clock=clock;}

    /** Null when switched off. A gateway that is told to report its host but cannot read it refuses to start. */
    static HostMetrics load(Map<String,String> env,Path proc,Path disk,Clock clock) {
        String flag=env.getOrDefault("RDG_HOST_METRICS_ENABLED","false");
        if(!Set.of("true","false").contains(flag))throw new IllegalArgumentException("Invalid host metrics flag");
        if(flag.equals("false"))return null;
        var metrics=new HostMetrics(proc,disk,clock);
        if(!Files.isReadable(metrics.stat)||!Files.isReadable(metrics.meminfo))throw new IllegalArgumentException("Host metrics need Linux");
        metrics.sample();return metrics;
    }

    /** Runs on the gateway's timer, so it never throws. A value that cannot be read is null, never 0; there is no GPU counter to read. */
    synchronized void sample() {
        Long[] memory=memory(),storage=storage();
        latest=new Sample(new DeviceMetrics(cpu(),null,memory[0],memory[1],storage[0],storage[1]),clock.instant());
    }
    /** The browser's view, or null when the last sample is too old. */
    Map<String,Object> view() {
        var now=latest;if(now==null)return null;
        long age=Math.max(0,Duration.between(now.at,clock.instant()).toSeconds());
        return age>STALE.toSeconds()?null:now.metrics.view(age);
    }

    /** Busy share since the previous sample; the first sample has none. */
    private Integer cpu() {
        long[] previous=lastCpu,current=cpuTimes();lastCpu=current;
        if(previous==null||current==null)return null;
        long busy=current[0]-previous[0],total=current[1]-previous[1];
        return total<=0||busy<0||busy>total?null:(int)Math.round(100.0*busy/total);
    }
    /** {busy, total} ticks: user nice system idle iowait irq softirq steal. Guest time is already part of user time. */
    private long[] cpuTimes() {
        try(var lines=Files.newBufferedReader(stat)) {
            String line=lines.readLine();if(line==null)return null;
            String[] f=line.trim().split("\\s+");if(f.length<9||!f[0].equals("cpu"))return null;
            long total=0;for(int i=1;i<=8;i++)total+=Long.parseLong(f[i]);
            return new long[]{total-Long.parseLong(f[4])-Long.parseLong(f[5]),total};
        }catch(Exception e){return null;}
    }
    /** Used is what is not available to a new program, so file cache does not count as used. */
    private Long[] memory() {
        try {
            Long total=null,available=null;
            for(String line:Files.readAllLines(meminfo)) {
                String[] f=line.trim().split("\\s+");if(f.length<2)continue;
                if(f[0].equals("MemTotal:"))total=Long.parseLong(f[1])*1024;else if(f[0].equals("MemAvailable:"))available=Long.parseLong(f[1])*1024;
            }
            return total==null||available==null?new Long[2]:pair(total-available,total);
        }catch(Exception e){return new Long[2];}
    }
    private Long[] storage() {
        try{var store=Files.getFileStore(disk);return pair(store.getTotalSpace()-store.getUnallocatedSpace(),store.getTotalSpace());}
        catch(Exception e){return new Long[2];}
    }
    private static Long[] pair(long used,long total){return total>0&&used>=0&&used<=total?new Long[]{used,total}:new Long[2];}
}
