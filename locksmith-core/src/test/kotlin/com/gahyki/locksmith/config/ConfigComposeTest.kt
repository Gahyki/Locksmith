package com.gahyki.locksmith.config

import com.gahyki.locksmith.ContractFiles
import com.gahyki.locksmith.ContractFiles.get
import com.gahyki.locksmith.ContractFiles.list
import com.gahyki.locksmith.ContractFiles.plain
import com.gahyki.locksmith.ContractFiles.string
import com.gahyki.locksmith.json.JsonBool
import com.gahyki.locksmith.json.JsonObject
import com.gahyki.locksmith.json.JsonString
import com.gahyki.locksmith.json.JsonWriter
import com.gahyki.locksmith.mail.Mail
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path

class ConfigComposeTest {
    private val secret = "compose-test-secret-0123456789-abcdefghij"
    private val databasePassword = "compose-test-database-password"
    private val env = mapOf(
        "LOCKSMITH_BASE_URL" to "https://acme.example",
        "LOCKSMITH_SECRET" to secret,
        "LOCKSMITH_DATABASE_URL" to "postgres://locksmith:$databasePassword@127.0.0.1:5432/locksmith",
        "LOCKSMITH_OWNER_EMAIL" to "owner@acme.example",
    )
    private val smtpEnv = mapOf(
        "LOCKSMITH_SMTP_HOST" to "127.0.0.1",
        "LOCKSMITH_SMTP_PORT" to "2525",
        "LOCKSMITH_SMTP_USER" to "locksmith",
        "LOCKSMITH_SMTP_PASSWORD" to "compose-test-smtp-password",
        "LOCKSMITH_MAIL_FROM" to "sign-in@acme.example",
    )

    private fun file(vararg fields: Pair<String, Any?>): SettingsFile = SettingsFile.parse(JsonWriter.write(mapOf("siteName" to "Acme", *fields)))

    private fun compose(file: SettingsFile = file(), env: Map<String, String> = this.env) = LocksmithConfig.compose(file, LocksmithEnv.read(env))

    private fun on(config: LocksmithConfig): ConfigReading.On = config.read().let { reading ->
        assertThat(reading).`as`(reading.toString()).isInstanceOf(ConfigReading.On::class.java)
        reading as ConfigReading.On
    }

    private fun problems(config: LocksmithConfig, smtpAdapter: Boolean = true): List<Pair<String?, String>> =
        (config.read { smtpAdapter } as ConfigReading.Off).problems.map { it.rule to it.setting }

    @Test
    fun `the file alone, with the env-or-code keys passed in code`() {
        val config = LocksmithConfig.compose(file("owner" to mapOf("email" to "owner@acme.example")))
            .baseURL("https://acme.example").secret(secret).databaseUrl("postgres://locksmith@127.0.0.1:5432/locksmith")
        assertThat(on(config).settings.owner).isEqualTo(LocksmithSettings.Owner("owner@acme.example", "owner"))
    }

    @Test
    fun `the env alone has no siteName, which only the file holds`() {
        assertThat(problems(LocksmithConfig.compose(env = LocksmithEnv.read(env)))).containsExactly("V12" to "siteName")
    }

    @Test
    fun `a key in two parts is fine with the same value and V23 with another`() {
        assertThat(on(compose().secret(secret)).settings.secret.reveal()).isEqualTo(secret)
        assertThat(on(compose().baseURL("HTTPS://ACME.example:443/")).settings.baseURL).isEqualTo("https://acme.example")
        assertThat(problems(compose().secret("another-compose-secret-0123456789-abcdef"))).containsExactly("V23" to "secret")
    }

    @Test
    fun `allowed hosts compared as sets`() {
        val hosts = file("network" to mapOf("allowedHosts" to listOf("b.example", "a.example")))
        assertThat(on(compose(hosts, env + ("LOCKSMITH_ALLOWED_HOSTS" to "a.example,b.example"))).settings.network.allowedHosts).containsExactly("b.example", "a.example")
        assertThat(problems(compose(hosts, env + ("LOCKSMITH_ALLOWED_HOSTS" to "a.example")))).containsExactly("V23" to "network.allowedHosts")
    }

