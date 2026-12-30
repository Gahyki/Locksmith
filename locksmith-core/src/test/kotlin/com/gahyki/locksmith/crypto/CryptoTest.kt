package com.gahyki.locksmith.crypto

import com.gahyki.locksmith.json.JsonWriter
import com.gahyki.locksmith.validation.ConstantTime
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale

/** Values Better Auth 1.7.30 made with a made-up secret; Kotlin must read and make the same. */
class CryptoTest {
    private val secret = "fixture-secret-not-real-0123456789abcdefABCDEF"
    private val box = SecretBox(secret)
    private val totpSecret = "q7Wm-2_xZkP0aL9sD3fG5hJ8kL1zX4cV"
    private val totpCipher =
        "647ecab5b713e37d97469945629f0e686dc7c5f83940ddb11d5f1a73c4c9918ecbfff44a87c6d838965efc34847a6e5d3f77c92a093fbc8609ef72c4efbe6f47f2257198042652d3"
    private val backupCodes = listOf(
        "abcde-12345", "FGHIJ-67890", "k1m2n-P3q4R", "s5t6u-V7w8X", "y9zA0-b1C2d", "E3f4G-h5I6j", "K7l8M-n9O0p", "Q1r2S-t3U4v", "W5x6Y-z7A8b", "C9d0E-f1G2h",
    )
    private val backupCipher =
        "0bcc47830dcacbc7246354247d572e4f327bebaf23bf2b895c21d2ab98ab0ca1c77c02f4bfc4140bba2d2fa06dbf9db5307ae994e17efce318eee27814e8711ea39f63518db1a1af91704be6c636999bfb24db3db6be6d939809e74c821d61c2b1469475463f5fb0fdff1d112e6c2b5c000b9a6d4279548775a82339b8877cc800c87b7b5455d87a70d7961c361a24d0d1be334f77d76ac651aa99609ff54d4e173e8936517e8ddfe596c0d0ac59c9e3b9a8b79d58"

    @Test
    fun `SecretBox opens Better Auth's ciphertexts`() {
        assertThat(box.decrypt(totpCipher)).isEqualTo(totpSecret)
        assertThat(box.decrypt(backupCipher)).isEqualTo(JsonWriter.write(backupCodes))
        assertThat(totpCipher.length).isEqualTo(144)
        assertThat(backupCipher.length).isEqualTo(362)
    }

    @Test
    fun `SecretBox round-trips and refuses what it can't open`() {
        val sealed = box.encrypt("hello \u00fc")
        assertThat(sealed).matches("[0-9a-f]+")
        assertThat(box.decrypt(sealed)).isEqualTo("hello \u00fc")
        assertThat(sealed).isNotEqualTo(box.encrypt("hello \u00fc"))
        assertThat(box.encrypt("")).hasSize(80)
        assertThat(box.decrypt(box.encrypt(""))).isEmpty()
        assertThatThrownBy { SecretBox("another secret of the same kind, 32+ chars").decrypt(totpCipher) }.isInstanceOf(Unreadable::class.java)
        assertThatThrownBy { box.decrypt("\$ba\$1\$$totpCipher") }.isInstanceOf(Unreadable::class.java)
            .hasMessage("The value uses Better Auth's versioned-secret envelope.")
        assertThatThrownBy { box.decrypt(totpCipher.uppercase()) }.isInstanceOf(Unreadable::class.java)
        assertThatThrownBy { box.decrypt("00") }.isInstanceOf(Unreadable::class.java)
    }

    @Test
    fun `HOTP codes match Better Auth's, leading zeros included`() {
        val key = Totp.key(totpSecret)
        assertThat(Totp.code(key, 0)).isEqualTo("471139")
        assertThat(Totp.code(key, 14)).isEqualTo("029006")
        assertThat(Totp.code(key, 46)).isEqualTo("001403")
        assertThat(Totp.code(key, 59_000_000)).isEqualTo("125033")
    }

