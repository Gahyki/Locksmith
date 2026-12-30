package com.gahyki.locksmith.config

import com.gahyki.locksmith.json.JsonWriter
import java.security.MessageDigest
import java.util.Base64

/** CONTRACT.md (Config, Fingerprint): base64url-nopad(SHA-256(UTF-8 of JCS(effective))). */
object Fingerprint {
    fun of(settings: LocksmithSettings): String = ofEffective(effective(settings))

    /** The fingerprint of an effective-settings value: maps, lists, strings, booleans, integers and null. */
    internal fun ofEffective(effective: Any?): String = sha256(jcs(effective))

    /**
     * The object the fingerprint is taken over, with exactly the keys of CONTRACT.md's table. A config starts only with the
     * oidc block and the Oidc() option both given or neither (V24), so `option` is true whenever `oidc` isn't null.
     */
    fun effective(settings: LocksmithSettings): Map<String, Any?> {
        val relax = settings.relax
        return mapOf(
            "alerts" to mapOf("to" to settings.alertsTo),
            "basePath" to settings.basePath,
            "baseURL" to settings.baseURL,
            "cookiePrefix" to settings.cookiePrefix,
            "copy" to settings.copy.mapValues { (_, text) -> sha256(text) },
            "google" to settings.google?.let { mapOf("clientId" to it.clientId, "hostedDomain" to it.hostedDomain, "link" to it.link) },
            "invites" to mapOf("days" to settings.invites.days, "wrongCodes" to settings.invites.wrongCodes),
            "limits" to Budget.entries.associate { budget ->
                val limit = settings.limits.getValue(budget)
                budget.value to mapOf("perMinute" to limit.perMinute, "perHour" to limit.perHour, "perClientPerHour" to limit.perClientPerHour)
            },
            "mail" to mapOf("notifyAccount" to settings.mail.notifyAccount),
            "network" to mapOf(
                "allowedHosts" to settings.network.allowedHosts.sorted(),
                "trustProxyHops" to (settings.network.trustProxyHops ?: "auto"),
            ),
            "oidc" to settings.oidc?.let { mapOf("basePath" to it.basePath, "option" to true) },
            "owner" to settings.owner?.let { mapOf("email" to it.email, "role" to it.role) },
            "pages" to mapOf("signIn" to settings.pages.signIn, "afterSignIn" to settings.pages.afterSignIn),
            "password" to mapOf("minLength" to settings.password.minLength, "maxLength" to settings.password.maxLength),
            "relax" to buildMap {
                relax.extraTrustedOrigins?.let { put("extraTrustedOrigins", it.sorted()) }
                relax.sessionMaxAgeSeconds?.let { put("sessionMaxAgeSeconds", it) }
                relax.disableBudgets?.let { budgets -> put("disableBudgets", budgets.map { it.value }.sorted()) }
                relax.passwordMinLength?.let { put("passwordMinLength", it) }
                relax.cookieDomain?.let { put("cookieDomain", it) }
                relax.googleSignUpAnyVerifiedEmail?.let { put("googleSignUpAnyVerifiedEmail", it) }
            },
            "roles" to settings.roles.map { mapOf("name" to it.name, "label" to it.label, "alerts" to it.alerts) },
            "selfInviteMinutes" to settings.selfInviteMinutes,
            "signIn" to settings.signIn.map { it.value }.sorted(),
            "signUp" to settings.signUp.map { it.value }.sorted(),
            "signUpRole" to settings.signUpRole,
            "siteName" to settings.siteName,
            "twoFactor" to settings.twoFactor?.let {
                mapOf("totp" to mapOf("issuer" to it.issuer, "requiredFor" to it.requiredFor?.sorted(), "setup" to it.setup.value))
            },
        )
    }

    /** RFC 8785 text: object keys sorted by UTF-16 code units, strings as JSON.stringify writes them, integers in digits. */
    internal fun jcs(value: Any?): String = StringBuilder().also { append(it, value) }.toString()

    private fun append(out: StringBuilder, value: Any?) {
        when (value) {
            null -> out.append("null")
            is String -> JsonWriter.string(out, value)
            is Boolean -> out.append(value)
            is Int, is Long -> out.append(value.toString())
            is Map<*, *> -> {
                out.append('{')
                value.keys.map { it as String }.sorted().forEachIndexed { i, key ->
                    if (i > 0) out.append(',')
                    JsonWriter.string(out, key)
                    out.append(':')
                    append(out, value[key])
                }
                out.append('}')
            }
            is Iterable<*> -> {
                out.append('[')
                value.forEachIndexed { i, item ->
                    if (i > 0) out.append(',')
                    append(out, item)
                }
                out.append(']')
            }
            else -> throw IllegalArgumentException("Effective settings hold no ${value::class.simpleName}.")
        }
    }

    private fun sha256(text: String): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)))
}