    @Test
    fun `Spring properties named locksmith dot anything turn Locksmith off`() {
        val reading = compose().springPropertyNames(listOf("server.port", "locksmith.secret", "locksmith.secret")).read() as ConfigReading.Off
        assertThat(reading.problems).containsExactly(ConfigProblem(null, "locksmith.secret", "move locksmith.* settings into locksmith.json"))
        assertThat(reading.problems.single().text).isEqualTo("locksmith.secret: move locksmith.* settings into locksmith.json")
        // Only names that literally start with locksmith. count; the env names are read from the env, not as properties.
        on(compose().springPropertyNames(listOf("server.port", "Locksmith.secret", "locksmithx", "LOCKSMITH_SECRET")))
    }

    @Test
    fun `secret-class keys in the settings file are V22`() {
        val secrets = listOf(
            "secret" to secret,
            "database" to mapOf("url" to "postgres://127.0.0.1/x", "migrationUrl" to "postgres://127.0.0.1/x"),
            "google" to mapOf("clientSecret" to "x"),
            "oidc" to mapOf("signingKey" to "x", "clients" to "[]"),
        )
        assertThat(problems(compose(file(*secrets.toTypedArray())).oidc(Oidc())))
            .containsExactlyInAnyOrder(
                "V22" to "secret", "V22" to "database.url", "V22" to "database.migrationUrl", "V22" to "google.clientSecret",
                "V22" to "oidc.signingKey", "V22" to "oidc.clients", "V4" to "google",
            )
    }

    @Test
    fun `the secret is 32 or more printable ASCII characters`() {
        for (refused in listOf("s\u00e9cret-0123456789-0123456789-0123456789", "tab\tin-the-secret-0123456789-0123456789", "a".repeat(31), "better-auth-secret-12345678901234567890")) {
            assertThat(problems(compose(env = env + ("LOCKSMITH_SECRET" to refused)))).`as`(refused).containsExactly("V10" to "LOCKSMITH_SECRET")
            assertThat(problems(compose(env = env - "LOCKSMITH_SECRET").secret(refused))).`as`(refused).containsExactly("V10" to "secret")
        }
        on(compose(env = env + ("LOCKSMITH_SECRET" to " ~".repeat(16))))
    }

    @Test
    fun `required keys`() {
        assertThat(problems(compose(env = emptyMap()))).containsExactlyInAnyOrder("V10" to "baseURL", "V10" to "secret", "V10" to "database.url")
        // relax.consumerDatabase replaces database.url.
        on(compose(env = env - "LOCKSMITH_DATABASE_URL").consumerDatabase(testDataSource()))
    }

    @Test
    fun `SMTP env without the SMTP adapter is no mail, so open password sign-up is V2`() {
        val signUp = file("signUp" to listOf("password"))
        assertThat(LocksmithConfig.smtpAdapterPresent()).isFalse()
        assertThat((compose(signUp, env + smtpEnv).read() as ConfigReading.Off).problems.map { it.rule to it.text })
            .containsExactly("V2" to "signUp: password sign-up needs mail: the SMTP env is set, but the SMTP adapter, locksmith-mail-smtp, isn't on the classpath")
        assertThat((compose(signUp, env).read() as ConfigReading.Off).problems.map { it.text }).containsExactly("signUp: password sign-up needs mail")
        assertThat((compose(file("alerts" to mapOf("to" to "alerts@acme.example")), env + smtpEnv).read() as ConfigReading.Off).problems.map { it.rule to it.text })
            .containsExactly("V6" to "alerts.to: needs mail: the SMTP env is set, but the SMTP adapter, locksmith-mail-smtp, isn't on the classpath")
        assertThat(on(compose(signUp, env).mailer(NoMail)).settings.mail.transport).isInstanceOf(LocksmithSettings.MailTransport.Code::class.java)
        val smtp = (compose(signUp, env + smtpEnv).read { true } as ConfigReading.On).settings.mail.transport
        assertThat(smtp).isEqualTo(
            LocksmithSettings.MailTransport.Smtp("127.0.0.1", 2525, "locksmith", Redacted("compose-test-smtp-password"), "sign-in@acme.example", null),
        )
    }