    @Test
    fun `codes stay ASCII under a locale whose digits aren't`() {
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("ar-SA-u-nu-arab"))
            assertThat(String.format("%d", 1)).isNotEqualTo("1")
            assertThat(Totp.code(Totp.key(totpSecret), 14)).isEqualTo("029006")
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test
    fun `verify accepts T-1, T and T+1 and returns the step`() {
        val key = Totp.key(totpSecret)
        val now = 46 * Totp.PERIOD_MS + 10_000
        assertThat(Totp.verify(key, "001403", now)).isEqualTo(46)
        assertThat(Totp.verify(key, Totp.code(key, 45), now)).isEqualTo(45)
        assertThat(Totp.verify(key, Totp.code(key, 47), now)).isEqualTo(47)
        assertThat(Totp.verify(key, Totp.code(key, 44), now)).isNull()
        assertThat(Totp.verify(key, " 01403", now)).isNull()
    }

    @Test
    fun `the otpauth URI is Better Auth's, with encodeURIComponent for the query's issuer too`() {
        assertThat(Totp.uri(totpSecret, "owner@example.com", "Example")).isEqualTo(
            "otpauth://totp/Example:owner%40example.com?secret=OE3VO3JNGJPXQWTLKAYGCTBZONCDGZSHGVUEUODLJQYXUWBUMNLA&issuer=Example&digits=6&period=30",
        )
        assertThat(Totp.uri("base32:JBSWY3DPEHPK3PXP", "owner@example.com", "Example"))
            .isEqualTo("otpauth://totp/Example:owner%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example&digits=6&period=30")
        assertThat(Totp.uri(totpSecret, "o'brien+x@example.com", "Example")).contains("Example:o'brien%2Bx%40example.com?")
        assertThat(Totp.uri(totpSecret, "owner@example.com", "My Site & Co")).startsWith("otpauth://totp/My%20Site%20%26%20Co:owner%40example.com?")
            .contains("&issuer=My%20Site%20%26%20Co&digits=6&")
    }

    @Test
    fun `a base32 secret reads as Better Auth decodes it, and a secret with no key bytes is unreadable`() {
        val encoded = Base32Text.encode(totpSecret.toByteArray())
        assertThat(Totp.key("base32:" + encoded.lowercase())).isEqualTo(totpSecret.toByteArray())
        for ((text, hex) in listOf("JBSWY3DPEHPK3PXP" to "48656c6c6f21deadbeef", "ABC" to "00", "AB=CD" to "00", "ABCDEF" to "004432")) {
            assertThat(Hex.encode(Totp.key("base32:$text"))).`as`(text).isEqualTo(hex)
        }
        assertThatThrownBy { Totp.key("base32:AB1C") }.isInstanceOf(Unreadable::class.java)
        assertThat(Base32Text.decode("A")).isEmpty()
        for (secret in listOf("base32:A", "base32:", "")) assertThatThrownBy { Totp.key(secret) }.`as`(secret).isInstanceOf(Unreadable::class.java)
    }

    @Test
    fun `password hashes verify both ways`() {
        val stored =
            "dfccbc38a3f48e5fa267a9123be76e32:1b4e4d3b48cd845829bc466a59e92c535e1505e04ae50ea6de055d339e1c99dc4e81d7bd534a1519fa5eef8fd58a495b8a92a9098d5ffb583e6b0df023225045"
        val hash = PasswordHash()
        assertThat(hash.verify("correct horse battery staple", stored)).isTrue()
        assertThat(hash.verify("correct horse battery stapl", stored)).isFalse()
        assertThat(hash.verify("x", "nocolon")).isFalse()
        val made = hash.hash("p\u00e4ssw\u00f6rd \ufb01")
        assertThat(made).matches("[0-9a-f]{32}:[0-9a-f]{128}")
        assertThat(hash.verify("p\u00e4ssw\u00f6rd fi", made)).isTrue()
        assertThat(hash.verify("Ss", hash.hash("\ua7f1s"))).isTrue()
    }

