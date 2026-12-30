package com.gahyki.locksmith.config

import com.gahyki.locksmith.mail.Mailer
import javax.sql.DataSource

/**
 * A config composed from its three parts (CONTRACT.md, Config): the settings file, the env names, and code, which this
 * class's methods add: `LocksmithConfig.compose(file, env).twoFactor(Totp(requiredFor = setOf("owner")))`. Each method
 * returns a new config. [read] runs every rule. Printing a config shows no value of any part.
 */
class LocksmithConfig private constructor(
    private val file: SettingsFile,
    private val env: LocksmithEnv,
    internal val code: Code,
) {
    internal data class Code(
        val baseURL: String? = null,
        val secret: String? = null,
        val databaseUrl: String? = null,
        val databaseMigrationUrl: String? = null,
        val googleClientSecret: String? = null,
        val mailer: Mailer? = null,
        val consumerDatabase: DataSource? = null,
        val twoFactor: Totp? = null,
        val oidc: Oidc? = null,
        val oidcSigningKey: String? = null,
        val oidcClients: String? = null,
        val onInvalid: OnInvalid = OnInvalid.OFF,
        val springPropertyNames: List<String> = emptyList(),
    ) {
        override fun toString(): String = "Code([redacted])"
    }

    private fun with(change: Code.() -> Code) = LocksmithConfig(file, env, code.change())

    fun baseURL(url: String): LocksmithConfig = with { copy(baseURL = url) }

    fun secret(secret: String): LocksmithConfig = with { copy(secret = secret) }

    fun databaseUrl(url: String): LocksmithConfig = with { copy(databaseUrl = url) }

    fun databaseMigrationUrl(url: String): LocksmithConfig = with { copy(databaseMigrationUrl = url) }

    fun googleClientSecret(secret: String): LocksmithConfig = with { copy(googleClientSecret = secret) }

    /** The mail transport, in place of the SMTP env. */
    fun mailer(mailer: Mailer): LocksmithConfig = with { copy(mailer = mailer) }

    /** relax.consumerDatabase: the consumer's DataSource instead of database.url. */
    fun consumerDatabase(dataSource: DataSource): LocksmithConfig = with { copy(consumerDatabase = dataSource) }

    /** The TOTP module, or null for none. */
    fun twoFactor(module: Totp?): LocksmithConfig = with { copy(twoFactor = module) }

    /** The OIDC provider's switch, next to the settings file's oidc block. */
    fun oidc(option: Oidc?): LocksmithConfig = with { copy(oidc = option) }

    fun oidcSigningKey(pem: String): LocksmithConfig = with { copy(oidcSigningKey = pem) }

    fun oidcClients(json: String): LocksmithConfig = with { copy(oidcClients = json) }

    fun onInvalid(mode: OnInvalid): LocksmithConfig = with { copy(onInvalid = mode) }

    /**
     * The names of the consumer's Spring properties that the starter found: every `EnumerablePropertySource` name, the
     * `systemEnvironment` source left out. Kotlin reads no `locksmith.*` property, so any such name turns Locksmith off.
     */
    fun springPropertyNames(names: Collection<String>): LocksmithConfig = with { copy(springPropertyNames = names.toList()) }

    /** Runs every rule. Under `onInvalid: throw` a config with problems throws [LocksmithConfigError]. */
    fun read(): ConfigReading = read(::smtpAdapterPresent)

    /** `smtpAdapter` says whether the SMTP adapter is on the classpath; it is asked only when the SMTP env is set. */
    internal fun read(smtpAdapter: () -> Boolean): ConfigReading {
        val reading = ConfigReader(file, env, code, smtpAdapter).read()
        if (reading is ConfigReading.Off && code.onInvalid == OnInvalid.THROW) throw LocksmithConfigError(reading.problems)
        return reading
    }

    override fun toString(): String = "LocksmithConfig(file=$file, env=$env)"

    companion object {
        /** The SMTP adapter's class, from `locksmith-mail-smtp`. A constant, so native-image resolves the check below at build time, with no hint. */
        internal const val SMTP_ADAPTER = "com.gahyki.locksmith.mail.smtp.SmtpMailer"

        fun compose(file: SettingsFile = SettingsFile.EMPTY, env: LocksmithEnv = LocksmithEnv.EMPTY): LocksmithConfig = LocksmithConfig(file, env, Code())

        internal fun smtpAdapterPresent(): Boolean = try {
            Class.forName(SMTP_ADAPTER, false, LocksmithConfig::class.java.classLoader)
            true
        } catch (_: ClassNotFoundException) {
            false
        }
    }
}

sealed interface ConfigReading {
    val warnings: List<ConfigProblem>

    /** Locksmith starts with these settings. */
    class On internal constructor(
        val settings: LocksmithSettings,
        val policy: Policy,
        val fingerprint: String,
        override val warnings: List<ConfigProblem>,
    ) : ConfigReading {
        /** The given relaxations' keys, sorted, for the `Locksmith relaxation: <key>` lines. */
        val relaxations: List<String> get() = settings.relax.keys.sorted()

        override fun toString(): String = "ConfigReading.On(fingerprint=$fingerprint, warnings=$warnings)"
    }

    /** Locksmith is off: every request it owns answers 503 NOT_CONFIGURED, with one log line per problem. */
    class Off internal constructor(val problems: List<ConfigProblem>, override val warnings: List<ConfigProblem>) : ConfigReading {
        override fun toString(): String = "ConfigReading.Off(problems=$problems)"
    }
}
