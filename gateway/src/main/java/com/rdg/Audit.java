package com.rdg;

import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.sql.*;
import java.time.*;
import java.util.*;

/** Fixed metadata schema. No arbitrary text, request bodies, tokens or transport payloads. */
final class Audit implements AutoCloseable {
    private final Connection db;
    private final Clock clock;
    private final String node;
    private static final Set<String> EVENTS=Set.of("BOOTSTRAP","CONNECT","END","DENY","UPDATE","OPEN","PAIR_CODE","PAIR","ENROLL","REVOKE");
    static final int MAX_EVENTS=10000, MAX_REFUSALS=1000, REFUSALS_PER_WINDOW=10, ANONYMOUS_REFUSALS_SHOWN=10;
    static final Duration REFUSAL_WINDOW=Duration.ofMinutes(10);
    /** Keys are (user reference, failure code): both come from a small server-controlled set. */
    private final Map<String,ArrayDeque<Instant>> refusals=new HashMap<>();
    Audit(Path directory,Clock clock,String node) throws Exception {
        this.clock=clock;this.node=node;
        if(Files.isSymbolicLink(directory))throw new IllegalArgumentException("Invalid state directory");
        Files.createDirectories(directory);
        Files.setPosixFilePermissions(directory,PosixFilePermissions.fromString("rwx------"));
        Path path=directory.resolve("metadata.sqlite");
        if(Files.exists(path,LinkOption.NOFOLLOW_LINKS) && (!Files.isRegularFile(path,LinkOption.NOFOLLOW_LINKS)||Files.isSymbolicLink(path)))throw new IllegalArgumentException("Invalid database path");
        db=DriverManager.getConnection("jdbc:sqlite:"+path);
        Files.setPosixFilePermissions(path,PosixFilePermissions.fromString("rw-------"));
        try(var s=db.createStatement()) {
            s.execute("PRAGMA journal_mode=DELETE");
            s.execute("PRAGMA busy_timeout=3000");
            s.execute("CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)");
            s.execute("CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY, at TEXT NOT NULL, user_ref TEXT NOT NULL, node TEXT NOT NULL, event TEXT NOT NULL, reason TEXT NOT NULL, build TEXT NOT NULL)");
            // Kept beside the audit table, not as a new column, so an older build can still write to this database.
            s.execute("CREATE TABLE IF NOT EXISTS audit_device(id TEXT PRIMARY KEY, device TEXT NOT NULL)");
        }
        try(var insert=db.prepareStatement("INSERT OR IGNORE INTO metadata VALUES('node_id',?)")) {insert.setString(1,node);insert.executeUpdate();}
        try(var statement=db.createStatement();var result=statement.executeQuery("SELECT value FROM metadata WHERE key='node_id'")) {
            if(!result.next()||!node.equals(result.getString(1))){db.close();throw new IllegalArgumentException("Database belongs to a different node");}
        }
        purge();
    }
    synchronized String record(String userRef,String event,String reason) {return record(userRef,event,reason,null);}
    /** `device` is an opaque identifier only: the configured desktop, a registered device, or a trusted-browser record. */
    synchronized String record(String userRef,String event,String reason,String device) {
        if(!userRef.matches("[a-f0-9]{24}|anonymous") || !EVENTS.contains(event) || !reason.matches("[A-Z_]{2,64}")
            || (device!=null && !device.matches("[a-z][a-z0-9-]{2,39}|dev_[0-9a-f]{24}|[A-Za-z0-9_-]{22}")))throw new IllegalArgumentException("Invalid audit metadata");
        String id=UUID.randomUUID().toString();
        try {
            try(var s=db.prepareStatement("INSERT INTO audit VALUES(?,?,?,?,?,?,?)")) {
                s.setString(1,id);s.setString(2,clock.instant().toString());s.setString(3,userRef);s.setString(4,node);s.setString(5,event);s.setString(6,reason);s.setString(7,"1.0.0");s.executeUpdate();
            }
            if(device!=null)try(var s=db.prepareStatement("INSERT INTO audit_device VALUES(?,?)")) {s.setString(1,id);s.setString(2,device);s.executeUpdate();}
            purge();return id;
        }catch(SQLException e){throw new Failure(503,"AUDIT_UNAVAILABLE");}
    }
    /** Best effort, for records written after an action that must stand (a revocation) or that already happened. */
    void note(String userRef,String event,String reason,String device) {
        try{record(userRef,event,reason,device);}catch(RuntimeException ignored){}
    }
    /**
     * Records refused access, rate limited because unauthenticated callers can cause it. Never throws: the refusal stands
     * whether or not it could be recorded. Failures that are not about authority (bad input, unknown route) are skipped.
     */
    synchronized void refused(String userRef,Failure failure) {
        if(failure.status!=401 && failure.status!=403 && failure.status!=429
            && !Set.of("DEVICE_UNKNOWN","DEVICE_NOT_FOUND","DEVICE_LIMIT","INTENT_USED","INTENT_EXPIRED").contains(failure.code))return;
        Instant now=clock.instant();
        var window=refusals.computeIfAbsent(userRef+":"+failure.code,k->new ArrayDeque<>());
        while(!window.isEmpty() && !now.isBefore(window.peekFirst().plus(REFUSAL_WINDOW)))window.pollFirst();
        if(window.size()>=REFUSALS_PER_WINDOW)return;
        window.addLast(now);
        note(userRef,"DENY",failure.code,null);
    }
    /** Refusals have their own quota, so a flood of them cannot push out the other records. */
    private void purge() throws SQLException {
        try(var s=db.prepareStatement("DELETE FROM audit WHERE at < ?"
                +" OR id IN (SELECT id FROM audit WHERE event<>'DENY' ORDER BY at DESC LIMIT -1 OFFSET "+MAX_EVENTS+")"
                +" OR id IN (SELECT id FROM audit WHERE event='DENY' ORDER BY at DESC LIMIT -1 OFFSET "+MAX_REFUSALS+")")) {
            s.setString(1,clock.instant().minus(Duration.ofDays(30)).toString());s.executeUpdate();
        }
        try(var s=db.createStatement()){s.executeUpdate("DELETE FROM audit_device WHERE id NOT IN (SELECT id FROM audit)");}
    }
    /**
     * The caller's records plus those without an identity (pairing, unverified refusals). Only a few anonymous refusals
     * are included, so they cannot fill the view.
     */
    synchronized List<Map<String,String>> history(String ref) {
        try(var s=db.prepareStatement("SELECT a.id,a.at,a.event,a.reason,a.build,d.device FROM audit a LEFT JOIN audit_device d ON d.id=a.id"
                +" WHERE a.user_ref=? OR (a.user_ref='anonymous' AND (a.event<>'DENY' OR a.id IN"
                +" (SELECT id FROM audit WHERE user_ref='anonymous' AND event='DENY' ORDER BY at DESC LIMIT "+ANONYMOUS_REFUSALS_SHOWN+")))"
                +" ORDER BY a.at DESC LIMIT 50")) {
            s.setString(1,ref);try(var rs=s.executeQuery()) {
                List<Map<String,String>> result=new ArrayList<>();
                while(rs.next()) {
                    var row=new LinkedHashMap<String,String>(Map.of("auditId",rs.getString(1),"at",rs.getString(2),"event",rs.getString(3),"reason",rs.getString(4),"build",rs.getString(5)));
                    if(rs.getString(6)!=null)row.put("deviceId",rs.getString(6));
                    result.add(row);
                }
                return result;
            }
        }catch(SQLException e){throw new Failure(503,"AUDIT_UNAVAILABLE");}
    }
    public synchronized void close() throws SQLException { db.close(); }
}
