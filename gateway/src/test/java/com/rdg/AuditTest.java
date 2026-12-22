package com.rdg;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import static org.junit.jupiter.api.Assertions.*;

class AuditTest {
    @TempDir Path dir;
    @Test void retentionAndNodeRestoreBinding() throws Exception {
        var time=new Fixtures.Time();String ref="a".repeat(24);
        try(var audit=new Audit(dir,time,"fixture-node")){
            audit.record(ref,"BOOTSTRAP","AUTHORIZED");assertEquals(1,audit.history(ref).size());time.advance(31*86400);
            audit.record(ref,"DENY","AUTH_REQUIRED");assertEquals(1,audit.history(ref).size());
            assertThrows(IllegalArgumentException.class,()->audit.record(ref,"PAYLOAD","USER_TYPED_SECRET"));
        }
        assertThrows(Exception.class,()->new Audit(dir,time,"wrong-node"));
        try(var restored=new Audit(dir,time,"fixture-node")){assertEquals(1,restored.history(ref).size());}
    }
    static long count(java.util.List<java.util.Map<String,String>> rows,String event,String reason){
        return rows.stream().filter(r->r.get("event").equals(event)&&r.get("reason").equals(reason)).count();
    }
    static long stored(Path dir,String sql) throws Exception {
        try(var db=java.sql.DriverManager.getConnection("jdbc:sqlite:"+dir.resolve("metadata.sqlite"));var s=db.createStatement();var r=s.executeQuery(sql)){r.next();return r.getLong(1);}
    }
    @Test void deviceIdIsKeptBesideAnUnchangedAuditTableAndSecretShapedValuesAreRefused() throws Exception {
        var time=new Fixtures.Time();String ref="a".repeat(24),device="dev_"+"0".repeat(24);
        try(var audit=new Audit(dir,time,"fixture-node")){
            audit.record(ref,"REVOKE","DEVICE_REVOKED",device);audit.record(ref,"UPDATE","BOUNDARY_RESERVED");
            var rows=audit.history(ref);
            assertEquals(java.util.List.of(device),rows.stream().filter(r->r.containsKey("deviceId")).map(r->r.get("deviceId")).toList());
            assertThrows(IllegalArgumentException.class,()->audit.record(ref,"PAIR","PAIRED",Sessions.random()));
            assertThrows(IllegalArgumentException.class,()->audit.record(ref,"PAIR","PAIRED","ABCDEFGH23"));
            assertEquals(7,stored(dir,"SELECT COUNT(*) FROM pragma_table_info('audit')"),"an older build must still be able to insert");
            time.advance(31*86400);audit.record(ref,"UPDATE","BOUNDARY_RESERVED");
            assertEquals(0,stored(dir,"SELECT COUNT(*) FROM audit_device"),"device rows are purged with their records");
        }
    }
    @Test void refusalsAreRateLimitedAndCannotEvictOrHideOtherRecords() throws Exception {
        var time=new Fixtures.Time();String ref="a".repeat(24);
        try(var audit=new Audit(dir,time,"fixture-node")){
            audit.record(ref,"BOOTSTRAP","AUTHORIZED");
            for(int i=0;i<200;i++)audit.refused("anonymous",new Failure(403,"PAIRING_INVALID"));
            assertEquals(Audit.REFUSALS_PER_WINDOW,stored(dir,"SELECT COUNT(*) FROM audit WHERE event='DENY'"));
            audit.refused(ref,new Failure(403,"PAIRING_INVALID"));   // a signed-in caller has a separate allowance
            assertEquals(1,stored(dir,"SELECT COUNT(*) FROM audit WHERE event='DENY' AND user_ref='"+ref+"'"));
            audit.refused("anonymous",new Failure(400,"INVALID_REQUEST"));audit.refused("anonymous",new Failure(404,"NOT_FOUND"));
            assertEquals(Audit.REFUSALS_PER_WINDOW+1,stored(dir,"SELECT COUNT(*) FROM audit WHERE event='DENY'"));
            for(int window=0;window<110;window++){
                time.advance(Audit.REFUSAL_WINDOW.toSeconds());
                for(int i=0;i<20;i++)audit.refused("anonymous",new Failure(401,"AUTH_REQUIRED"));
            }
            assertEquals(Audit.MAX_REFUSALS,stored(dir,"SELECT COUNT(*) FROM audit WHERE event='DENY'"));
            var rows=audit.history(ref);assertEquals(1,count(rows,"BOOTSTRAP","AUTHORIZED"),"a flood does not push out other records");
            assertEquals(Audit.ANONYMOUS_REFUSALS_SHOWN,rows.stream().filter(r->r.get("event").equals("DENY")&&r.get("reason").equals("AUTH_REQUIRED")).count());
        }
    }
    @Test void anAuditStoreThatCannotBeWrittenNeverEscapesTheBestEffortPaths() throws Exception {
        var audit=new Audit(dir,new Fixtures.Time(),"fixture-node");audit.close();
        assertDoesNotThrow(()->audit.refused("anonymous",new Failure(401,"AUTH_REQUIRED")));
        assertDoesNotThrow(()->audit.note("anonymous","REVOKE","LOGOUT",null));
        assertEquals("AUDIT_UNAVAILABLE",assertThrows(Failure.class,()->audit.record("anonymous","PAIR","PAIRED",null)).code);
    }
}