    @Test
    fun `the dummy check runs one full scrypt check, as a real hash does`() {
        val checked = ArrayList<String>()
        val hash = object : PasswordHash() {
            override fun verify(password: String, stored: String): Boolean = super.verify(password, stored).also { checked.add(stored) }
        }
        hash.verifyDummy("correct horse battery staple")
        // A real hash's shape, so verify gets past its early refusals to scrypt.
        assertThat(checked).singleElement().asString().matches("[0-9a-f]{32}:[0-9a-f]{128}")
    }

    @Test
    fun `an unpaired surrogate is hashed and keyed as Node's U+FFFD bytes`() {
        assertThat(NodeText.utf8("a\ud800b")).isEqualTo(byteArrayOf(0x61, 0xEF.toByte(), 0xBF.toByte(), 0xBD.toByte(), 0x62))
        assertThat(CookieSigner("s\ud800").sign("v")).isEqualTo(CookieSigner("s\ufffd").sign("v"))
        assertThat(SecretBox("s\ufffd").decrypt(SecretBox("s\ud800").encrypt("v"))).isEqualTo("v")
        assertThat(Totp.key("s\ud800")).isEqualTo(Totp.key("s\ufffd"))
    }

    @Test
    fun `UTF-8 is read as TextDecoder reads it`() {
        val bom = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte())
        assertThat(NodeText.fromUtf8(byteArrayOf(0x61, 0xFF.toByte()))).isEqualTo("a\ufffd")
        assertThat(NodeText.fromUtf8(bom + 0x61)).isEqualTo("a")
        assertThat(NodeText.fromUtf8(bom + bom + 0x61)).isEqualTo("\ufeffa")
        assertThat(box.decrypt(box.encrypt("\ufeffabc"))).isEqualTo("abc")
    }

    @Test
    fun `the session cookie is signed as better-call signs it`() {
        val signer = CookieSigner(secret)
        val wire = signer.sign("AbCdEfGhIjKlMnOpQrStUvWxYz012345")
        assertThat(wire).isEqualTo("AbCdEfGhIjKlMnOpQrStUvWxYz012345.QsqL1U2M5%2FD89q6qQ%2BGJvzukLAaB5aYS8UwAbdgpSOw%3D")
        assertThat(signer.verify("AbCdEfGhIjKlMnOpQrStUvWxYz012345.QsqL1U2M5/D89q6qQ+GJvzukLAaB5aYS8UwAbdgpSOw=")).isEqualTo("AbCdEfGhIjKlMnOpQrStUvWxYz012345")
        // atob drops the last character's two unused bits, so better-call takes these as the same signature.
        for (end in listOf("SOx=", "SOz=")) {
            assertThat(signer.verify("AbCdEfGhIjKlMnOpQrStUvWxYz012345.QsqL1U2M5/D89q6qQ+GJvzukLAaB5aYS8UwAbdgp$end")).`as`(end).isEqualTo("AbCdEfGhIjKlMnOpQrStUvWxYz012345")
        }
        assertThat(signer.verify("AbCdEfGhIjKlMnOpQrStUvWxYz012345.QsqL1U2M5/D89q6qQ+GJvzukLAaB5aYS8UwAbdgpSO0=")).isNull()
        assertThat(signer.sign("a.b")).isEqualTo("a.b.HA3Wye1M1T2PuLvN3VpeAl2mVCKP6feQEZ2yH%2FpCLjw%3D")
        assertThat(signer.verify("a.b.HA3Wye1M1T2PuLvN3VpeAl2mVCKP6feQEZ2yH/pCLjw=")).isEqualTo("a.b")
        assertThat(signer.verify("x.${"A".repeat(43)}=")).isNull()
        // better-call refuses the unpadded form before checking it, though atob would read the same MAC from it.
        assertThat(signer.verify("AbCdEfGhIjKlMnOpQrStUvWxYz012345.QsqL1U2M5/D89q6qQ+GJvzukLAaB5aYS8UwAbdgpSOw")).isNull()
        assertThat(signer.verify(".${signer.signature("")}")).isNull()
        assertThat(CookieSigner("another secret of the same kind!").verify("AbCdEfGhIjKlMnOpQrStUvWxYz012345.QsqL1U2M5/D89q6qQ+GJvzukLAaB5aYS8UwAbdgpSOw=")).isNull()
    }

    /** A compare that records what it was given and answers as the real one. */
    private class Counting(private val answer: ((String, String) -> Boolean)? = null) : (String, String) -> Boolean {
        val calls = ArrayList<Pair<String, String>>()

        override fun invoke(a: String, b: String): Boolean {
            calls.add(a to b)
            return answer?.invoke(a, b) ?: ConstantTime.equals(a, b)
        }
    }

    @Test
    fun `a password check makes one constant-time compare of the whole key, right or wrong`() {
        val stored =
            "dfccbc38a3f48e5fa267a9123be76e32:1b4e4d3b48cd845829bc466a59e92c535e1505e04ae50ea6de055d339e1c99dc4e81d7bd534a1519fa5eef8fd58a495b8a92a9098d5ffb583e6b0df023225045"
        for ((password, right) in listOf("correct horse battery staple" to true, "correct horse battery stapl" to false)) {
            val compare = Counting()
            assertThat(PasswordHash(compare = compare).verify(password, stored)).isEqualTo(right)
            assertThat(compare.calls).`as`(password).hasSize(1)
            val (made, kept) = compare.calls.single()
            assertThat(made).hasSize(128)
            assertThat(kept).isEqualTo(stored.substringAfter(':'))
        }
    }

    @Test
    fun `a cookie signature is checked by one constant-time compare of the MAC, right or forged`() {
        val good = "AbCdEfGhIjKlMnOpQrStUvWxYz012345.QsqL1U2M5/D89q6qQ+GJvzukLAaB5aYS8UwAbdgpSOw="
        for ((cookie, value) in listOf(good to "AbCdEfGhIjKlMnOpQrStUvWxYz012345", good.replace("SOw=", "SO0=") to null)) {
            val calls = ArrayList<Pair<ByteArray, ByteArray>>()
            val signer = CookieSigner(secret) { a, b -> calls.add(a to b); ConstantTime.equals(a, b) }
            assertThat(signer.verify(cookie)).isEqualTo(value)
            assertThat(calls).`as`(cookie).hasSize(1)
            val (made, sent) = calls.single()
            assertThat(made).hasSize(32)
            assertThat(sent).isEqualTo(Base64.getDecoder().decode(cookie.substringAfterLast('.')))
        }
    }

    @Test
    fun `a TOTP check compares all three steps in constant time and keeps the latest match`() {
        val key = Totp.key(totpSecret)
        val now = 46 * Totp.PERIOD_MS + 10_000
        for (code in listOf("001403", "999999")) {
            val compare = Counting()
            Totp.verify(key, code, now, compare)
            assertThat(compare.calls.map { it.first }).`as`(code).containsExactly(Totp.code(key, 45), Totp.code(key, 46), Totp.code(key, 47))
            assertThat(compare.calls.map { it.second }.toSet()).containsExactly(code)
        }
        // Two steps of the window can share a code; the later one is recorded, so it can't pass again a step later.
        assertThat(Totp.verify(key, "000000", now, Counting { _, _ -> true })).isEqualTo(47)
        assertThat(Totp.verify(key, "000000", now, Counting { made, _ -> made != Totp.code(key, 47) })).isEqualTo(46)
    }

    /** Byte i of call c is (37i + 11c + 250) mod 256, so the first byte is past the 62-letter alphabets' cut-off at 248. */
    private class FixedBytes : SecureRandom() {
        private var call = 0

        override fun nextBytes(bytes: ByteArray) {
            for (i in bytes.indices) bytes[i] = (i * 37 + call * 11 + 250).toByte()
            call++
        }
    }

    /** Gives these bytes once. */
    private class Bytes(private vararg val values: Int) : SecureRandom() {
        private var given = false

        override fun nextBytes(bytes: ByteArray) {
            check(!given && bytes.size == values.size)
            given = true
            for (i in bytes.indices) bytes[i] = values[i].toByte()
        }
    }

    @Test
    fun `random text is what Better Auth makes from the same bytes`() {
        // generateId(), generateRandomString(64) and the backup codes, from Better Auth 1.7.30 with getRandomValues filling FixedBytes' bytes.
        assertThat(RandomText(FixedBytes()).id()).isEqualTo("FgRs3EIjUv6HaLmXy9KdOp0BcNgRs3Ef")
        assertThat(RandomText(FixedBytes()).text(64)).isEqualTo("W5eFoPyZ8hIrS1aBkLuV4dEnOxY7gHqR0_AjKtU3cDmNwX6fGpQz-9iJsT2bClMv")
        assertThat(BackupCodes.generate(RandomText(FixedBytes()))).containsExactly(
            "5gHsT-48jKv", "fGrS3-eFiJu", "qR2dE-pQtU5", "1cDoP-04fGr", "CnOza-BeFqR", "NyZAl-MpQ1c", "Y9kLw-X0bCn", "jKvW7-aBmNy", "uV6hI-lMxY9", "5gHsT-wX8jK",
        )
        // 248 is the cut-off itself: Better Auth's generateId(1) skips it and reads 247 as "9".
        assertThat(RandomText(Bytes(248, 247)).id(1)).isEqualTo("9")
        assertThatThrownBy { RandomText().string(1, "x".repeat(257)) }.isInstanceOf(IllegalArgumentException::class.java)
    }

    @Test
    fun `a seeded random makes the same salts, nonces and ids every run, and another seed makes others`() {
        fun seeded(seed: Long) = SecureRandom.getInstance("SHA1PRNG").apply { setSeed(seed) }
        fun made(seed: Long): List<Any> {
            val random = RandomText(seeded(seed))
            return listOf(PasswordHash(seeded(seed)).hash("correct horse battery staple"), SecretBox(secret, seeded(seed)).encrypt("hello"), random.id(), BackupCodes.generate(random))
        }
        val first = made(7)
        assertThat(made(7)).isEqualTo(first)
        val other = made(8)
        for (i in first.indices) assertThat(other[i]).`as`("item %d", i).isNotEqualTo(first[i])
        assertThat(PasswordHash().verify("correct horse battery staple", first[0] as String)).isTrue()
        assertThat(SecretBox(secret).decrypt(first[1] as String)).isEqualTo("hello")
    }

    @Test
    fun `NFKC matches Node 26's on each code point alone`() {
        val expected = javaClass.getResourceAsStream("/nfkc-node.txt")!!.use { it.readBytes().toString(Charsets.UTF_8) }
            .lines().first { it.startsWith("sha256 ") }.removePrefix("sha256 ")
        val digest = MessageDigest.getInstance("SHA-256")
        val head = java.nio.ByteBuffer.allocate(8)
        for (codePoint in 0..0x10FFFF) {
            if (codePoint in 0xD800..0xDFFF) continue
            val bytes = NodeText.nfkc(String(Character.toChars(codePoint))).toByteArray(Charsets.UTF_8)
            head.clear()
            head.putInt(codePoint).putInt(bytes.size)
            digest.update(head.array())
            digest.update(bytes)
        }
        assertThat(Hex.encode(digest.digest())).isEqualTo(expected)
    }
}