    @Test
    fun `half an SMTP env never starts, with or without the adapter`() {
        for (adapter in listOf(true, false)) {
            assertThat(problems(compose(env = env + ("LOCKSMITH_SMTP_HOST" to "127.0.0.1")), adapter))
                .containsExactlyInAnyOrder(
                    "V10" to "LOCKSMITH_SMTP_PORT", "V10" to "LOCKSMITH_SMTP_USER", "V10" to "LOCKSMITH_SMTP_PASSWORD", "V10" to "LOCKSMITH_MAIL_FROM",
                )
            assertThat(problems(compose(env = env + smtpEnv + ("LOCKSMITH_SMTP_SECURE" to "yes") + ("LOCKSMITH_SMTP_PORT" to "025")), adapter))
                .containsExactlyInAnyOrder("V10" to "LOCKSMITH_SMTP_SECURE", "V14" to "LOCKSMITH_SMTP_PORT")
        }
    }

    @Test
    fun `onInvalid throw throws every problem and off reads them`() {
        val config = compose(file("signIn" to emptyList<String>(), "invites" to mapOf("days" to 9)))
        assertThat(problems(config)).containsExactlyInAnyOrder("V1" to "signIn", "V14" to "invites.days")
        assertThatThrownBy { config.onInvalid(OnInvalid.THROW).read() }
            .isInstanceOfSatisfying(LocksmithConfigError::class.java) { error ->
                assertThat(error.problems.map { it.rule }).containsExactlyInAnyOrder("V1", "V14")
                assertThat(error.message).startsWith("Locksmith config is invalid:\n").contains("invites.days: must be from 1 to 7 (V14)")
            }
    }

    @Test
    fun `the settings file is strict JSON, and V28 is then the only problem`() {
        val notStrict = listOf(
            "", " ", "[]", "\"Acme\"", "null", "{\"siteName\":\"Acme\",}", "{\"siteName\":\"Acme\"} x", "{'siteName':'Acme'}",
            "{\"siteName\":\"Acme\" /* a comment */}", "{\"siteName\":\"Acme\",\"siteName\":\"Acme\"}", "{\"a\":{\"b\":1,\"b\":1}}",
            "\ufeff{\"siteName\":\"Acme\"}", "{\"siteName\":\"A\u0001\"}", "{\"n\":01}", "{\"n\":NaN}",
        )
        for (text in notStrict) {
            val config = LocksmithConfig.compose(SettingsFile.parse(text.toByteArray()), LocksmithEnv.read(env + ("BETTER_AUTH_SECRETS" to "1:x")))
            assertThat(problems(config)).`as`(text).containsExactly("V28" to "settings file")
        }
        val bytes = listOf(byteArrayOf(0xef.toByte(), 0xbb.toByte(), 0xbf.toByte()) + "{}".toByteArray(), "{\"siteName\":\"".toByteArray() + byteArrayOf(0xc3.toByte()) + "\"}".toByteArray())
        for (text in bytes) assertThat(problems(LocksmithConfig.compose(SettingsFile.parse(text), LocksmithEnv.read(env)))).containsExactly("V28" to "settings file")
        fun nested(depth: Int) = SettingsFile.parse("{\"siteName\":\"Acme\",\"x\":${"[".repeat(depth - 1)}${"]".repeat(depth - 1)}}".toByteArray())
        // 64 deep, the top object included, is the TypeScript reader's limit too.
        assertThat(problems(LocksmithConfig.compose(nested(64), LocksmithEnv.read(env)))).containsExactly("V19" to "x")
        val tooDeep = LocksmithConfig.compose(nested(65), LocksmithEnv.read(env)).read() as ConfigReading.Off
        assertThat(tooDeep.problems.map { it.rule to it.text })
            .containsExactly("V28" to "settings file: isn't strict JSON: UTF-8 without a BOM, one object, no key twice, nested at most 64 deep")
        assertThat(problems(LocksmithConfig.compose(nested(100_000), LocksmithEnv.read(env)))).containsExactly("V28" to "settings file")
        // JSON whitespace around the object is fine.
        on(LocksmithConfig.compose(SettingsFile.parse(" \t\r\n{\"siteName\":\"Acme\"}\n".toByteArray()), LocksmithEnv.read(env)))
    }

