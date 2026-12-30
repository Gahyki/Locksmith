package com.gahyki.locksmith

import com.gahyki.locksmith.config.ConfigReading
import com.gahyki.locksmith.config.ConfigText
import com.gahyki.locksmith.config.LocksmithConfig
import com.gahyki.locksmith.config.LocksmithEnv
import com.gahyki.locksmith.config.SettingsFile
import com.gahyki.locksmith.crypto.CookieSigner
import com.gahyki.locksmith.crypto.Hex
import com.gahyki.locksmith.crypto.NodeText
import com.gahyki.locksmith.crypto.OnceRandom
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
import com.gahyki.locksmith.json.JsonWriter
import com.gahyki.locksmith.json.StrictJson
import com.gahyki.locksmith.text.JsUri
import com.gahyki.locksmith.validation.Email
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Assertions.fail
import org.junit.jupiter.api.Assumptions.abort
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.TestFactory
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest

/** The contract's `vectors/`, which the build copies into the test resources, against the code each file pins. */
class ContractVectorsTest {
    /** The files checked here, each with its check, which gets the file's text. */
    private val checks: Map<String, (String) -> Unit> = mapOf(
        "nfkc-node.txt" to ::nfkc,
        "email.json" to ::email,
        "otpauth.json" to ::otpauth,
        "cookie-signature.json" to ::cookieSignature,
        "password.json" to ::password,
        "encryption.json" to ::encryption,
        "surrogate-refusal.json" to ::surrogateRefusal,
    )

    /** Files whose code a later PR ports, which checks the file and takes it off this list. A file may be listed before the sync brings it. */
    private val later = mapOf(
        "ip-normalize.json" to "K5 (ClientIp, in locksmith-server)",
        "pending-rows.json" to "K7 (the pending step, in locksmith-server)",
        "invite-rows.json" to "K10 (invites, in locksmith-server)",
        "google-claims.json" to "K13 (Google sign-in, in locksmith-server)",
        "callback-query.json" to "K13 (R13's query reader, in locksmith-server)",
    )

    @TestFactory
    fun `vector files`(): List<DynamicTest> {
        val files = Files.list(Path.of(javaClass.getResource("/vectors")!!.toURI())).use { paths -> paths.map { it.fileName.toString() }.toList() }
        assertThat(checks.keys).doesNotContainAnyElementsOf(later.keys)
        return (files + checks.keys + later.keys).distinct().sorted().map { file ->
            val check = checks[file]
            val owner = later[file]
            when {
                check != null -> dynamicTest(file) { check(text(file)) }
                owner != null -> dynamicTest("$file, checked in $owner") {
                    abort<Unit>(if (file in files) "$file is checked in $owner" else "$file isn't in contract/vectors/ yet; it is checked in $owner")
                }
                else -> dynamicTest(file) { fail<Unit>("$file is new in contract/vectors/: check it here, or list it in `later` with the PR that ports its code") }
            }
        }
    }

    private fun nfkc(text: String) {
        val expected = text.lines().single { it.startsWith("sha256 ") }.removePrefix("sha256 ")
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
        assertThat(Hex.encode(digest.digest())).`as`("NFKC of each code point alone, as Node 26 gives it").isEqualTo(expected)
    }

    private fun email(text: String) {
        for (case in StrictJson.parse(text)["cases"].list) {
            val email = case["email"].string
            assertThat(Email.isAccountEmail(email)).`as`("account: %s", case["why"].string).isEqualTo(case["account"].bool)
            assertThat(Email.isNewEmail(email)).`as`("new: %s", case["why"].string).isEqualTo(case["newEmail"].bool)
        }
    }

