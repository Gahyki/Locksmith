package com.gahyki.locksmith.config

/**
 * The env names Locksmith reads, from a process environment: the `LOCKSMITH_*` names of `config/options.json`, Better
 * Auth's two (V11) and `VERCEL` (trustProxyHops `auto`). An empty value counts as unset. Printing it shows the names only.
 */
class LocksmithEnv private constructor(private val values: Map<String, String>) {
    operator fun get(name: String): String? = values[name]

    val names: Set<String> get() = values.keys

    override fun toString(): String = "LocksmithEnv(${values.keys.sorted().joinToString(", ")})"

    companion object {
        val EMPTY: LocksmithEnv = LocksmithEnv(emptyMap())

        internal val BETTER_AUTH_NAMES = listOf("BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS")
        internal const val VERCEL = "VERCEL"

        /** Every name read, in options.json's order. */
        val NAMES: List<String> = ConfigKeys.ENV_NAMES + BETTER_AUTH_NAMES + VERCEL

        fun read(env: Map<String, String>): LocksmithEnv {
            val values = linkedMapOf<String, String>()
            for (name in NAMES) {
                val value = env[name]
                if (!value.isNullOrEmpty()) values[name] = value
            }
            return LocksmithEnv(values)
        }
    }
}