    @Test
    fun `a settings file read from disk`(@TempDir dir: Path) {
        val path = dir.resolve("locksmith.json")
        Files.writeString(path, """{"siteName": "Acme", "invites": {"days": 3}}""")
        assertThat(on(LocksmithConfig.compose(SettingsFile.read(path), LocksmithEnv.read(env))).settings.invites.days).isEqualTo(3)
    }

    @Test
    fun `the integer rule reads the number's text`() {
        for (text in listOf("60.0", "6e1", "-0", "1000000000")) {
            val file = SettingsFile.parse("{\"siteName\":\"Acme\",\"selfInviteMinutes\":$text}".toByteArray())
            assertThat(problems(LocksmithConfig.compose(file, LocksmithEnv.read(env)))).`as`(text).containsExactly("V14" to "selfInviteMinutes")
        }
        assertThat(problems(compose(file("selfInviteMinutes" to "60")))).containsExactly("V14" to "selfInviteMinutes")
        assertThat(problems(compose(env = env + ("LOCKSMITH_TRUST_PROXY_HOPS" to "01")))).containsExactly("V14" to "LOCKSMITH_TRUST_PROXY_HOPS")
        assertThat(on(compose(env = env + ("LOCKSMITH_TRUST_PROXY_HOPS" to "10"))).settings.network.hops).isEqualTo(10)
    }

    @Test
    fun `unknown keys at any level, a dotted name included`() {
        assertThat(problems(compose(file("google.clientId" to "x")))).containsExactly("V19" to "google.clientId")
        assertThat(problems(compose(file("limits.signIn" to mapOf("perMinute" to 1))))).containsExactly("V19" to "limits.signIn")
        assertThat(problems(compose(file("roles[]" to mapOf("name" to "member"))))).containsExactly("V19" to "roles[]")
        assertThat(problems(compose(file("relax.trustDevice" to true, "relax.cookieDomain" to "acme.example"))))
            .containsExactly("V19" to "relax.trustDevice", "V19" to "relax.cookieDomain")
        assertThat(problems(compose(file("relax" to mapOf("cookieDomain.x" to "acme.example"))))).containsExactly("V18" to "relax.cookieDomain.x")
        assertThat(problems(compose(file("pages" to mapOf("home" to "/"))))).containsExactly("V19" to "pages.home")
        assertThat(problems(compose(file("limits" to mapOf("other" to mapOf("perHour" to 1)))))).containsExactly("V19" to "limits.other")
        assertThat(problems(compose(file("limits" to mapOf("signIn" to mapOf("perDay" to 1)))))).containsExactly("V19" to "limits.signIn.perDay")
        assertThat(problems(compose(file("roles" to listOf(mapOf("name" to "member", "totp" to true), "owner"))))).containsExactly("V19" to "roles[0].totp")
        assertThat(problems(compose(file("twoFactor" to mapOf("totp" to emptyMap<String, Any>()), "onInvalid" to "throw"))))
            .containsExactlyInAnyOrder("V19" to "twoFactor", "V19" to "onInvalid")
        assertThat(problems(compose(file("relax" to mapOf("trustDevice" to true, "consumerDatabase" to true))))).containsExactlyInAnyOrder(
            "V18" to "relax.trustDevice", "V18" to "relax.consumerDatabase",
        )
        assertThat(problems(compose(file("relax" to true)))).containsExactly("V18" to "relax")
        assertThat(problems(compose(file("network" to "x")))).containsExactly("V19" to "network")
    }

