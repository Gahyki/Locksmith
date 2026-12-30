package com.gahyki.locksmith

import com.gahyki.locksmith.crypto.CookieSigner
import com.gahyki.locksmith.crypto.Hex
import com.gahyki.locksmith.crypto.NodeText
import com.gahyki.locksmith.crypto.PasswordHash
import com.gahyki.locksmith.crypto.SecretBox
import com.gahyki.locksmith.crypto.Totp
import com.gahyki.locksmith.crypto.Unreadable
import com.gahyki.locksmith.json.JsonArray
import com.gahyki.locksmith.json.JsonBool
import com.gahyki.locksmith.json.JsonNumber
import com.gahyki.locksmith.json.JsonObject
import com.gahyki.locksmith.json.JsonString
import com.gahyki.locksmith.json.JsonValue
import com.gahyki.locksmith.json.StrictJson
import com.gahyki.locksmith.text.JsUri
import com.gahyki.locksmith.validation.Email
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Assumptions.abort
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.security.SecureRandom

/** The contract's `vectors/`, which the build copies into the test resources, against the code each file pins. */
class ContractVectorsTest {
    private val checked = setOf("nfkc-node.txt", "email.json", "otpauth.json", "cookie-signature.json", "password.json", "encryption.json")

    /** Files whose code a later PR ports. That PR checks the file here and takes it off this list. */
    private val later = mapOf(
        "surrogate-refusal.json" to "K3 (the config reader)",
        "ip-normalize.json" to "K5 (ClientIp)",
        "pending-rows.json" to "K7 (the pending step)",
        "invite-rows.json" to "K10 (invites)",
        "google-claims.json" to "K13 (Google sign-in)",
        "callback-query.json" to "K13 (R13's query reader)",
    )

    @Test
    fun `every vector file is checked here or waits, by name, for the PR that ports its code`() {
        val files = Files.list(Path.of(javaClass.getResource("/vectors")!!.toURI())).use { paths -> paths.map { it.fileName.toString() }.toList() }
        assertThat(checked).doesNotContainAnyElementsOf(later.keys)
        assertThat(files).containsExactlyInAnyOrderElementsOf(checked + later.keys)
    }

    @TestFactory
    fun `vector files a later PR checks`(): List<DynamicTest> =
        later.map { (file, owner) -> dynamicTest(file) { abort<Unit>("$file is checked in $owner") } }

    @Test
    fun `NFKC matches Node 26's on each code point alone`() {
        val expected = text("nfkc-node.txt").lines().single { it.startsWith("sha256 ") }.removePrefix("sha256 ")
        val digest = MessageDigest.getInstance("SHA-256")
        val head = ByteBuffer.allocate(8)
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

    @Test
    fun `the account and new-email rules accept and refuse what the vectors say`() {
        for (case in vector("email.json")["cases"].list) {
            val email = case["email"].string
            assertThat(Email.isAccountEmail(email)).`as`("account: %s", case["why"].string).isEqualTo(case["account"].bool)
            assertThat(Email.isNewEmail(email)).`as`("new: %s", case["why"].string).isEqualTo(case["newEmail"].bool)
        }
    }

    @Test
    fun `otpauth URIs and TOTP codes are the vectors'`() {
        val vectors = vector("otpauth.json")
        for (case in vectors["uris"].list) {
            assertThat(Totp.uri(case["secret"].string, case["email"].string, case["issuer"].string)).isEqualTo(case["uri"].string)
        }
        for (case in vectors["codes"].list) {
            val key = Totp.key(case["stored"].string)
            val time = case["time"].long
            val step = case["step"].long
            assertThat(Totp.step(time)).`as`("step at %d", time).isEqualTo(step)
            assertThat(Totp.code(key, step)).`as`("code of %s at step %d", case["stored"].string, step).isEqualTo(case["code"].string)
            assertThat(Totp.verify(key, case["code"].string, time)).isEqualTo(step)
        }
    }

    @Test
    fun `signed cookies are made, read and refused as the vectors say`() {
        val vectors = vector("cookie-signature.json")
        val signer = CookieSigner(vectors["secret"].string)
        for (case in vectors["accepted"].list) {
            val value = case["value"].string
            assertThat(signer.signature(value)).isEqualTo(case["signature"].string)
            assertThat(signer.sign(value)).isEqualTo(case["cookie"].string)
            assertThat(signer.verify(JsUri.decodeComponent(case["cookie"].string))).isEqualTo(value)
        }
        for (case in vectors["otherSpellings"].list) {
            assertThat(signer.verify(JsUri.decodeComponent(case["cookie"].string))).`as`(case["cookie"].string).isEqualTo(case["value"].string)
        }
        for (case in vectors["refused"].list) {
            assertThat(signer.verify(JsUri.decodeComponent(case["cookie"].string))).`as`(case["reason"].string).isNull()
        }
    }

    @Test
    fun `password hashes use the salt as hex text, as the vectors do`() {
        val vectors = vector("password.json")
        val params = vectors["params"]
        assertThat(listOf(params["N"], params["r"], params["p"], params["dkLen"]).map { it.long })
            .containsExactly(PasswordHash.N.toLong(), PasswordHash.R.toLong(), PasswordHash.P.toLong(), PasswordHash.LENGTH.toLong())
        for (case in vectors["cases"].list) {
            val password = case["password"].string
            val stored = case["stored"].string
            assertThat(NodeText.nfkc(password)).isEqualTo(case["nfkc"].string)
            assertThat(PasswordHash(Fixed(Hex.decode(case["salt"].string)!!)).hash(password)).isEqualTo(stored)
            assertThat(PasswordHash().verify(password, stored)).`as`(password).isTrue()
        }
    }

    @Test
    fun `encryption has the vectors' key and layout, and refuses what they refuse`() {
        val vectors = vector("encryption.json")
        val secret = vectors["secret"].string
        val box = SecretBox(secret)
        for (case in vectors["cases"].list) {
            val plain = case["plaintext"].string
            val stored = case["stored"].string
            assertThat(stored).hasSize(2 * (SecretBox.NONCE + SecretBox.TAG + NodeText.utf8(plain).size))
            assertThat(box.decrypt(stored)).isEqualTo(plain)
            assertThat(SecretBox(secret, Fixed(Hex.decode(case["nonce"].string)!!)).encrypt(plain)).isEqualTo(stored)
        }
        for (case in vectors["refused"].list) {
            assertThatThrownBy { box.decrypt(case["stored"].string) }.`as`(case["reason"].string).isInstanceOf(Unreadable::class.java)
        }
    }

    /** Gives these bytes, once. */
    private class Fixed(private val bytes: ByteArray) : SecureRandom() {
        private var given = false

        override fun nextBytes(out: ByteArray) {
            check(!given && out.size == bytes.size)
            given = true
            bytes.copyInto(out)
        }
    }

    private fun text(name: String): String = javaClass.getResourceAsStream("/vectors/$name")!!.use { it.readBytes().toString(Charsets.UTF_8) }

    private fun vector(name: String): JsonValue = StrictJson.parse(text(name))

    private operator fun JsonValue.get(key: String): JsonValue = (this as JsonObject).fields[key] ?: error("no $key")

    private val JsonValue.list get() = (this as JsonArray).items

    private val JsonValue.string get() = (this as JsonString).value

    private val JsonValue.long get() = (this as JsonNumber).text.toLong()

    private val JsonValue.bool get() = (this as JsonBool).value
}
