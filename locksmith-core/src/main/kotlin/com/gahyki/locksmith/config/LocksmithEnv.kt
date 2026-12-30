package com.gahyki.locksmith.config

/**
 * The env names Locksmith reads, from a process environment: the `LOCKSMITH_*` names of `config/options.json`, any other
 * `LOCKSMITH_OIDC_*` name (V24), Better Auth's two (V11) and `VERCEL` (trustProxyHops `auto`). An empty value counts as
 * unset. Printing it shows the names only, escaped as a problem shows them.
 */
class LocksmithEnv private constructor(private val values: Map<String, String>) {
    operator fun get(name: String): String? = values[name]

    /** The `LOCKSMITH_OIDC_*` names that are set, options.json's first. */
    internal val oidcNames: List<String> get() = values.keys.filter { it.startsWith(OIDC_PREFIX) }

    override fun toString(): String = "LocksmithEnv(${values.keys.sorted().joinToString(", ", transform = ConfigText::shown)})"

    companion object {
        val EMPTY: LocksmithEnv = LocksmithEnv(emptyMap())

        internal val BETTER_AUTH_NAMES = listOf("BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS")
        internal const val VERCEL = "VERCEL"
        private const val OIDC_PREFIX = "LOCKSMITH_OIDC_"

        /** Every name read but the other `LOCKSMITH_OIDC_*` ones, in options.json's order. */
        val NAMES: List<String> = ConfigKeys.ENV_NAMES + BETTER_AUTH_NAMES + VERCEL

        fun read(env: Map<String, String>): LocksmithEnv {
            val values = linkedMapOf<String, String>()
            for (name in NAMES + env.keys.filter { it.startsWith(OIDC_PREFIX) && it !in NAMES }.sorted()) {
                val value = env[name]
                if (!value.isNullOrEmpty()) values[name] = value
            }
            return LocksmithEnv(values)
        }
    }
}