    @Test
    fun `a problem or a printed config shows a file key, a Spring property or an env name with its line breaks and other controls escaped`() {
        val forged = "x\nLocksmith is off: secret: forged"
        val file = file(forged to 1, "e\u007f" to 1, "roles" to listOf(mapOf("name" to "member", "a\u2028b" to 1), "owner"), "copy" to mapOf("c\\d\u0000" to "x"))
        val config = compose(file, env + ("LOCKSMITH_OIDC_A\nB" to "x")).springPropertyNames(listOf("locksmith.a\r\nb"))
        val problems = (config.read() as ConfigReading.Off).problems
        assertThat(problems.map { it.rule to it.setting }).containsExactly(
            "V19" to "x\\u000aLocksmith is off: secret: forged", "V19" to "e\\u007f", null to "locksmith.a\\u000d\\u000ab",
            "V19" to "roles[0].a\\u2028b", "V19" to "copy.c\\\\d\\u0000", "V24" to "LOCKSMITH_OIDC_A\\u000aB",
        )
        for (problem in problems) assertThat(problem.text).matches("[ -~]*")
        assertThat(file.toString()).isEqualTo("SettingsFile(siteName, x\\u000aLocksmith is off: secret: forged, e\\u007f, roles, copy)")
        assertThat(LocksmithEnv.read(env + ("LOCKSMITH_OIDC_A\nB" to "x")).toString()).contains(", LOCKSMITH_OIDC_A\\u000aB, ")
        // The env keeps only the names Locksmith reads, and none that is empty.
        assertThat(LocksmithEnv.read(mapOf("PATH" to "x", "LOCKSMITHX" to "x", "LOCKSMITH_SECRET" to secret, "LOCKSMITH_OIDC_X" to "")).toString())
            .isEqualTo("LocksmithEnv(LOCKSMITH_SECRET)")
        assertThat(config.toString()).matches("[ -~]*")
    }

    @Test
    fun `the TOTP module's options`() {
        val reading = on(compose().twoFactor(Totp(requiredFor = setOf("owner"), setup = TotpSetup.AT_SIGN_IN, issuer = "Acme & Co")))
        assertThat(reading.settings.twoFactor).isEqualTo(LocksmithSettings.TwoFactor(setOf("owner"), TotpSetup.AT_SIGN_IN, "Acme & Co"))
        assertThat(problems(compose().twoFactor(Totp(issuer = "Acme: Sign-in")))).containsExactly("V12" to "twoFactor.totp.issuer")
        assertThat(problems(compose().twoFactor(Totp(issuer = "")))).containsExactly("V12" to "twoFactor.totp.issuer")
        // setup at sign-in needs a role that needs TOTP.
        assertThat(problems(compose().twoFactor(Totp(requiredFor = setOf("admin"), setup = TotpSetup.AT_SIGN_IN))))
            .containsExactlyInAnyOrder("V25" to "twoFactor.totp.requiredFor", "V16" to "twoFactor.totp.setup")
        // The option keeps its own copy of the roles.
        val roles = mutableSetOf("owner")
        val module = Totp(requiredFor = roles)
        roles.add("member")
        assertThat(module.requiredFor).containsExactly("owner")
        assertThat(on(compose().twoFactor(null)).settings.twoFactor).isNull()
    }

    @Test
    fun `OIDC needs the file block and the Oidc() option together`() {
        val block = file("oidc" to emptyMap<String, Any>())
        val reading = on(compose(block).oidc(Oidc()).oidcSigningKey("key").oidcClients("[]"))
        assertThat(reading.settings.oidc).isEqualTo(LocksmithSettings.OidcSettings("/api/oauth2", Redacted("key"), Redacted("[]")))
        assertThat(Fingerprint.effective(reading.settings)["oidc"]).isEqualTo(mapOf("basePath" to "/api/oauth2", "option" to true))
        assertThat(problems(compose(block))).containsExactly("V24" to "oidc")
        assertThat(problems(compose().oidc(Oidc()))).containsExactly("V24" to "oidc")
        assertThat(problems(compose().oidcSigningKey("key"))).containsExactly("V24" to "oidc.signingKey")
        // With only one of the two, each OIDC env name and code secret is listed too.
        assertThat(problems(compose(block, env + ("LOCKSMITH_OIDC_ISSUER" to "x")))).containsExactly("V24" to "oidc", "V24" to "LOCKSMITH_OIDC_ISSUER")
        assertThat(problems(compose().oidc(Oidc()).oidcSigningKey("key"))).containsExactly("V24" to "oidc", "V24" to "oidc.signingKey")
        assertThat(problems(compose(env = env + ("LOCKSMITH_OIDC_SIGNING_KEY" to "key") + ("LOCKSMITH_OIDC_CLIENTS" to "[]"))))
            .containsExactly("V24" to "LOCKSMITH_OIDC_SIGNING_KEY", "V24" to "LOCKSMITH_OIDC_CLIENTS")
        assertThat(problems(compose(env = env + ("LOCKSMITH_OIDC_ISSUER" to "x") + ("LOCKSMITH_OIDC_" to "x") + ("LOCKSMITH_OIDC_CLIENTS" to "[]"))))
            .containsExactly("V24" to "LOCKSMITH_OIDC_CLIENTS", "V24" to "LOCKSMITH_OIDC_", "V24" to "LOCKSMITH_OIDC_ISSUER")
        assertThat(problems(compose(env = env + ("LOCKSMITH_OIDC_SIGNING_KEY" to "key")).oidcSigningKey("key"))).containsExactly(
            "V24" to "LOCKSMITH_OIDC_SIGNING_KEY", "V24" to "oidc.signingKey",
        )
        on(compose(block, env + ("LOCKSMITH_OIDC_ISSUER" to "x")).oidc(Oidc()))
        // The two secrets don't reach the fingerprint.
        val other = on(compose(block).oidc(Oidc()).oidcSigningKey("another key").oidcClients("[{}]"))
        assertThat(other.fingerprint).isEqualTo(reading.fingerprint)
        for (path in listOf("/api", "/api/auth", "/api/auth/oauth2", "/sign-in", "/sign-in/x")) {
            assertThat(problems(compose(file("oidc" to mapOf("basePath" to path))).oidc(Oidc()))).`as`(path).containsExactly("V26" to "oidc.basePath")
        }
        assertThat(problems(compose(file("oidc" to mapOf("basePath" to "/api/oauth2/"))).oidc(Oidc()))).containsExactly("V26" to "oidc.basePath")
        on(compose(file("oidc" to mapOf("basePath" to "/api/authx"))).oidc(Oidc()))
    }

