package com.gahyki.locksmith.config

internal enum class Part(val where: String) {
    FILE("the settings file"),
    ENV("the env"),
    CODE("code"),
}

/** One key of `config/options.json`: its homes, env names and secret class. A test holds this table to the file. */
internal class Key(
    val name: String,
    val homes: Set<Part>,
    val env: List<String> = emptyList(),
    /** Secret-class (V22: never in the settings file). */
    val secret: Boolean = false,
    /** The env names that are secret-class when the key itself isn't. */
    val secretEnv: List<String> = emptyList(),
)

internal object ConfigKeys {
    private val FILE = setOf(Part.FILE)
    private val ENV_CODE = setOf(Part.ENV, Part.CODE)
    private val ENV_FILE = setOf(Part.ENV, Part.FILE)
    private val CODE = setOf(Part.CODE)

    val SMTP_ENV = listOf(
        "LOCKSMITH_SMTP_HOST", "LOCKSMITH_SMTP_PORT", "LOCKSMITH_SMTP_USER", "LOCKSMITH_SMTP_PASSWORD", "LOCKSMITH_SMTP_SECURE", "LOCKSMITH_MAIL_FROM",
    )

    val KEYS: List<Key> = listOf(
        Key("siteName", FILE),
        Key("baseURL", ENV_CODE, listOf("LOCKSMITH_BASE_URL")),
        Key("secret", ENV_CODE, listOf("LOCKSMITH_SECRET"), secret = true),
        Key("database.url", ENV_CODE, listOf("LOCKSMITH_DATABASE_URL"), secret = true),
        Key("database.migrationUrl", ENV_CODE, listOf("LOCKSMITH_DATABASE_URL_UNPOOLED"), secret = true),
        Key("database.poolMax", FILE),
        Key("signIn", FILE),
        Key("signUp", FILE),
        Key("signUpRole", FILE),
        Key("selfInviteMinutes", FILE),
        Key("owner.email", ENV_FILE, listOf("LOCKSMITH_OWNER_EMAIL")),
        Key("owner.role", FILE),
        Key("roles", FILE),
        Key("roles[].name", FILE),
        Key("roles[].label", FILE),
        Key("roles[].alerts", FILE),
        Key("google.clientId", ENV_FILE, listOf("LOCKSMITH_GOOGLE_CLIENT_ID")),
        Key("google.clientSecret", ENV_CODE, listOf("LOCKSMITH_GOOGLE_CLIENT_SECRET"), secret = true),
        Key("google.hostedDomain", FILE),
        Key("google.link", FILE),
        Key("mail.transport", ENV_CODE, SMTP_ENV, secretEnv = listOf("LOCKSMITH_SMTP_PASSWORD")),
        Key("mail.notifyAccount", FILE),
        Key("alerts.to", ENV_FILE, listOf("LOCKSMITH_ALERT_TO")),
        Key("copy", FILE),
        Key("network.trustProxyHops", ENV_FILE, listOf("LOCKSMITH_TRUST_PROXY_HOPS")),
        Key("network.allowedHosts", ENV_FILE, listOf("LOCKSMITH_ALLOWED_HOSTS")),
        Key("basePath", FILE),
        Key("pages.signIn", FILE),
        Key("pages.afterSignIn", FILE),
        Key("cookiePrefix", FILE),
        Key("password.minLength", FILE),
        Key("password.maxLength", FILE),
        Key("invites.days", FILE),
        Key("invites.wrongCodes", FILE),
        Key("limits.<budget>.perMinute", FILE),
        Key("limits.<budget>.perHour", FILE),
        Key("limits.<budget>.perClientPerHour", FILE),
        Key("oidc", FILE),
        Key("oidc.basePath", FILE),
        Key("oidc.signingKey", ENV_CODE, listOf("LOCKSMITH_OIDC_SIGNING_KEY"), secret = true),
        Key("oidc.clients", ENV_CODE, listOf("LOCKSMITH_OIDC_CLIENTS"), secret = true),
        Key("relax.extraTrustedOrigins", FILE),
        Key("relax.sessionMaxAgeSeconds", FILE),
        Key("relax.disableBudgets", FILE),
        Key("relax.passwordMinLength", FILE),
        Key("relax.cookieDomain", FILE),
        Key("relax.consumerDatabase", CODE),
        Key("relax.googleSignUpAnyVerifiedEmail", FILE),
        Key("twoFactor", CODE),
        Key("twoFactor.totp.requiredFor", CODE),
        Key("twoFactor.totp.setup", CODE),
        Key("twoFactor.totp.issuer", CODE),
        Key("onEvent", CODE),
        Key("onInvalid", CODE),
    )

    val ENV_NAMES: List<String> = KEYS.flatMap { it.env }

    /**
     * The keys a settings file's objects are read by: limits spelled out per budget. roles[] and twoFactor.* are read
     * inside their key, and oidc is an object the file may hold.
     */
    val LEAVES: Map<String, Key> = buildMap {
        for (key in KEYS) {
            if ("[]" in key.name || key.name.startsWith("twoFactor.") || key.name == "oidc") continue
            val field = Regex("limits\\.<budget>\\.(\\w+)").matchEntire(key.name)?.groupValues?.get(1)
            if (field != null) {
                for (budget in Budget.entries) put("limits.${budget.value}.$field", key)
            } else {
                put(key.name, key)
            }
        }
    }

    /** The objects that hold leaves, such as google, limits.signIn and oidc. */
    val CONTAINERS: Set<String> = LEAVES.keys.flatMapTo(linkedSetOf()) { leaf ->
        val parts = leaf.split('.')
        (1 until parts.size).map { parts.take(it).joinToString(".") }
    }
}
