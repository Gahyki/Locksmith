package com.gahyki.locksmith.config

import com.gahyki.locksmith.mail.Mailer
import javax.sql.DataSource

/**
 * The effective settings of a config that starts, every default filled in; only [LocksmithConfig.read] makes them. Secrets
 * and objects passed in code sit in [Redacted] holders, so printing the settings shows none of them.
 */
@ConsistentCopyVisibility
data class LocksmithSettings internal constructor(
    val siteName: String,
    /** baseURL's origin: scheme and host lowercased, no default port, no trailing `/`. */
    val baseURL: String,
    val secret: Redacted<String>,
    val database: Database,
    /** In answer order: password, google. */
    val signIn: List<SignInMethod>,
    /** In answer order: invite, password, google. */
    val signUp: List<SignUpMethod>,
    val signUpRole: String?,
    val selfInviteMinutes: Int,
    val owner: Owner?,
    /** Lowest rank first. */
    val roles: List<Role>,
    /** Null without Google sign-in. */
    val google: Google?,
    val mail: Mail,
    val alertsTo: String?,
    /** The given copy keys, by key. */
    val copy: Map<String, String>,
    val network: Network,
    val basePath: String,
    val pages: Pages,
    val cookiePrefix: String,
    /** `minLength` is relax.passwordMinLength when that is given. */
    val password: Password,
    val invites: Invites,
    val limits: Map<Budget, Limit>,
    val relax: Relax,
    val twoFactor: TwoFactor?,
    /** Null unless the settings file's oidc block and the Oidc() option are both given. */
    val oidc: OidcSettings?,
) {
    data class Database(
        /** Null under relax.consumerDatabase without a database.url. */
        val url: DatabaseUrl?,
        /** The CLI's; database.url when not given. */
        val migrationUrl: DatabaseUrl?,
        val poolMax: Int,
    )

    data class Owner(
        /** ASCII-lowercased. */
        val email: String,
        val role: String,
    )

    data class Role(val name: String, val label: String, val alerts: Boolean)

    data class Google(
        val clientId: String,
        val clientSecret: Redacted<String>,
        val hostedDomain: String?,
        val link: Boolean,
    )

    data class Mail(
        val notifyAccount: Boolean,
        /** Null without mail. */
        val transport: MailTransport?,
    )

    sealed interface MailTransport {
        /** The SMTP env. `secure` is LOCKSMITH_SMTP_SECURE, null when unset. */
        data class Smtp(
            val host: String,
            val port: Int,
            val user: String,
            val password: Redacted<String>,
            val from: String,
            val secure: Boolean?,
        ) : MailTransport

        data class Code(val mailer: Redacted<Mailer>) : MailTransport
    }

    data class Network(
        val allowedHosts: List<String>,
        /** As given: null for `auto`. */
        val trustProxyHops: Int?,
        /** trustProxyHops with `auto` worked out: 1 when VERCEL is set, else 0. */
        val hops: Int,
    )

    data class Pages(val signIn: String, val afterSignIn: String)

    data class Password(val minLength: Int, val maxLength: Int)

    data class Invites(val days: Int, val wrongCodes: Int)

    /** The given relaxations; null means not given. */
    data class Relax(
        /** As origins, in the order given. */
        val extraTrustedOrigins: List<String>? = null,
        val sessionMaxAgeSeconds: Int? = null,
        val disableBudgets: Set<Budget>? = null,
        val passwordMinLength: Int? = null,
        val cookieDomain: String? = null,
        val consumerDatabase: Redacted<DataSource>? = null,
        val googleSignUpAnyVerifiedEmail: Boolean? = null,
    ) {
        /** The keys of the given relaxations, for the `Locksmith relaxation: <key>` lines. */
        val keys: List<String>
            get() = listOfNotNull(
                "extraTrustedOrigins".takeIf { extraTrustedOrigins != null },
                "sessionMaxAgeSeconds".takeIf { sessionMaxAgeSeconds != null },
                "disableBudgets".takeIf { disableBudgets != null },
                "passwordMinLength".takeIf { passwordMinLength != null },
                "cookieDomain".takeIf { cookieDomain != null },
                "consumerDatabase".takeIf { consumerDatabase != null },
                "googleSignUpAnyVerifiedEmail".takeIf { googleSignUpAnyVerifiedEmail != null },
            )
    }

    /** The TOTP module as configured, with its issuer worked out. */
    data class TwoFactor(val requiredFor: Set<String>?, val setup: TotpSetup, val issuer: String)

    /** The OIDC provider's non-secret setting and its two secrets as given; the server parses the secrets (V27). */
    data class OidcSettings(
        val basePath: String,
        val signingKey: Redacted<String>?,
        val clients: Redacted<String>?,
    )
}