    @Test
    fun `printing a config, its parts, its settings or its problems shows no secret`() {
        val secrets = listOf(
            secret, databasePassword, "compose-test-smtp-password", "compose-test-google-secret", "compose-test-oidc-key", "compose-test-oidc-clients",
            "compose-test-db-user", "compose-test-db-host", "compose-test-db-name", "compose-test-db-code-password", "mail-recipient@acme.example", "compose-test-mail-text",
        )
        val file = file("signIn" to listOf("password", "google"), "google" to mapOf("clientId" to "client", "link" to true), "oidc" to emptyMap<String, Any>())
        val databaseUrl = "postgres://compose-test-db-user:$databasePassword@compose-test-db-host.example:6543/compose-test-db-name?sslmode=require"
        val config = compose(file, env + smtpEnv + ("LOCKSMITH_GOOGLE_CLIENT_SECRET" to "compose-test-google-secret") + ("LOCKSMITH_DATABASE_URL" to databaseUrl))
            .oidc(Oidc()).oidcSigningKey("compose-test-oidc-key").oidcClients("compose-test-oidc-clients").consumerDatabase(testDataSource())
            .databaseMigrationUrl("postgres://compose-test-db-user:compose-test-db-code-password@127.0.0.1/compose-test-db-name")
        val reading = config.read { true } as ConfigReading.On
        val mail = Mail("mail-recipient@acme.example", "Sign in", "compose-test-mail-text")
        val printed = listOf(
            config, config.code, file, LocksmithEnv.read(env + smtpEnv), reading, reading.settings, reading.settings.database.url, reading.settings.mail.transport, mail,
        ).joinToString("\n") { it.toString() }
        for (value in secrets) assertThat(printed).doesNotContain(value)
        assertThat(printed).contains("[redacted]")
        // A value that fails its rule is never in the problem either.
        val refusedSecret = "\u00e9" + secret
        val refusedEmail = "\u00f3wner@acme.example"
        val error = runCatching { compose(env = env + ("LOCKSMITH_SECRET" to refusedSecret) + ("LOCKSMITH_OWNER_EMAIL" to refusedEmail)).onInvalid(OnInvalid.THROW).read() }
            .exceptionOrNull() as LocksmithConfigError
        assertThat(error.message).doesNotContain(refusedSecret).doesNotContain(refusedEmail).contains("LOCKSMITH_SECRET", "LOCKSMITH_OWNER_EMAIL")
    }

