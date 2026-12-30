package com.gahyki.locksmith.config

import java.util.Collections

/**
 * The TOTP module, one choice per site, passed in code: `LocksmithConfig.compose(file, env).twoFactor(Totp(requiredFor = setOf("owner")))`.
 * Without it there are no TOTP routes and stored factors are dormant. The config reader checks the options (V12, V16, V25).
 */
class Totp(
    requiredFor: Set<String>? = null,
    /** [TotpSetup.AUTO] offers setup at sign-in only after Google; [TotpSetup.AT_SIGN_IN] after a password too. */
    val setup: TotpSetup = TotpSetup.AUTO,
    /** The otpauth issuer, under the siteName rule; null means siteName. */
    val issuer: String? = null,
) {
    /** The roles that must have TOTP; null means every role. */
    val requiredFor: Set<String>? = requiredFor?.let { Collections.unmodifiableSet(LinkedHashSet(it)) }

    override fun toString(): String = "Totp(requiredFor=$requiredFor, setup=${setup.value}, issuer=$issuer)"
}

enum class TotpSetup(val value: String) {
    AUTO("auto"),
    AT_SIGN_IN("at-sign-in"),
}

/**
 * Kotlin's OIDC provider switch, passed in code: `.oidc(Oidc())`. OIDC is on only with this option and the settings file's
 * `oidc` block both given (V24).
 */
class Oidc {
    override fun toString(): String = "Oidc()"
}

enum class SignInMethod(val value: String) {
    PASSWORD("password"),
    GOOGLE("google"),
}

enum class SignUpMethod(val value: String) {
    INVITE("invite"),
    PASSWORD("password"),
    GOOGLE("google"),
}

/** The kinds of invite: an operator's, an open sign-up's own, and the owner's. */
enum class InviteKind(val value: String) {
    OPERATOR("operator"),
    SELF("self"),
    OWNER("owner"),
}

data class Limit(val perMinute: Int, val perHour: Int, val perClientPerHour: Int)

/** The budgets of `contract/routes.json`, with their default limits. */
enum class Budget(val value: String, val defaults: Limit) {
    SIGN_IN("signIn", Limit(20, 40, 10)),
    REGISTER("register", Limit(10, 30, 8)),
    CODE("code", Limit(10, 60, 15)),
    SETUP("setup", Limit(10, 30, 8)),
    SIGN_UP("signUp", Limit(10, 30, 8)),
    SOCIAL("social", Limit(20, 100, 25)),
}