    private fun otpauth(text: String) {
        val vectors = StrictJson.parse(text)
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

    private fun cookieSignature(text: String) {
        val vectors = StrictJson.parse(text)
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

    /** Hashing with each case's salt, as hex text, gives the stored value. */
    private fun password(text: String) {
        val vectors = StrictJson.parse(text)
        val params = vectors["params"]
        assertThat(listOf(params["N"], params["r"], params["p"], params["dkLen"]).map { it.long })
            .containsExactly(PasswordHash.N.toLong(), PasswordHash.R.toLong(), PasswordHash.P.toLong(), PasswordHash.LENGTH.toLong())
        for (case in vectors["cases"].list) {
            val password = case["password"].string
            val stored = case["stored"].string
            assertThat(NodeText.nfkc(password)).isEqualTo(case["nfkc"].string)
            assertThat(PasswordHash(OnceRandom(Hex.decode(case["salt"].string)!!)).hash(password)).isEqualTo(stored)
            assertThat(PasswordHash().verify(password, stored)).`as`(password).isTrue()
        }
    }

    /** Encrypting with each pinned nonce gives the stored value, and the refused values throw. */
    private fun encryption(text: String) {
        val vectors = StrictJson.parse(text)
        val secret = vectors["secret"].string
        val box = SecretBox(secret)
        for (case in vectors["cases"].list) {
            val plain = case["plaintext"].string
            val stored = case["stored"].string
            assertThat(stored).hasSize(2 * (SecretBox.NONCE + SecretBox.TAG + NodeText.utf8(plain).size))
            assertThat(box.decrypt(stored)).isEqualTo(plain)
            assertThat(SecretBox(secret, OnceRandom(Hex.decode(case["nonce"].string)!!)).encrypt(plain)).isEqualTo(stored)
        }
        for (case in vectors["refused"].list) {
            assertThatThrownBy { box.decrypt(case["stored"].string) }.`as`(case["reason"].string).isInstanceOf(Unreadable::class.java)
        }
    }

    /** The rule alone, and through the reader as a Google client id from the settings file and from the env. */
    private fun surrogateRefusal(text: String) {
        fun reading(file: Map<String, Any?>, env: Map<String, String>): ConfigReading {
            val base = mapOf(
                "LOCKSMITH_BASE_URL" to "https://acme.example",
                "LOCKSMITH_SECRET" to "vector-test-secret-0123456789-abcdefghij",
                "LOCKSMITH_DATABASE_URL" to "postgres://locksmith@127.0.0.1:5432/locksmith",
                "LOCKSMITH_GOOGLE_CLIENT_SECRET" to "vector-test-google-client-secret",
            )
            val settings = mapOf("siteName" to "Acme", "signIn" to listOf("password", "google")) + file
            return LocksmithConfig.compose(SettingsFile.parse(JsonWriter.bytes(settings)), LocksmithEnv.read(base + env)).read()
        }
        for (case in StrictJson.parse(text)["cases"].list) {
            val value = String(CharArray(case["utf16"].list.size) { case["utf16"].list[it].long.toInt().toChar() })
            val refused = case["refused"].bool
            val name = case["name"].string
            assertThat(ConfigText.wellFormed(value)).`as`(name).isEqualTo(!refused)
            // Google sign-in needs a non-empty client id, so the empty string is checked by the rule alone.
            if (value.isEmpty()) continue
            val fromFile = reading(mapOf("google" to mapOf("clientId" to value)), emptyMap())
            val fromEnv = reading(emptyMap(), mapOf("LOCKSMITH_GOOGLE_CLIENT_ID" to value))
            for ((reading, setting) in listOf(fromFile to "google.clientId", fromEnv to "LOCKSMITH_GOOGLE_CLIENT_ID")) {
                if (refused) {
                    assertThat((reading as ConfigReading.Off).problems.map { it.rule to it.setting }).`as`("%s in %s", name, setting).containsExactly("V4" to setting)
                } else {
                    assertThat(reading).`as`("%s in %s: %s", name, setting, reading).isInstanceOf(ConfigReading.On::class.java)
                }
            }
        }
    }

    private fun text(name: String): String =
        (javaClass.getResourceAsStream("/vectors/$name") ?: error("$name isn't in contract/vectors/")).use { it.readBytes().toString(Charsets.UTF_8) }

    private operator fun JsonValue.get(key: String): JsonValue = (this as JsonObject).fields[key] ?: error("no $key")

    private val JsonValue.list get() = (this as JsonArray).items

    private val JsonValue.string get() = (this as JsonString).value

    private val JsonValue.long get() = (this as JsonNumber).text.toLong()

    private val JsonValue.bool get() = (this as JsonBool).value
}