    @Test
    fun `database URLs`() {
        fun url(text: String) = on(compose(env = env + ("LOCKSMITH_DATABASE_URL" to text))).settings.database
        val remote = url("postgresql://u:p%40ss@DB.example:6543/app?sslmode=require&channel_binding=require")
        assertThat(remote.url).isEqualTo(DatabaseUrl("db.example", 6543, "app", "u", Redacted("p@ss"), loopback = false, sslmode = "verify-full", channelBinding = "require"))
        assertThat(remote.migrationUrl).isEqualTo(remote.url)
        assertThat(url("postgres://localhost/app").url?.sslmode).isNull()
        assertThat(url("postgres://u:a+b%C3%A9@127.0.0.1/caf%C3%A9").url).isEqualTo(DatabaseUrl("127.0.0.1", 5432, "caf\u00e9", "u", Redacted("a+b\u00e9"), true, null, null))
        assertThat(on(compose().databaseMigrationUrl("postgres://[::1]:5433/app")).settings.database.migrationUrl?.port).isEqualTo(5433)
        // An empty user or password is none, as a WHATWG URL drops it.
        assertThat(url("postgres://@127.0.0.1/db").url).isEqualTo(DatabaseUrl("127.0.0.1", 5432, "db", null, null, true, null, null))
        assertThat(url("postgres://:pw@127.0.0.1/db").url).isEqualTo(DatabaseUrl("127.0.0.1", 5432, "db", null, Redacted("pw"), true, null, null))
        assertThat(url("postgres://u:@127.0.0.1/db").url).isEqualTo(DatabaseUrl("127.0.0.1", 5432, "db", "u", null, true, null, null))
        assertThat(url("postgres://:@127.0.0.1/db").url).isEqualTo(DatabaseUrl("127.0.0.1", 5432, "db", null, null, true, null, null))
        val refused = listOf(
            "postgres://db.example/app", "postgres://db.example/app?sslmode=prefer", "mysql://127.0.0.1/app", "postgres:///app?host=127.0.0.1",
            "postgres://127.0.0.1/app?options=-c", "postgres://127.0.0.1/app?sslmode=disable&sslmode=disable", "postgres://127.0.0.1:70000/app", "not a url",
            "postgres://127.0.0.1/app#x", "postgres://u:%FF@127.0.0.1/app", "postgres://%C3@127.0.0.1/app", "postgres://127.0.0.1/%ED%A0%80",
            "postgres://u:%EF%BF%BD@127.0.0.1/app", "postgres://127.0.0.1/app?sslmode=%FF",
        )
        for (text in refused) assertThat(problems(compose(env = env + ("LOCKSMITH_DATABASE_URL" to text)))).`as`(text).containsExactly("V10" to "LOCKSMITH_DATABASE_URL")
    }

    @Test
    fun `baseURL, allowed hosts, relaxations and hops`() {
        for (text in listOf("http://localhost:3000", "http://app.localhost", "http://127.0.0.1", "http://[::1]:8080/")) on(compose(env = env + ("LOCKSMITH_BASE_URL" to text)))
        for (text in listOf("http://acme.example", "https://acme.example/app", "https://u@acme.example", "https://acme.example?x", "https://acme.example:0443", "ftp://acme.example", "https://acme..example")) {
            assertThat(problems(compose(env = env + ("LOCKSMITH_BASE_URL" to text)))).`as`(text).containsExactly("V10" to "LOCKSMITH_BASE_URL")
        }
        val reading = on(
            compose(
                file(
                    "relax" to mapOf(
                        "extraTrustedOrigins" to listOf("https://B.acme.example/"), "cookieDomain" to "acme.example", "disableBudgets" to listOf("social", "code"),
                        "googleSignUpAnyVerifiedEmail" to true,
                    ),
                ),
                env + ("LOCKSMITH_BASE_URL" to "https://app.acme.example:8443") + ("VERCEL" to "1"),
            ),
        )
        assertThat(reading.settings.network).isEqualTo(LocksmithSettings.Network(listOf("app.acme.example:8443"), null, 1))
        assertThat(reading.settings.relax.extraTrustedOrigins).containsExactly("https://b.acme.example")
        assertThat(reading.relaxations).containsExactly("cookieDomain", "disableBudgets", "extraTrustedOrigins", "googleSignUpAnyVerifiedEmail")
        assertThat(Fingerprint.effective(reading.settings)["relax"]).isEqualTo(
            mapOf(
                "cookieDomain" to "acme.example", "disableBudgets" to listOf("code", "social"), "extraTrustedOrigins" to listOf("https://b.acme.example"),
                "googleSignUpAnyVerifiedEmail" to true,
            ),
        )
        assertThat(problems(compose(file("relax" to mapOf("extraTrustedOrigins" to listOf("http://localhost")))))).containsExactly("V18" to "relax.extraTrustedOrigins")
        assertThat(problems(compose(file("relax" to mapOf("extraTrustedOrigins" to listOf("https://a.example", "https://A.example")))))).containsExactly("V18" to "relax.extraTrustedOrigins")
        assertThat(on(compose().consumerDatabase(testDataSource())).relaxations).containsExactly("consumerDatabase")
    }

