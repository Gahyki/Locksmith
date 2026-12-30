package com.gahyki.locksmith.config

import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URISyntaxException

/** A database URL read by its rule (V10). The whole key is secret-class, so printing it shows only `loopback` and `sslmode`. */
data class DatabaseUrl(
    val host: String,
    val port: Int,
    val database: String,
    val user: String?,
    val password: Redacted<String>?,
    /** localhost, 127.0.0.1 or [::1], where TLS isn't required. */
    val loopback: Boolean,
    /** verify-full for a remote host, which `require` is read as; on loopback as given, or null. */
    val sslmode: String?,
    val channelBinding: String?,
) {
    override fun toString(): String = "DatabaseUrl(loopback=$loopback, sslmode=$sslmode)"

    companion object {
        private val HOST_NAME = Regex("[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*")
        private val IPV6_LITERAL = Regex("\\[[0-9A-Fa-f:.]+]")
        private val PARAMETERS = setOf("sslmode", "channel_binding")

        /** postgres: or postgresql: with the host in the URL; a remote host needs sslmode verify-full or require; only the sslmode and channel_binding parameters, each once. */
        internal fun parse(text: String): DatabaseUrl {
            val bad = "must be a postgres:// URL with the host in it"
            val uri = try {
                URI(text)
            } catch (_: URISyntaxException) {
                throw Refused(bad)
            }
            val scheme = uri.scheme?.let(ConfigText::asciiLower)
            if (scheme != "postgres" && scheme != "postgresql") throw Refused(bad)
            val host = uri.host?.let(ConfigText::asciiLower) ?: throw Refused(bad)
            if (!(HOST_NAME.matches(host) || IPV6_LITERAL.matches(host)) || uri.port > 65535 || uri.rawFragment != null) throw Refused(bad)
            val query = query(uri.rawQuery) ?: throw Refused("may hold only the sslmode and channel_binding parameters, each once")
            if (query.keys.any { it !in PARAMETERS }) throw Refused("may hold only the sslmode and channel_binding parameters, each once")
            val loopback = ConfigText.isLoopbackHost(host)
            val sslmode = query["sslmode"]
            if (!loopback && sslmode != "verify-full" && sslmode != "require") throw Refused("needs sslmode=verify-full or require for a remote host")
            val (user, password) = userInfo(uri.rawUserInfo) ?: throw Refused(bad)
            val database = decode(uri.rawPath?.removePrefix("/") ?: "") ?: throw Refused(bad)
            return DatabaseUrl(
                host = host,
                port = if (uri.port == -1) 5432 else uri.port,
                database = database,
                user = user,
                password = password?.let(::Redacted),
                loopback = loopback,
                sslmode = if (loopback) sslmode else "verify-full",
                channelBinding = query["channel_binding"],
            )
        }

        private fun query(raw: String?): Map<String, String>? {
            if (raw.isNullOrEmpty()) return emptyMap()
            val out = linkedMapOf<String, String>()
            for (part in raw.split('&')) {
                if (part.isEmpty()) continue
                val eq = part.indexOf('=')
                val key = decode(if (eq < 0) part else part.substring(0, eq)) ?: return null
                val value = decode(if (eq < 0) "" else part.substring(eq + 1)) ?: return null
                if (key in out) return null
                out[key] = value
            }
            return out
        }

        private fun userInfo(raw: String?): Pair<String?, String?>? {
            if (raw == null) return null to null
            val colon = raw.indexOf(':')
            val user = decode(if (colon < 0) raw else raw.substring(0, colon)) ?: return null
            val password = if (colon < 0) null else decode(raw.substring(colon + 1)) ?: return null
            return user.ifEmpty { null } to password?.ifEmpty { null }
        }

        /** URI has checked each percent escape. Bytes that aren't UTF-8 read as U+FFFD, which the value rule refuses; `+` stays `+`. */
        private fun decode(text: String): String? {
            val bytes = ByteArrayOutputStream()
            var i = 0
            while (i < text.length) {
                if (text[i] == '%') {
                    bytes.write(text.substring(i + 1, i + 3).toInt(16))
                    i += 3
                } else {
                    val end = text.indexOf('%', i).let { if (it < 0) text.length else it }
                    bytes.writeBytes(text.substring(i, end).toByteArray(Charsets.UTF_8))
                    i = end
                }
            }
            return bytes.toString(Charsets.UTF_8).takeIf(ConfigText::wellFormed)
        }
    }
}
