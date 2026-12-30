package com.gahyki.locksmith.config

import com.gahyki.locksmith.json.JsonArray
import com.gahyki.locksmith.json.JsonBool
import com.gahyki.locksmith.json.JsonNumber
import com.gahyki.locksmith.json.JsonObject
import com.gahyki.locksmith.json.JsonString
import com.gahyki.locksmith.json.JsonValue
import com.gahyki.locksmith.mail.Mailer
import javax.sql.DataSource

/**
 * The V-rules of CONTRACT.md (Config, Startup validation) over the composed parts, and the effective settings. A key's
 * value is read by its part's rules: JSON in the settings file, text in the env, typed values in code.
 */
internal class ConfigReader(
    private val file: SettingsFile,
    private val env: LocksmithEnv,
    private val code: LocksmithConfig.Code,
    private val smtpAdapter: () -> Boolean,
) {
    /** One value of a key as one part gives it: a [JsonValue] from the file, text from the env, a typed value from code. */
    private class Given(val part: Part, val setting: String, val value: Any)

    /** A key's value once its rules have run; a null `Got` means every part's value failed. */
    private class Got<out T>(val value: T)

    private val problems = mutableListOf<ConfigProblem>()
    private val warnings = mutableListOf<ConfigProblem>()
    private val given = linkedMapOf<String, MutableList<Given>>()
    private val fileKeys = mutableSetOf<String>()

    /** A setting can hold an outside name (a file key, an env name, a Spring property), so it is shown escaped. */
    private fun problem(rule: String?, setting: String, reason: String) {
        problems.add(ConfigProblem(rule, ConfigText.shown(setting), reason))
    }

    private fun add(key: String, item: Given) {
        given.getOrPut(key) { mutableListOf() }.add(item)
    }

    private fun has(key: String): Boolean = given[key].orEmpty().isNotEmpty()

    fun read(): ConfigReading {
        val fileValue = file.value
            ?: return ConfigReading.Off(listOf(ConfigProblem("V28", "settings file", "isn't strict JSON: UTF-8 without a BOM, one object, no key twice, nested at most ${SettingsFile.MAX_DEPTH} deep")), emptyList())
        collectFile(fileValue, "")
        collectEnv()
        collectCode()
        for (name in code.springPropertyNames.filter { it.startsWith("locksmith.") }.distinct().sorted()) {
            problem(null, name, "move locksmith.* settings into locksmith.json")
        }
        return validate()
    }

    private fun collectFile(objectValue: JsonObject, prefix: String) {
        val underRelax = prefix.startsWith("relax.")
        for ((name, value) in objectValue.fields) {
            val path = prefix + name
            if (prefix.isEmpty()) fileKeys.add(path)
            // A dotted name is one key, so "google.clientId" at the top is unknown rather than google's clientId.
            val key = if ('.' in name) null else ConfigKeys.LEAVES[path]
            when {
                key != null -> when {
                    Part.FILE in key.homes -> add(path, Given(Part.FILE, path, value))
                    underRelax -> problem("V18", path, "can't be given in the settings file")
                    key.secret -> problem("V22", path, "is secret-class: give it in the env or in code")
                    else -> problem("V19", path, "can't be given in the settings file")
                }
                '.' !in name && path in ConfigKeys.CONTAINERS ->
                    if (value is JsonObject) collectFile(value, "$path.") else problem(if (path == "relax") "V18" else "V19", path, "must be an object")
                else -> problem(if (underRelax) "V18" else "V19", prefix + name, "isn't a config key")
            }
        }
    }

    private fun collectEnv() {
        for (key in ConfigKeys.KEYS) {
            val name = key.env.singleOrNull() ?: continue
            env[name]?.let { add(key.name, Given(Part.ENV, name, it)) }
        }
        val smtp = ConfigKeys.SMTP_ENV.mapNotNull { name -> env[name]?.let { name to it } }.toMap()
        if (smtp.isNotEmpty()) add("mail.transport", Given(Part.ENV, "LOCKSMITH_SMTP_*", smtp))
    }

    private fun collectCode() {
        fun put(key: String, value: Any?) {
            if (value != null) add(key, Given(Part.CODE, key, value))
        }
        put("baseURL", code.baseURL)
        put("secret", code.secret)
        put("database.url", code.databaseUrl)
        put("database.migrationUrl", code.databaseMigrationUrl)
        put("google.clientSecret", code.googleClientSecret)
        put("mail.transport", code.mailer)
        put("relax.consumerDatabase", code.consumerDatabase)
        put("oidc.signingKey", code.oidcSigningKey)
        put("oidc.clients", code.oidcClients)
    }

    /** The key's value: `fallback` when no part gives it, null when every part's value fails its rule. */
    private fun <T> value(key: String, rule: String, read: (Given) -> T, fallback: T, same: (T, T) -> Boolean = { a, b -> a == b }): Got<T>? {
        val items = given[key] ?: return Got(fallback)
        var first: Got<T>? = null
        for (item in items) {
            val result = try {
                Got(read(item))
            } catch (refused: Refused) {
                problem(rule, item.setting, refused.reason)
                null
            }
            if (result == null) continue
            if (first == null) first = result else if (!same(first.value, result.value)) problem("V23", key, "is given in two parts with different values")
        }
        return first
    }

    private fun need(key: String, rule: String) {
        if (!has(key)) problem(rule, key, "is required")
    }

    private fun validate(): ConfigReading {
        // Site and secrets.
        val siteName = value("siteName", "V12", textWhere(ConfigText::isSiteName, "must be 1-64 printable ASCII characters, without ':'"), null)
        need("siteName", "V12")
        val baseURL = value("baseURL", "V10", { ConfigText.originOf(text(it)) ?: throw Refused("must be an https origin, or http on loopback, and $IPV4_FORM") }, null)
        need("baseURL", "V10")
        val secret = value("secret", "V10", textWhere(ConfigText::isSecret, "must be 32 or more printable ASCII characters, not Better Auth's example"), null)
        need("secret", "V10")

        val consumer = value("relax.consumerDatabase", "V18", { it.value as DataSource }, null)
        val databaseUrl = { item: Given -> DatabaseUrl.parse(text(item)) }
        val url = value("database.url", "V10", databaseUrl, null)
        if (!has("relax.consumerDatabase")) need("database.url", "V10")
        val migrationUrl = value("database.migrationUrl", "V10", databaseUrl, null)
        val poolMax = value("database.poolMax", "V14", integer(1, 20), 5)

        // Sign-in and sign-up.
        val signIn = value("signIn", "V1", { item ->
            val methods = enumList(item, SignInMethod.entries, SignInMethod::value, "may hold only password and google")
            if (methods.isEmpty()) throw Refused("needs a method")
            methods
        }, setOf(SignInMethod.PASSWORD))
        val signUp = value("signUp", "V1", { enumList(it, SignUpMethod.entries, SignUpMethod::value, "may hold only invite, password and google") }, setOf(SignUpMethod.INVITE))
        fun signInHas(method: SignInMethod) = signIn?.value?.contains(method) == true
        fun signUpHas(method: SignUpMethod) = signUp?.value?.contains(method) == true

        // Owner and roles.
        val ownerGiven = has("owner.email")
        val ownerEmail = value("owner.email", "V9", email, null)
        val ownerRoleName = value("owner.role", "V8", ::text, null)
        if (has("owner.role") && !ownerGiven) problem("V8", "owner.role", "needs owner.email")
        val roleInputs = if (has("roles")) readRoles(given.getValue("roles").first()) else listOfNotNull(RoleInput("member"), RoleInput("owner").takeIf { ownerGiven })
        val roleNames = roleInputs?.map { it.name }
        val ownerRole: Got<String?>? = when {
            !ownerGiven -> Got(null)
            roleNames == null || ownerRoleName == null -> null
            else -> Got(ownerRoleName.value ?: roleNames.last())
        }
        ownerRoleName?.value?.let { if (roleNames != null && it !in roleNames) problem("V8", "owner.role", "must be a listed role") }
        val invitable = if (roleNames == null || ownerRole == null) null else roleNames.filter { it != ownerRole.value }
        if (signUpHas(SignUpMethod.INVITE) && invitable?.isEmpty() == true) problem("V8", "roles", "invites need a role that isn't the owner role")
        val signUpRoleGiven = value("signUpRole", "V8", ::text, null)
        var signUpRole: Got<String?>? = signUpRoleGiven
        val givenRole = signUpRoleGiven?.value
        if (givenRole != null) {
            if (roleNames != null && ownerRole != null && (givenRole !in roleNames || givenRole == ownerRole.value)) {
                problem("V8", "signUpRole", "must be a listed role that isn't the owner role")
            }
        } else if (signUpRoleGiven != null) {
            signUpRole = invitable?.let { Got(it.firstOrNull()) }
        }
        if (signUpRole != null && signUpRole.value == null && (signUpHas(SignUpMethod.PASSWORD) || signUpHas(SignUpMethod.GOOGLE))) {
            problem("V8", "signUpRole", "no role can take open sign-up")
        }
        val selfInviteMinutes = value("selfInviteMinutes", "V14", integer(5, 1440), 60)

        // Google.
        val clientId = value("google.clientId", "V4", textWhere({ it.length <= 256 }, "must be at most 256 characters"), null)
        val clientSecret = value("google.clientSecret", "V4", ::text, null)
        val hostedDomain = value("google.hostedDomain", "V15", textWhere(ConfigText::isHostedDomain, "must be a lowercase domain"), null)
        val link = value("google.link", "V5", ::boolean, false)
        if (signIn != null && clientId != null && clientSecret != null) {
            if (signInHas(SignInMethod.GOOGLE) && (clientId.value.isNullOrEmpty() || clientSecret.value.isNullOrEmpty())) {
                problem("V4", "google", "Google sign-in needs google.clientId and google.clientSecret")
            }
            if (!signInHas(SignInMethod.GOOGLE) && ("google" in fileKeys || has("google.clientId") || has("google.clientSecret"))) {
                problem("V4", "google", "is given while signIn has no google")
            }
        }
        val clientSecretText = clientSecret?.value
        if (!clientSecretText.isNullOrEmpty() && clientSecretText == secret?.value) problem("V4", "google.clientSecret", "must differ from secret")
        if (link?.value == true && signIn != null && !(signInHas(SignInMethod.PASSWORD) && signInHas(SignInMethod.GOOGLE))) {
            problem("V5", "google.link", "needs both sign-in methods")
        }

        // Mail and alerts (CONTRACT.md, What counts as mail).
        val transports = given["mail.transport"].orEmpty()
        val smtpGiven = transports.firstOrNull { it.part == Part.ENV }
        val mailerGiven = transports.firstOrNull { it.part == Part.CODE }
        if (smtpGiven != null && mailerGiven != null) problem("V23", "mail.transport", "the SMTP env and a Mailer in code are both given")
        @Suppress("UNCHECKED_CAST")
        val smtp = smtpGiven?.let { readSmtp(it.value as Map<String, String>) }
        val adapter = smtpGiven != null && smtpAdapter()
        val mailGiven = mailerGiven != null || adapter
        val needsMail = if (smtpGiven != null && !adapter) "needs mail: the SMTP env is set, but the SMTP adapter, locksmith-mail-smtp, isn't on the classpath" else "needs mail"
        val transport: LocksmithSettings.MailTransport? = when {
            mailerGiven != null -> LocksmithSettings.MailTransport.Code(Redacted(mailerGiven.value as Mailer))
            adapter -> smtp
            else -> null
        }
        val notifyAccount = value("mail.notifyAccount", "V19", ::boolean, true)
        val alertsTo = value("alerts.to", "V9", email, null)
        if (has("alerts.to") && !mailGiven) problem("V6", "alerts.to", needsMail)
        if (signUpHas(SignUpMethod.PASSWORD)) {
            if (signIn != null && !signInHas(SignInMethod.PASSWORD)) problem("V2", "signUp", "password sign-up needs password sign-in")
            if (!mailGiven) problem("V2", "signUp", "password sign-up $needsMail")
        }
        given["copy"]?.first()?.let { copy ->
            val fields = copy.value as? JsonObject
            if (fields == null) problem("V19", "copy", "must be an object") else for (name in fields.fields.keys) problem("V19", "copy.$name", "isn't a copy key")
        }

        // Network.
        val trustProxyHops = value<Int?>("network.trustProxyHops", "V14", { if (it.value == "auto" || it.value == JsonString("auto")) null else integer(0, 10)(it) }, null)
        val allowedHosts = value<List<String>?>("network.allowedHosts", "V10", { item ->
            list(item).also { hosts ->
                if (hosts.isEmpty()) throw Refused("must name a host")
                if (!hosts.all(ConfigText::isHost)) throw Refused("must be lowercase host or host:port names")
            }
        }, null, { a, b -> a?.toSet() == b?.toSet() })

        // Paths and cookies.
        val basePath = value("basePath", "V13", textWhere(ConfigText::isBasePath, "must match ^(/[a-z0-9-]+)+$, at most 64 characters"), "/api/auth")
        val pageRule = textWhere(ConfigText::isPage, "must match ^/[A-Za-z0-9/_.~-]*$ without //")
        val signInPage = value("pages.signIn", "V13", pageRule, "/sign-in")
        val afterSignIn = value("pages.afterSignIn", "V13", pageRule, "/")
        for ((setting, page) in listOf("pages.signIn" to signInPage, "pages.afterSignIn" to afterSignIn)) {
            if (page != null && basePath != null && ConfigText.within(page.value, basePath.value)) problem("V13", setting, "must not be within basePath")
        }
        if (signInPage != null && signInPage.value == afterSignIn?.value) problem("V13", "pages.afterSignIn", "must differ from pages.signIn")
        val cookiePrefixGiven = value("cookiePrefix", "V12", textWhere(ConfigText::isCookiePrefix, "must match ^[a-z0-9][a-z0-9-]{0,31}$"), null)
        val cookiePrefix = cookiePrefixGiven?.let { it.value ?: siteName?.value?.let(ConfigText::slug) }
        if (cookiePrefix == "") problem("V12", "cookiePrefix", "siteName's slug is empty, so cookiePrefix must be given")

        // Lengths, invites, limits.
        val minLength = value("password.minLength", "V14", integer(12, 128), 12)
        val maxLength = value("password.maxLength", "V14", integer(12, 128), 128)
        val relaxMinLength = value<Int?>("relax.passwordMinLength", "V18", integer(8, 128), null)
        if (has("relax.passwordMinLength") && has("password.minLength")) problem("V18", "relax.passwordMinLength", "can't be given next to password.minLength")
        val passwordMin = if (has("relax.passwordMinLength")) relaxMinLength?.value else minLength?.value
        if (maxLength != null && passwordMin != null && maxLength.value < passwordMin) problem("V14", "password.maxLength", "must not be below the password minimum")
        val days = value("invites.days", "V14", integer(1, 7), 7)
        val wrongCodes = value("invites.wrongCodes", "V14", integer(1, 5), 5)
        val limits = Budget.entries.associateWith { budget ->
            val field = { name: String, fallback: Int -> value("limits.${budget.value}.$name", "V14", integer(1, MAX_INTEGER), fallback) }
            Triple(field("perMinute", budget.defaults.perMinute), field("perHour", budget.defaults.perHour), field("perClientPerHour", budget.defaults.perClientPerHour))
        }

        // Relaxations: every problem under relax is V18.
        val extraTrustedOrigins = value<List<String>?>("relax.extraTrustedOrigins", "V18", { item ->
            val origins = list(item).map { ConfigText.originOf(it)?.takeIf { origin -> origin.startsWith("https://") } ?: throw Refused("must be https origins, and $IPV4_FORM") }
            if (origins.toSet().size != origins.size) throw Refused("holds an origin twice")
            origins
        }, null)
        val sessionMaxAgeSeconds = value<Int?>("relax.sessionMaxAgeSeconds", "V18", integer(300, 2_592_000), null)
        val disableBudgets = value<Set<Budget>?>("relax.disableBudgets", "V18", { enumList(it, Budget.entries, Budget::value, "may hold only budget names") }, null)
        val isCookieDomain = { name: String -> ConfigText.isHost(name) && ':' !in name }
        val cookieDomain = value<String?>("relax.cookieDomain", "V18", textWhere(isCookieDomain, "must be a lowercase host name: no port, no IPv6 address"), null)
        val domain = cookieDomain?.value
        val origin = baseURL?.value
        if (domain != null && origin != null) {
            // RFC 6265 domain-match: only a host name has parents.
            val host = ConfigText.hostOf(origin).replace(Regex(":[0-9]+$"), "")
            when {
                host == "[::1]" -> problem("V18", "relax.cookieDomain", "baseURL's host is an IPv6 address, which a cookie Domain can't name: leave cookieDomain out")
                ConfigText.isIpv4Host(host) -> if (domain != host) problem("V18", "relax.cookieDomain", "must be baseURL's host itself: an IP address has no parent")
                host != domain && !host.endsWith(".$domain") -> problem("V18", "relax.cookieDomain", "must be baseURL's host or a parent of it")
            }
        }
        val googleSignUpAnyVerifiedEmail = value<Boolean?>("relax.googleSignUpAnyVerifiedEmail", "V18", ::boolean, null)

        // The TOTP module.
        val module = code.twoFactor
        val requiredFor = module?.requiredFor
        if (requiredFor != null && roleNames != null) {
            if (requiredFor.isEmpty()) problem("V25", "twoFactor.totp.requiredFor", "must name at least one role")
            if (requiredFor.any { it !in roleNames }) problem("V25", "twoFactor.totp.requiredFor", "must name only listed roles")
        }
        if (module?.issuer != null && !ConfigText.isSiteName(module.issuer)) problem("V12", "twoFactor.totp.issuer", "must be 1-64 printable ASCII characters, without ':'")
        val issuer = module?.issuer ?: siteName?.value

        // OIDC (Kotlin): the file block and the Oidc() option together, and any LOCKSMITH_OIDC_* name or OIDC secret only with both (V24).
        val block = "oidc" in fileKeys
        val option = code.oidc != null
        if (block && !option) problem("V24", "oidc", "the oidc block needs the Oidc() option in code")
        if (option && !block) problem("V24", "oidc", "the Oidc() option needs the oidc block in the settings file")
        if (!(block && option)) {
            val fromCode = listOf("oidc.signingKey", "oidc.clients").flatMap { key -> given[key].orEmpty().filter { it.part == Part.CODE }.map { it.setting } }
            for (setting in env.oidcNames + fromCode) problem("V24", setting, "needs the oidc block and the Oidc() option")
        }
        // The server parses the two secrets (V27); here they are only carried.
        val signingKey = value<String?>("oidc.signingKey", "V27", { it.value as String }, null)
        val clients = value<String?>("oidc.clients", "V27", { it.value as String }, null)
        val oidcPath = if (!block) null else value("oidc.basePath", "V26", textWhere(ConfigText::isBasePath, "must match ^(/[a-z0-9-]+)+$, at most 64 characters"), DEFAULT_OIDC_BASE_PATH)
        if (oidcPath != null) {
            for ((setting, path) in listOf("basePath" to basePath, "pages.signIn" to signInPage, "pages.afterSignIn" to afterSignIn)) {
                if (path != null && ConfigText.overlap(oidcPath.value, path.value)) problem("V26", "oidc.basePath", "overlaps $setting")
            }
        }

        // Better Auth reads these two itself.
        for (name in LocksmithEnv.BETTER_AUTH_NAMES) {
            if (env[name] != null) problem("V11", name, "must not be set: Better Auth reads it")
        }

        // Rules across keys, on the derived values.
        if (signUp?.value?.isEmpty() == true && !ownerGiven) problem("V7", "signUp", "no way to make an account: no sign-up and no owner")
        if (signUpHas(SignUpMethod.GOOGLE) && signIn != null && !signInHas(SignInMethod.GOOGLE)) problem("V3", "signUp", "Google sign-up needs Google sign-in")
        // Each derived rule runs once the values it reads are known, so another key's problem doesn't hide it.
        if (module?.setup == TotpSetup.AT_SIGN_IN && roleNames != null && roleNames.none { module.requiredFor == null || it in module.requiredFor }) {
            problem("V16", "twoFactor.totp.setup", "at-sign-in needs a role that needs TOTP")
        }
        if (signIn != null && signUp != null && roleNames != null && signUpRole != null && ownerRole != null && link != null) {
            // V20 reads only whether an owner is given, not its email.
            val owner = if (ownerGiven) ownerEmail?.value.orEmpty() else null
            val policy = Policy(signIn.value, signUp.value, signUpRole.value, roleNames, owner, ownerRole.value, link.value, module)
            if (signInHas(SignInMethod.GOOGLE) && policy.googleRoles.isEmpty() && !policy.linkOn) {
                problem("V20", "signIn", "Google sign-in has no role to admit and linking is off")
            }
        }
        if (hostedDomain?.value != null && signUpHas(SignUpMethod.PASSWORD)) {
            warnings.add(ConfigProblem("V21", "google.hostedDomain", "doesn't limit open password sign-up"))
        }

        if (problems.isNotEmpty()) return ConfigReading.Off(problems.toList(), warnings.toList())

        val name = siteName.get()!!
        val roleList = roleInputs!!
        val owner = ownerRole.get()
        val settings = LocksmithSettings(
            siteName = name,
            baseURL = baseURL.get()!!,
            secret = Redacted(secret.get()!!),
            database = LocksmithSettings.Database(url = url.get(), migrationUrl = migrationUrl.get() ?: url.get(), poolMax = poolMax.get()),
            signIn = SignInMethod.entries.filter(::signInHas),
            signUp = SignUpMethod.entries.filter(::signUpHas),
            signUpRole = signUpRole.get(),
            selfInviteMinutes = selfInviteMinutes.get(),
            owner = owner?.let { LocksmithSettings.Owner(ownerEmail.get()!!, it) },
            roles = roleList.map { LocksmithSettings.Role(it.name, it.label ?: it.name.replaceFirstChar(Char::uppercaseChar), it.alerts ?: (it.name == owner)) },
            google = if (!signInHas(SignInMethod.GOOGLE)) null else LocksmithSettings.Google(
                clientId = clientId.get()!!,
                clientSecret = Redacted(clientSecret.get()!!),
                hostedDomain = hostedDomain.get(),
                link = link.get(),
            ),
            mail = LocksmithSettings.Mail(notifyAccount.get(), transport),
            alertsTo = alertsTo.get(),
            copy = emptyMap(),
            network = LocksmithSettings.Network(
                allowedHosts = allowedHosts.get() ?: listOf(ConfigText.hostOf(origin!!)),
                trustProxyHops = trustProxyHops.get(),
                hops = trustProxyHops.get() ?: if (env[LocksmithEnv.VERCEL] != null) 1 else 0,
            ),
            basePath = basePath.get(),
            pages = LocksmithSettings.Pages(signInPage.get(), afterSignIn.get()),
            cookiePrefix = cookiePrefix!!,
            password = LocksmithSettings.Password(passwordMin!!, maxLength.get()),
            invites = LocksmithSettings.Invites(days.get(), wrongCodes.get()),
            limits = limits.mapValues { (_, fields) -> Limit(fields.first.get(), fields.second.get(), fields.third.get()) },
            relax = LocksmithSettings.Relax(
                extraTrustedOrigins = extraTrustedOrigins.get(),
                sessionMaxAgeSeconds = sessionMaxAgeSeconds.get(),
                disableBudgets = disableBudgets.get(),
                passwordMinLength = relaxMinLength.get(),
                cookieDomain = cookieDomain.get(),
                consumerDatabase = consumer.get()?.let(::Redacted),
                googleSignUpAnyVerifiedEmail = googleSignUpAnyVerifiedEmail.get(),
            ),
            twoFactor = module?.let { LocksmithSettings.TwoFactor(it.requiredFor, it.setup, issuer!!) },
            oidc = if (block && option) LocksmithSettings.OidcSettings(oidcPath.get(), signingKey.get()?.let(::Redacted), clients.get()?.let(::Redacted)) else null,
        )
        return ConfigReading.On(settings, Policy(settings), Fingerprint.of(settings), warnings.toList())
    }

    private fun <T> Got<T>?.get(): T = (this ?: error("A config value is missing after every rule passed.")).value

    // Readers: each returns the value as its part's rules read it, or throws Refused.

    private fun text(item: Given): String {
        val value = item.value
        val text = when {
            item.part == Part.FILE -> (value as? JsonString)?.value ?: throw Refused("must be text")
            else -> value as String
        }
        if (!ConfigText.wellFormed(text)) throw Refused("holds U+FFFD or an unpaired surrogate")
        return text
    }

    private fun textWhere(test: (String) -> Boolean, reason: String): (Given) -> String = { item -> text(item).also { if (!test(it)) throw Refused(reason) } }

    private val email: (Given) -> String = { item -> ConfigText.asciiLower(textWhere(ConfigText::isNewEmail, "must pass the new-email rule")(item)) }

    private fun integer(min: Int, max: Int): (Given) -> Int = { item ->
        val value = when (item.part) {
            Part.FILE -> (item.value as? JsonNumber)?.let { ConfigText.integer(it.text) }
            else -> (item.value as? String)?.let(ConfigText::integer)
        } ?: throw Refused("must be a whole number written in digits")
        if (value !in min..max) throw Refused("must be from $min to $max")
        value
    }

    /** Every boolean key's only home is the file; LOCKSMITH_SMTP_SECURE is read with the SMTP env. */
    private fun boolean(item: Given): Boolean = (item.value as? JsonBool)?.value ?: throw Refused("must be true or false")

    private fun list(item: Given): List<String> {
        val items = when (item.part) {
            Part.FILE -> ((item.value as? JsonArray)?.items ?: throw Refused("must be a list of text")).map { (it as? JsonString)?.value ?: throw Refused("must be a list of text") }
            else -> (item.value as String).split(',')
        }
        if (!items.all(ConfigText::wellFormed)) throw Refused("holds U+FFFD or an unpaired surrogate")
        if (items.toSet().size != items.size) throw Refused("holds a value twice")
        return items
    }

    private fun <E> enumList(item: Given, entries: List<E>, name: (E) -> String, reason: String): Set<E> =
        list(item).mapTo(linkedSetOf()) { text -> entries.firstOrNull { name(it) == text } ?: throw Refused(reason) }

    private class RoleInput(val name: String, val label: String? = null, val alerts: Boolean? = null)

    /** roles: names or {name, label, alerts}, at least one, names unique (V8); labels under V12; other keys V19. */
    private fun readRoles(item: Given): List<RoleInput>? {
        val list = item.value as? JsonArray
        if (list == null || list.items.isEmpty()) {
            problem("V8", "roles", "must be a list of at least one role")
            return null
        }
        var valid = true
        fun refuse(rule: String, setting: String, reason: String) {
            valid = false
            problem(rule, setting, reason)
        }
        val roles = list.items.mapIndexed { index, role ->
            val at = "roles[$index]"
            val fields: Map<String, JsonValue> = when (role) {
                is JsonString -> mapOf("name" to role)
                is JsonObject -> role.fields
                else -> {
                    refuse("V8", at, "must be a name or {name, label, alerts}")
                    return@mapIndexed RoleInput("")
                }
            }
            for (field in fields.keys - ROLE_FIELDS) refuse("V19", "$at.$field", "isn't a config key")
            val name = (fields["name"] as? JsonString)?.value
            if (name == null || !ConfigText.isRoleName(name)) refuse("V8", "$at.name", "must match ^[a-z][a-z0-9_-]{0,31}$")
            val label = fields["label"]
            val labelText = (label as? JsonString)?.value
            if (label != null && (labelText == null || labelText.length !in 1..64 || !ConfigText.printableAscii(labelText))) {
                refuse("V12", "$at.label", "must be 1-64 printable ASCII characters")
            }
            val alerts = fields["alerts"]
            if (alerts != null && alerts !is JsonBool) refuse("V8", "$at.alerts", "must be true or false")
            RoleInput(name.orEmpty(), labelText, (alerts as? JsonBool)?.value)
        }
        if (roles.map { it.name }.toSet().size != roles.size) refuse("V8", "roles", "holds a name twice")
        return roles.takeIf { valid }
    }

    /** The SMTP env's rules (V10, V14); the transport when they pass. `values` holds only the names that are set. */
    private fun readSmtp(values: Map<String, String>): LocksmithSettings.MailTransport.Smtp? {
        val before = problems.size
        for (name in ConfigKeys.SMTP_ENV - SMTP_SECURE) {
            if (values[name] == null) problem("V10", name, "is required once any SMTP env name is set")
        }
        for ((name, value) in values) {
            if (!ConfigText.wellFormed(value)) problem("V10", name, "holds U+FFFD or an unpaired surrogate")
        }
        val port = values[SMTP_PORT]?.let(ConfigText::integer)
        if (values[SMTP_PORT] != null && (port == null || port !in 1..65535)) problem("V14", SMTP_PORT, "must be a port from 1 to 65535")
        val from = values[MAIL_FROM]
        if (from != null && !ConfigText.isNewEmail(from)) problem("V10", MAIL_FROM, "must pass the new-email rule")
        val secure = values[SMTP_SECURE]
        if (secure != null && secure != "true" && secure != "false") problem("V10", SMTP_SECURE, "must be true or false")
        if (problems.size > before) return null
        return LocksmithSettings.MailTransport.Smtp(
            host = values.getValue("LOCKSMITH_SMTP_HOST"),
            port = port!!,
            user = values.getValue("LOCKSMITH_SMTP_USER"),
            password = Redacted(values.getValue("LOCKSMITH_SMTP_PASSWORD")),
            from = from!!,
            secure = secure?.let { it == "true" },
        )
    }

    companion object {
        const val DEFAULT_OIDC_BASE_PATH = "/api/oauth2"
        private const val MAX_INTEGER = 999_999_999
        private const val SMTP_PORT = "LOCKSMITH_SMTP_PORT"
        private const val SMTP_SECURE = "LOCKSMITH_SMTP_SECURE"
        private const val MAIL_FROM = "LOCKSMITH_MAIL_FROM"
        private const val IPV4_FORM = "a host ending in a number must be four numbers 0-255 with no leading zero"
        private val ROLE_FIELDS = setOf("name", "label", "alerts")
    }
}