    @Test
    fun `cookiePrefix defaults to the slug of siteName`() {
        assertThat(ConfigText.slug("Acme: Sign-in")).isEqualTo("acme-sign-in")
        assertThat(ConfigText.slug("--A--" + "b".repeat(40))).isEqualTo("a-" + "b".repeat(30))
        assertThat(ConfigText.slug("x".repeat(31) + "!y")).isEqualTo("x".repeat(31))
        assertThat(ConfigText.slug("Caf\u00e9 Notes")).isEqualTo("caf-notes")
        assertThat(on(compose(SettingsFile.parse("{\"siteName\":\"Acme's Notes!\"}".toByteArray()))).settings.cookiePrefix).isEqualTo("acme-s-notes")
        assertThat(problems(compose(SettingsFile.parse("{\"siteName\":\"!!!\"}".toByteArray())))).containsExactly("V12" to "cookiePrefix")
        assertThat(on(compose(SettingsFile.parse("{\"siteName\":\"!!!\",\"cookiePrefix\":\"site\"}".toByteArray()))).settings.cookiePrefix).isEqualTo("site")
    }

    @Test
    fun `options json and Kotlin's key table agree`() {
        val options = ContractFiles.json("config/options.json")
        val keys = ConfigKeys.KEYS.associateBy { it.name }
        val listed = options["options"]!!.list
        assertThat(listed.map { it["key"]!!.string }).containsExactlyElementsOf(keys.keys)
        for (option in listed) {
            val key = keys.getValue(option["key"]!!.string)
            assertThat(key.homes.map { it.name.lowercase() }.toSet()).`as`(key.name).isEqualTo(option["homes"]!!.list.map { it.string }.toSet())
            val env = option["env"]?.let { if (it is JsonString) listOf(it.string) else it.list.map { name -> name.string } }.orEmpty()
            assertThat(key.env).`as`(key.name).isEqualTo(env)
            val secretClass = option["secret"]
            assertThat(key.secret).`as`(key.name).isEqualTo(secretClass == JsonBool(true))
            assertThat(key.secretEnv).`as`(key.name).isEqualTo(secretClass?.takeIf { it !is JsonBool }?.list?.map { it.string }.orEmpty())
        }
        assertThat(LocksmithEnv.NAMES).containsAll(keys.values.flatMap { it.env })
        assertThat(options["readers"]!!["kotlin"]!!.list.map { it.string }).containsAll(listOf("V24", "V26", "V27", "V28")).doesNotContain("V17")
    }

    @Test
    fun `budgets are routes json's`() {
        val budgets = ContractFiles.json("routes.json")["budgets"] as JsonObject
        assertThat(Budget.entries.map { it.value }).containsExactlyElementsOf(budgets.fields.keys)
        for (budget in Budget.entries) {
            val limit = plain(budgets.fields.getValue(budget.value)) as Map<*, *>
            assertThat(budget.defaults).isEqualTo(Limit(limit["perMinute"] as Int, limit["perHour"] as Int, limit["perClientPerHour"] as Int))
        }
        val limits = on(compose(file("limits" to mapOf("social" to mapOf("perHour" to 7))))).settings.limits
        assertThat(limits.getValue(Budget.SOCIAL)).isEqualTo(Limit(20, 7, 25))
        assertThat(problems(compose(file("limits" to mapOf("code" to mapOf("perMinute" to 0)))))).containsExactly("V14" to "limits.code.perMinute")
    }
}
