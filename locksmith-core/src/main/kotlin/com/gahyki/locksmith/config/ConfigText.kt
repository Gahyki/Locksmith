package com.gahyki.locksmith.config

import com.gahyki.locksmith.validation.Email

/** The value rules of CONTRACT.md (Config) and the text rules of single keys. */
internal object ConfigText {
    private val INTEGER = Regex("0|[1-9][0-9]{0,8}")
    private val BASE_URL = Regex("([Hh][Tt][Tt][Pp]([Ss]?))://(\\[::1]|[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*)(?::([1-9][0-9]{0,4}))?/?")
    private val HOST = Regex("(\\[::1]|[a-z0-9-]+(?:\\.[a-z0-9-]+)*)(?::([1-9][0-9]{0,4}))?")
    private val BASE_PATH = Regex("(/[a-z0-9-]+)+")
    private val PAGE = Regex("/[A-Za-z0-9/_.~-]*")
    private val COOKIE_PREFIX = Regex("[a-z0-9][a-z0-9-]{0,31}")
    private val ROLE_NAME = Regex("[a-z][a-z0-9_-]{0,31}")
    private val LOOPBACK = setOf("localhost", "127.0.0.1", "[::1]")
    private val LAST_LABEL_NUMBER = Regex("(?:.*\\.)?(?:[0-9]+|0x[0-9a-f]*)")
    private const val IPV4_PART = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])"
    private val IPV4 = Regex("$IPV4_PART(?:\\.$IPV4_PART){3}")
    private const val BETTER_AUTH_EXAMPLE_SECRET = "better-auth-secret-12345678901234567890"

    /** False for text holding U+FFFD or a UTF-16 surrogate that isn't half of a pair (`vectors/surrogate-refusal.json`). */
    fun wellFormed(text: String): Boolean {
        var i = 0
        while (i < text.length) {
            val c = text[i]
            when {
                c == '\ufffd' -> return false
                c.isHighSurrogate() -> {
                    if (i + 1 >= text.length || !text[i + 1].isLowSurrogate()) return false
                    i++
                }
                c.isLowSurrogate() -> return false
            }
            i++
        }
        return true
    }

    /** The integer rule's text: digits with no leading zero, at most 9 of them. */
    fun integer(text: String): Int? = if (INTEGER.matches(text)) text.toInt() else null

    fun printableAscii(text: String): Boolean = text.all { it in ' '..'~' }

    /** A setting as a problem shows it: `\` and every character outside printable ASCII escaped, so a problem stays one line. */
    fun shown(name: String): String = buildString(name.length) {
        for (c in name) {
            when {
                c == '\\' -> append("\\\\")
                c in ' '..'~' -> append(c)
                else -> append("\\u").append(c.code.toString(16).padStart(4, '0'))
            }
        }
    }

    /** `A`-`Z` to `a`-`z`, nothing else. */
    fun asciiLower(text: String): String = buildString(text.length) { for (c in text) append(if (c in 'A'..'Z') c + 32 else c) }

    /** The siteName rule, also the TOTP issuer's: 1-64 printable ASCII characters, no `:`. */
    fun isSiteName(text: String): Boolean = text.length in 1..64 && printableAscii(text) && ':' !in text

    /** CONTRACT.md's slug(siteName). */
    fun slug(name: String): String {
        val dashed = asciiLower(name).replace(Regex("[^a-z0-9]+"), "-").trim('-')
        return dashed.take(32).trim('-')
    }

    /** baseURL's rule: the origin, or null when the text fails it. */
    fun originOf(text: String): String? {
        val match = BASE_URL.matchEntire(text) ?: return null
        val https = match.groupValues[2].isNotEmpty()
        val host = asciiLower(match.groupValues[3])
        val port = match.groupValues[4].ifEmpty { null }?.toInt()
        if (port != null && port > 65535) return null
        if (!https && host !in LOOPBACK && !host.endsWith(".localhost")) return null
        // The URL standard reads a host ending in a number as IPv4: browsers send 127.1 as 127.0.0.1 and refuse a.1.
        if (isIpv4Host(host) && !IPV4.matches(host)) return null
        val shown = if (port == null || port == (if (https) 443 else 80)) "" else ":$port"
        return "${if (https) "https" else "http"}://$host$shown"
    }

    /** A lowercase host the URL standard reads as IPv4: its last label is a number (digits, or 0x and hex digits). */
    fun isIpv4Host(host: String): Boolean = LAST_LABEL_NUMBER.matches(host)

    /** The host, with its port when it has one, of an origin [originOf] made. */
    fun hostOf(origin: String): String = origin.substringAfter("//")

    /** network.allowedHosts' rule: a lowercase host or host:port. */
    fun isHost(text: String): Boolean {
        val match = HOST.matchEntire(text) ?: return false
        return match.groupValues[2].isEmpty() || match.groupValues[2].toInt() <= 65535
    }

    fun isSecret(text: String): Boolean = text.length >= 32 && printableAscii(text) && text != BETTER_AUTH_EXAMPLE_SECRET

    fun isNewEmail(text: String): Boolean = Email.isNewEmail(text)

    /** google.hostedDomain's rule: what follows the `@` of an address the new-email rule accepts, with no upper-case letter. */
    fun isHostedDomain(text: String): Boolean = Email.isNewEmail("a@$text") && text.none { it in 'A'..'Z' }

    fun isBasePath(text: String): Boolean = text.length <= 64 && BASE_PATH.matches(text)

    fun isPage(text: String): Boolean = PAGE.matches(text) && "//" !in text

    fun isCookiePrefix(text: String): Boolean = COOKIE_PREFIX.matches(text)

    fun isRoleName(text: String): Boolean = ROLE_NAME.matches(text)

    fun isLoopbackHost(host: String): Boolean = host in LOOPBACK

    /** CONTRACT.md's within: `prefix` itself or a path that starts with `prefix` + `/`. */
    fun within(path: String, prefix: String): Boolean = path == prefix || path.startsWith("$prefix/")

    fun overlap(a: String, b: String): Boolean = within(a, b) || within(b, a)
}
