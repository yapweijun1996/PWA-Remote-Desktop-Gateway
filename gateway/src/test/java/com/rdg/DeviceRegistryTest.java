package com.rdg;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.*;
import java.sql.*;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

class DeviceRegistryTest {
    @TempDir Path dir;
    Fixtures.Time clock=new Fixtures.Time();
    DeviceRegistry registry;

    @BeforeEach void open() throws Exception {registry=new DeviceRegistry(dir.resolve("reg"),clock);}
    @AfterEach void close() throws Exception {registry.close();}

    static KeyPair keys() throws Exception {return KeyPairGenerator.getInstance("Ed25519").generateKeyPair();}
    static String pub(KeyPair k){return Base64.getEncoder().encodeToString(k.getPublic().getEncoded());}
    static int status(Runnable r){try{r.run();return 0;}catch(Failure f){return f.status;}}
    static String code(Runnable r){try{r.run();return "OK";}catch(Failure f){return f.code;}}

    @Test void pairingIsSingleUseHashedAndSubjectBound() throws Exception {
        var pairing=registry.issue("owner-1","Mac mini","macos");
        assertTrue(pairing.code().matches("[A-Z2-9]{10}"));
        assertFalse(pairing.toString().contains(pairing.code()),"code never printed");
        String id=registry.redeem(pairing.code(),pub(keys()),"src-a");
        assertTrue(id.matches("dev_[0-9a-f]{24}"));
        assertEquals("PAIRING_INVALID",code(()->registry.redeem(pairing.code(),pub(keysUnchecked()),"src-a")),"reuse refused");
        assertTrue(registry.mayUse("owner-1",id));assertFalse(registry.mayUse("owner-2",id));
        assertEquals(1,registry.list("owner-1").size());assertTrue(registry.list("owner-2").isEmpty());
        // Neither the code nor the subject is stored in plaintext.
        try(var c=DriverManager.getConnection("jdbc:sqlite:"+dir.resolve("reg/device-registry.sqlite"));var rs=c.createStatement().executeQuery("SELECT group_concat(digest||owner,',') FROM pairing_codes")) {
            rs.next();String text=String.valueOf(rs.getString(1));assertFalse(text.contains(pairing.code()));assertFalse(text.contains("owner-1"));
        }
    }
    static KeyPair keysUnchecked(){try{return keys();}catch(Exception e){throw new RuntimeException(e);}}

    @Test void expiredCodeAndBadKeysAreRefusedWithFixedCodes() throws Exception {
        var pairing=registry.issue("owner-1","Mac","macos");
        clock.advance(DeviceRegistry.PAIRING_TTL.toSeconds()+1);
        assertEquals("PAIRING_INVALID",code(()->registry.redeem(pairing.code(),pub(keysUnchecked()),"s1")));
        var live=registry.issue("owner-1","Mac","macos");
        assertEquals("INVALID_REQUEST",code(()->registry.redeem(live.code(),"not-base64!!","s2")));
        assertEquals("INVALID_REQUEST",code(()->registry.redeem(live.code(),Base64.getEncoder().encodeToString(new byte[40]),"s3")),"not an Ed25519 key");
        assertEquals("INVALID_REQUEST",code(()->registry.redeem(live.code(),"A".repeat(300),"s4")));
        assertEquals("PAIRING_INVALID",code(()->registry.redeem("short",pub(keysUnchecked()),"s5")));
        assertEquals("PAIRING_INVALID",code(()->registry.redeem("AAAAAAAAAA",pub(keysUnchecked()),"s6")));
        assertEquals("OK",code(()->registry.redeem(live.code(),pub(keysUnchecked()),"s7")),"a refused attempt did not burn the code");
    }

    @Test void redeemAttemptsAreRateLimitedPerSource() throws Exception {
        String key=pub(keys());
        for(int i=0;i<DeviceRegistry.MAX_ATTEMPTS;i++)assertEquals("PAIRING_INVALID",code(()->registry.redeem("AAAAAAAAAA",key,"attacker")));
        assertEquals("PAIRING_RATE_LIMITED",code(()->registry.redeem("AAAAAAAAAA",key,"attacker")));
        assertEquals("PAIRING_INVALID",code(()->registry.redeem("AAAAAAAAAA",key,"other")),"another source is not blocked");
        clock.advance(DeviceRegistry.ATTEMPT_WINDOW.toSeconds()+1);
        assertEquals("PAIRING_INVALID",code(()->registry.redeem("AAAAAAAAAA",key,"attacker")),"window expires");
    }

