package com.gahyki.locksmith.config

/**
 * One startup problem or warning: the V-rule of `contract/config/options.json`, the setting it is about (a key or an env
 * name) and why, in fixed words. It never holds a config value. `rule` is null only for the `locksmith.*` property refusal,
 * which the contract gives no V-rule.
 */
data class ConfigProblem(val rule: String?, val setting: String, val reason: String) {
    /** `<setting>: <reason>`, the text after `Locksmith is off: ` in the log line. */
    val text: String get() = "$setting: $reason"

    override fun toString(): String = if (rule == null) text else "$text ($rule)"
}

/** Thrown by [LocksmithConfig.read] under `onInvalid: throw`, with every problem. */
class LocksmithConfigError(val problems: List<ConfigProblem>) :
    RuntimeException((listOf("Locksmith config is invalid:") + problems.map { it.toString() }).joinToString("\n"))

enum class OnInvalid(val value: String) {
    /** Locksmith starts off: every request it owns answers 503 NOT_CONFIGURED. */
    OFF("off"),

    /** Reading the config throws [LocksmithConfigError]. The CLI, tests and conformance use this. */
    THROW("throw"),
}

/** Why a value fails its key's rule, in fixed words. */
internal class Refused(val reason: String) : RuntimeException(reason, null, false, false)
