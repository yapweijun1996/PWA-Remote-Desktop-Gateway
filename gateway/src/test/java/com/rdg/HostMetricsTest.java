package com.rdg;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

class HostMetricsTest {
    @TempDir Path proc;
    final Fixtures.Time clock=new Fixtures.Time();
    static final Map<String,String> ON=Map.of("RDG_HOST_METRICS_ENABLED","true");

    void stat(String numbers) throws Exception {Files.writeString(proc.resolve("stat"),"cpu  "+numbers+"\ncpu0 1 1 1 1 1 1 1 1 0 0\n");}
    void memory(String text) throws Exception {Files.writeString(proc.resolve("meminfo"),text);}
    HostMetrics start() throws Exception {
        stat("100 0 100 800 0 0 0 0 0 0");memory("MemTotal:  1000 kB\nMemFree: 10 kB\nMemAvailable:  250 kB\n");
        return HostMetrics.load(ON,proc,proc,clock);
    }

    @Test void isOffUnlessTurnedOnAndRefusesAnUnusableSetting() {
        assertNull(HostMetrics.load(Map.of(),proc,proc,clock));
        assertNull(HostMetrics.load(Map.of("RDG_HOST_METRICS_ENABLED","false"),proc,proc,clock));
        assertThrows(IllegalArgumentException.class,()->HostMetrics.load(Map.of("RDG_HOST_METRICS_ENABLED","yes"),proc,proc,clock));
        assertThrows(IllegalArgumentException.class,()->HostMetrics.load(ON,proc.resolve("missing"),proc,clock),"not a Linux host");
    }
    @Test void cpuIsTheBusyShareBetweenTwoSamples() throws Exception {
        var metrics=start();assertNull(metrics.view().get("cpu"),"one sample has no share, and it is never 0");
        stat("130 0 110 850 10 0 0 0 0 0");metrics.sample();   // 40 busy of 100; waiting for the disk is not busy
        assertEquals(40,metrics.view().get("cpu"));
        stat("5 0 5 5 0 0 0 0 0 0");metrics.sample();assertNull(metrics.view().get("cpu"),"counters that went back give no number");
    }
    @Test void memoryLeavesOutFileCacheAndGpuIsUnknown() throws Exception {
        var view=start().view();
        assertEquals(Map.of("used",750L*1024,"total",1000L*1024),view.get("memory"));
        assertTrue(view.containsKey("gpu")&&view.get("gpu")==null);
        var disk=(Map<?,?>)view.get("disk");assertTrue((Long)disk.get("total")>0&&(Long)disk.get("used")<=(Long)disk.get("total"));
    }
    @Test void anUnreadableValueIsUnknownAndNeverStopsTheTimer() throws Exception {
        var metrics=start();memory("MemTotal: many kB\n");stat("broken");metrics.sample();
        assertNull(metrics.view().get("memory"));assertNull(metrics.view().get("cpu"));assertNotNull(metrics.view().get("disk"));
        Files.delete(proc.resolve("stat"));Files.delete(proc.resolve("meminfo"));assertDoesNotThrow(metrics::sample);
    }
    @Test void anOldSampleIsNotShown() throws Exception {
        var metrics=start();clock.now=clock.now.plusSeconds(30);assertEquals(30L,metrics.view().get("ageSeconds"));
        clock.now=clock.now.plusSeconds(1);assertNull(metrics.view());
    }
}
