package com.gahyki.locksmith.config

/**
 * Kotlin's OIDC provider switch, passed in code: `.oidc(Oidc())`. OIDC is on only with this option and the settings file's
 * `oidc` block both given (V24).
 */
class Oidc {
    override fun toString(): String = "Oidc()"
}
