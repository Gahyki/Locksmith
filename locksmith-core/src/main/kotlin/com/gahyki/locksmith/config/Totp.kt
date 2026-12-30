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
