package com.gahyki.locksmith.crypto

import com.gahyki.locksmith.text.JsUri
import com.gahyki.locksmith.validation.ConstantTime
import org.bouncycastle.util.encoders.Base32
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.Locale
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Better Auth's TOTP: HMAC-SHA1 keyed with the secret's UTF-8 bytes (not a base32 decode), six
 * digits, 30 s steps, and a window of one step either side.
 */
object TotpCodes {
    const val PERIOD_MS = 30_000L
    const val DIGITS = 6
    private const val BASE32_PREFIX = "base32:"
    private val MODULUS = Math.powExact(10, DIGITS)

    /** The HMAC key for a stored (decrypted) secret. One that gives no bytes is unreadable, since HMAC needs a key. */
    fun key(secret: String): ByteArray {
        val key = if (secret.startsWith(BASE32_PREFIX)) Base32Text.decode(secret.substring(BASE32_PREFIX.length).uppercase(Locale.ROOT))
        else NodeText.utf8(secret)
        if (key.isEmpty()) throw Unreadable("The secret gives an empty key.")
        return key
    }

    fun step(nowMs: Long): Long = Math.floorDiv(nowMs, PERIOD_MS)

    /** RFC 4226's HOTP for one step: HMAC-SHA1 over the step as 8 big-endian bytes, cut to six ASCII digits. */
    fun code(key: ByteArray, step: Long): String {
        val mac = Mac.getInstance("HmacSHA1").apply { init(SecretKeySpec(key, "HmacSHA1")) }
        val hash = mac.doFinal(ByteBuffer.allocate(Long.SIZE_BYTES).putLong(step).array())
        val offset = hash.last().toInt() and 0x0f
        val value = ByteBuffer.wrap(hash, offset, Int.SIZE_BYTES).int and 0x7fffffff
        return (value % MODULUS).toString().padStart(DIGITS, '0')
    }

    /**
     * The step `code` belongs to among T-1, T and T+1, the latest if several, or null. All three
     * are computed and compared in constant time.
     */
    fun verify(key: ByteArray, code: String, nowMs: Long, compare: (String, String) -> Boolean = ConstantTime::equals): Long? {
        val now = step(nowMs)
        var matched: Long? = null
        for (step in now - 1..now + 1) {
            if (compare(code(key, step), code)) matched = step
        }
        return matched
    }

    /**
     * The otpauth URI for an account's email. As in Better Auth's, the secret is the key's bytes in base32 and the
     * label's issuer is encoded with encodeURIComponent. The query's issuer is too, where Better Auth's uses URLSearchParams.
     */
    fun uri(secret: String, email: String, issuer: String): String {
        val encodedIssuer = JsUri.encodeComponent(issuer)
        return "otpauth://totp/$encodedIssuer:${JsUri.encodeComponent(email)}" +
            "?secret=${Base32Text.encode(key(secret))}&issuer=$encodedIssuer&digits=$DIGITS&period=30"
    }
}

/** RFC 4648 base32 without padding. */
object Base32Text {
    private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

    fun encode(bytes: ByteArray): String = Base32.toBase32String(bytes).trimEnd('=')

    /** Better Auth's decode: upper-case letters up to the first `=`, with leftover bits dropped. */
    fun decode(text: String): ByteArray {
        val out = ByteArrayOutputStream()
        var buffer = 0
        var bits = 0
        for (c in text) {
            if (c == '=') break
            val value = ALPHABET.indexOf(c)
            if (value < 0) throw Unreadable("The value isn't base32.")
            buffer = (buffer shl 5) or value
            bits += 5
            if (bits >= 8) {
                bits -= 8
                out.write((buffer shr bits) and 0xff)
            }
        }
        return out.toByteArray()
    }
}

/** Backup codes as Better Auth makes and stores them: ten `xxxxx-xxxxx`, stored as encrypted JSON. */
object BackupCodes {
    const val COUNT = 10

    fun generate(random: RandomText): List<String> =
        List(COUNT) { random.string(10, RandomText.BACKUP).let { "${it.substring(0, 5)}-${it.substring(5)}" } }
}
