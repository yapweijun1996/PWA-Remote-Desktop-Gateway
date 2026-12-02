package com.rdg;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.*;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.sql.*;
import java.time.*;
import java.util.*;

/**
 * Server-owned registry of agent-paired devices (docs/20, M0). Browser requests never supply host, port or protocol; a device is
 * only ever reached by its Device ID. Pairing codes and owner identities are stored as SHA-256 digests, never in plaintext.
 * The device credential is an Ed25519 public key; the private key never leaves the device.
 */
final class DeviceRegistry implements AutoCloseable {
    record Pairing(String code, Instant expiresAt) {
        @Override public String toString() { return "Pairing[expiresAt="+expiresAt+"]"; }   // never print the code
    }
    record DeviceInfo(String id, String label, String targetOs, Instant createdAt) {}

    static final Duration PAIRING_TTL=Duration.ofMinutes(10);
    static final int MAX_ACTIVE_CODES=5, MAX_DEVICES=32, MAX_ATTEMPTS=5, MAX_GLOBAL_ATTEMPTS=30, MAX_SOURCES=1024;
    int trackedSources(){return attempts.size();}
    private static final String GLOBAL="\u0000global";
    static final Duration ATTEMPT_WINDOW=Duration.ofMinutes(10);
    private static final String ALPHABET="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final Set<String> TARGETS=Set.of("macos","windows","linux");
    private static final SecureRandom RANDOM=new SecureRandom();
    private static final Set<PosixFilePermission> DIRECTORY_MODE=PosixFilePermissions.fromString("rwx------");
    private static final Set<PosixFilePermission> FILE_MODE=PosixFilePermissions.fromString("rw-------");
    private final Connection db;
    private final Clock clock;
    private final Map<String,ArrayDeque<Instant>> attempts=new HashMap<>();

    DeviceRegistry(Path stateDir,Clock clock) throws Exception {
        this.clock=Objects.requireNonNull(clock);
        Path directory=stateDir.toAbsolutePath().normalize();
        if(Files.isSymbolicLink(directory))throw new IllegalArgumentException("Registry storage unavailable");
        if(!Files.exists(directory,LinkOption.NOFOLLOW_LINKS))Files.createDirectories(directory,PosixFilePermissions.asFileAttribute(DIRECTORY_MODE));
        Path file=directory.resolve("device-registry.sqlite");
        if(Files.isSymbolicLink(file))throw new IllegalArgumentException("Registry storage unavailable");
        if(!Files.exists(file,LinkOption.NOFOLLOW_LINKS))Files.createFile(file,PosixFilePermissions.asFileAttribute(FILE_MODE));
        Connection opened=DriverManager.getConnection("jdbc:sqlite:"+file);
        try(var s=opened.createStatement()) {
            s.execute("PRAGMA journal_mode=DELETE");s.execute("PRAGMA busy_timeout=5000");s.execute("PRAGMA secure_delete=ON");s.execute("PRAGMA max_page_count=256");
            s.execute("CREATE TABLE IF NOT EXISTS pairing_codes(digest TEXT PRIMARY KEY,owner TEXT NOT NULL,label TEXT NOT NULL,target_os TEXT NOT NULL,expires_at TEXT NOT NULL,used INTEGER NOT NULL DEFAULT 0)");
            s.execute("CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,owner TEXT NOT NULL,label TEXT NOT NULL,target_os TEXT NOT NULL,public_key TEXT NOT NULL,created_at TEXT NOT NULL,revoked_at TEXT)");
            db=opened;
        }catch(Exception e){opened.close();throw new IllegalArgumentException("Registry storage unavailable");}
    }