    @Test void aGlobalCapStopsAttemptsSpreadOverManySources() throws Exception {
        String key=pub(keys());
        for(int i=0;i<DeviceRegistry.MAX_GLOBAL_ATTEMPTS;i++)assertEquals("PAIRING_INVALID",code(()->registry.redeem("AAAAAAAAAA",key,"spoofed-"+java.util.UUID.randomUUID())));
        assertEquals("PAIRING_RATE_LIMITED",code(()->registry.redeem("AAAAAAAAAA",key,"fresh-source")));
        var pairing=registry.issue("o","Mac","macos");
        assertEquals("PAIRING_RATE_LIMITED",code(()->registry.redeem(pairing.code(),key,"owner-agent")),"even a valid code waits while the cap is hit");
        clock.advance(DeviceRegistry.ATTEMPT_WINDOW.toSeconds()+1);
        var later=registry.issue("o","Mac","macos");
        assertEquals("OK",code(()->registry.redeem(later.code(),key,"owner-agent")),"the cap clears after the window");
    }

    @Test void issueValidatesInputAndLimits() {
        assertEquals(401,status(()->registry.issue("","Mac","macos")));
        assertEquals(401,status(()->registry.issue(null,"Mac","macos")));
        assertEquals(400,status(()->registry.issue("o","","macos")));
        assertEquals(400,status(()->registry.issue("o","x".repeat(81),"macos")));
        assertEquals(400,status(()->registry.issue("o","bad\nlabel","macos")));
        assertEquals(400,status(()->registry.issue("o","Mac","freebsd")));
        for(int i=0;i<DeviceRegistry.MAX_ACTIVE_CODES;i++)registry.issue("o","Mac"+i,"linux");
        assertEquals(429,status(()->registry.issue("o","Mac","linux")));
        registry.issue("someone-else","Mac","linux");   // limits are per owner
    }

    @Test void revokeIsOwnerOnlyAndEnumerationSafe() throws Exception {
        var kp=keys();var id=registry.redeem(registry.issue("owner-1","Mac","macos").code(),pub(kp),"s");
        assertEquals("DEVICE_NOT_FOUND",code(()->registry.revoke("owner-2",id)));
        assertEquals("DEVICE_NOT_FOUND",code(()->registry.revoke("owner-1","dev_"+"0".repeat(24))),"same code for missing and foreign");
        assertTrue(registry.mayUse("owner-1",id));
        registry.revoke("owner-1",id);
        assertFalse(registry.mayUse("owner-1",id));assertTrue(registry.list("owner-1").isEmpty());assertFalse(registry.active(id));
        assertEquals("DEVICE_NOT_FOUND",code(()->registry.revoke("owner-1",id)),"second revoke");
        byte[] nonce=new byte[24];var sig=Signature.getInstance("Ed25519");sig.initSign(kp.getPrivate());sig.update(nonce);
        assertFalse(registry.verify(id,nonce,sig.sign()),"a revoked device can no longer authenticate");
    }

    @Test void signatureVerificationRejectsWrongKeyNonceAndShape() throws Exception {
        var kp=keys();var id=registry.redeem(registry.issue("o","Mac","macos").code(),pub(kp),"s");
        byte[] nonce=new byte[24];new SecureRandom().nextBytes(nonce);
        var sig=Signature.getInstance("Ed25519");sig.initSign(kp.getPrivate());sig.update(nonce);byte[] good=sig.sign();
        assertTrue(registry.verify(id,nonce,good));
        byte[] other=nonce.clone();other[0]^=1;assertFalse(registry.verify(id,other,good),"signature is bound to the nonce");
        var wrong=keys();sig.initSign(wrong.getPrivate());sig.update(nonce);assertFalse(registry.verify(id,nonce,sig.sign()));
        assertFalse(registry.verify(id,nonce,new byte[10]));assertFalse(registry.verify(id,nonce,null));assertFalse(registry.verify("dev_"+"1".repeat(24),nonce,good));assertFalse(registry.verify(null,nonce,good));
    }

    @Test void storageIsOwnerOnlyAndRefusesSymlinks() throws Exception {
        assertEquals("rw-------",PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.resolve("reg/device-registry.sqlite"))));
        assertEquals("rwx------",PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.resolve("reg"))));
        Path real=Files.createDirectories(dir.resolve("real")),link=dir.resolve("link");Files.createSymbolicLink(link,real);
        assertThrows(IllegalArgumentException.class,()->new DeviceRegistry(link,clock));
    }

    @Test void registrySurvivesRestart() throws Exception {
        var kp=keys();var id=registry.redeem(registry.issue("o","Mac","macos").code(),pub(kp),"s");registry.close();
        registry=new DeviceRegistry(dir.resolve("reg"),clock);
        assertTrue(registry.mayUse("o",id));
    }
    @Test void refusedAttemptsFromManySourcesDoNotGrowTheLimitTableWithoutBound() throws Exception {
        // Almost all of these are refused by the global limit; a refused call must not leave a permanent entry behind.
        for(int n=0;n<DeviceRegistry.MAX_SOURCES*3;n++)try{registry.redeem("AAAAAAAAAA","x","src-"+n);}catch(Failure expected){}
        assertTrue(registry.trackedSources()<=DeviceRegistry.MAX_SOURCES+2,"tracked "+registry.trackedSources());
    }
}