    static String digest(String value) {
        try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));}
        catch(NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }

    /** Add Device mints a code only; it never accepts an address. Bound to the verified owner subject. */
    synchronized Pairing issue(String subject,String label,String targetOs) {
        if(subject==null||subject.isBlank()||subject.length()>256)throw new Failure(401,"AUTH_REQUIRED");
        if(label==null||label.isBlank()||label.length()>80||label.chars().anyMatch(Character::isISOControl)||!TARGETS.contains(targetOs))throw new Failure(400,"INVALID_REQUEST");
        String owner=digest(subject),now=clock.instant().toString();
        try {
            try(var s=db.prepareStatement("DELETE FROM pairing_codes WHERE expires_at<? OR used=1")){s.setString(1,now);s.executeUpdate();}
            if(count("SELECT COUNT(*) FROM pairing_codes WHERE owner=?",owner)>=MAX_ACTIVE_CODES)throw new Failure(429,"PAIRING_LIMIT");
            if(count("SELECT COUNT(*) FROM devices WHERE owner=? AND revoked_at IS NULL",owner)>=MAX_DEVICES)throw new Failure(409,"DEVICE_LIMIT");
            byte[] bytes=new byte[10];RANDOM.nextBytes(bytes);
            StringBuilder code=new StringBuilder();for(byte b:bytes)code.append(ALPHABET.charAt((b&0xff)%ALPHABET.length()));
            Instant expires=clock.instant().plus(PAIRING_TTL);
            try(var s=db.prepareStatement("INSERT INTO pairing_codes(digest,owner,label,target_os,expires_at) VALUES(?,?,?,?,?)")) {
                s.setString(1,digest(code.toString()));s.setString(2,owner);s.setString(3,label);s.setString(4,targetOs);s.setString(5,expires.toString());s.executeUpdate();
            }
            return new Pairing(code.toString(),expires);
        }catch(Failure f){throw f;}catch(Exception e){throw new Failure(503,"REGISTRY_UNAVAILABLE");}
    }

    /**
     * Agent side: redeems a code with its locally generated public key (Base64 X.509 DER, Ed25519). Single use via an atomic update;
     * every refusal (unknown, reused, expired) is one fixed code, and attempts are limited per source.
     */
    synchronized String redeem(String code,String publicKeyB64,String source) {
        Instant now=clock.instant();
        // Per-source limit plus a global cap: the source may come from a forwarded header, so it must not be the only defence.
        // Bound the table before anything is added: refused calls also create an entry, so this must not sit behind the limit check.
        if(attempts.size()>MAX_SOURCES){for(String key:List.copyOf(attempts.keySet()))window(key,now);attempts.values().removeIf(ArrayDeque::isEmpty);}
        var global=window(GLOBAL,now);var window=window(source==null||source.isBlank()?"unknown":source,now);
        if(window.size()>=MAX_ATTEMPTS||global.size()>=MAX_GLOBAL_ATTEMPTS)throw new Failure(429,"PAIRING_RATE_LIMITED");
        window.addLast(now);global.addLast(now);
        byte[] key=validPublicKey(publicKeyB64);
        if(code==null||!code.matches("[A-Z2-9]{10}"))throw new Failure(403,"PAIRING_INVALID");
        try {
            db.setAutoCommit(false);
            try {
                String owner,label,target;
                try(var s=db.prepareStatement("UPDATE pairing_codes SET used=1 WHERE digest=? AND used=0 AND expires_at>=?")) {
                    s.setString(1,digest(code));s.setString(2,now.toString());
                    if(s.executeUpdate()!=1){db.rollback();throw new Failure(403,"PAIRING_INVALID");}
                }
                try(var s=db.prepareStatement("SELECT owner,label,target_os FROM pairing_codes WHERE digest=?")) {
                    s.setString(1,digest(code));var rs=s.executeQuery();rs.next();owner=rs.getString(1);label=rs.getString(2);target=rs.getString(3);
                }
                String id="dev_"+HexFormat.of().formatHex(randomBytes(12));
                try(var s=db.prepareStatement("INSERT INTO devices(id,owner,label,target_os,public_key,created_at) VALUES(?,?,?,?,?,?)")) {
                    s.setString(1,id);s.setString(2,owner);s.setString(3,label);s.setString(4,target);s.setString(5,Base64.getEncoder().encodeToString(key));s.setString(6,now.toString());s.executeUpdate();
                }
                db.commit();return id;
            }catch(Failure f){throw f;}catch(Exception e){db.rollback();throw new Failure(503,"REGISTRY_UNAVAILABLE");}
            finally{db.setAutoCommit(true);}
        }catch(Failure f){throw f;}catch(Exception e){throw new Failure(503,"REGISTRY_UNAVAILABLE");}
    }

    private ArrayDeque<Instant> window(String key,Instant now) {
        var q=attempts.computeIfAbsent(key,k->new ArrayDeque<>());
        while(!q.isEmpty()&&q.peekFirst().isBefore(now.minus(ATTEMPT_WINDOW)))q.pollFirst();
        return q;
    }
    private static byte[] randomBytes(int n){byte[] b=new byte[n];RANDOM.nextBytes(b);return b;}

    private static byte[] validPublicKey(String b64) {
        try {
            if(b64==null||b64.length()>256)throw new IllegalArgumentException();
            byte[] der=Base64.getDecoder().decode(b64);
            KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(der));return der;
        }catch(Exception e){throw new Failure(400,"INVALID_REQUEST");}
    }

    /** Only the owner's non-revoked devices are listed. */
    synchronized List<DeviceInfo> list(String subject) {
        var result=new ArrayList<DeviceInfo>();
        try(var s=db.prepareStatement("SELECT id,label,target_os,created_at FROM devices WHERE owner=? AND revoked_at IS NULL ORDER BY created_at")) {
            s.setString(1,digest(subject));var rs=s.executeQuery();
            while(rs.next())result.add(new DeviceInfo(rs.getString(1),rs.getString(2),rs.getString(3),Instant.parse(rs.getString(4))));
        }catch(Exception e){throw new Failure(503,"REGISTRY_UNAVAILABLE");}
        return List.copyOf(result);
    }

    synchronized boolean mayUse(String subject,String deviceId) {
        if(subject==null||deviceId==null)return false;
        try(var s=db.prepareStatement("SELECT 1 FROM devices WHERE id=? AND owner=? AND revoked_at IS NULL")) {
            s.setString(1,deviceId);s.setString(2,digest(subject));return s.executeQuery().next();
        }catch(Exception e){throw new Failure(503,"REGISTRY_UNAVAILABLE");}
    }

    synchronized boolean active(String deviceId) {
        try(var s=db.prepareStatement("SELECT 1 FROM devices WHERE id=? AND revoked_at IS NULL")){s.setString(1,deviceId==null?"":deviceId);return s.executeQuery().next();}
        catch(Exception e){return false;}
    }

    /** One fixed code for missing and foreign IDs, so IDs cannot be enumerated. */
    synchronized void revoke(String subject,String deviceId) {
        try(var s=db.prepareStatement("UPDATE devices SET revoked_at=? WHERE id=? AND owner=? AND revoked_at IS NULL")) {
            s.setString(1,clock.instant().toString());s.setString(2,deviceId==null?"":deviceId);s.setString(3,digest(subject==null?"":subject));
            if(s.executeUpdate()!=1)throw new Failure(404,"DEVICE_NOT_FOUND");
        }catch(Failure f){throw f;}catch(Exception e){throw new Failure(503,"REGISTRY_UNAVAILABLE");}
    }

    /** Device authentication: signature over a server nonce, checked against the stored public key of a non-revoked device. */
    synchronized boolean verify(String deviceId,byte[] nonce,byte[] signature) {
        if(deviceId==null||nonce==null||signature==null||signature.length!=64)return false;
        try(var s=db.prepareStatement("SELECT public_key FROM devices WHERE id=? AND revoked_at IS NULL")) {
            s.setString(1,deviceId);var rs=s.executeQuery();if(!rs.next())return false;
            PublicKey key=KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(rs.getString(1))));
            Signature verifier=Signature.getInstance("Ed25519");verifier.initVerify(key);verifier.update(nonce);return verifier.verify(signature);
        }catch(Exception e){return false;}
    }

    private int count(String sql,String owner) throws SQLException {
        try(var s=db.prepareStatement(sql)){s.setString(1,owner);var rs=s.executeQuery();rs.next();return rs.getInt(1);}
    }
    @Override public synchronized void close() throws Exception {db.close();}
}
