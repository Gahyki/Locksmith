package com.gahyki.locksmith.config

import com.gahyki.locksmith.json.JsonWriter
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

/** Refused inputs for the V-rules' checks, each next to the edge it accepts, with the text each problem gives. */
class ConfigRulesTest {
    private val secret = "rules-test-secret-0123456789-abcdefghijkl"
    private val env = mapOf(
        "LOCKSMITH_BASE_URL" to "https://acme.example",
        "LOCKSMITH_SECRET" to secret,
        "LOCKSMITH_DATABASE_URL" to "postgres://locksmith@127.0.0.1:5432/locksmith",
        "LOCKSMITH_OWNER_EMAIL" to "owner@acme.example",
    )
    private val noOwner = env - "LOCKSMITH_OWNER_EMAIL"
    private val google = mapOf("LOCKSMITH_GOOGLE_CLIENT_ID" to "client", "LOCKSMITH_GOOGLE_CLIENT_SECRET" to "rules-test-google-client-secret")
    private val smtp = env + mapOf(
        "LOCKSMITH_SMTP_HOST" to "127.0.0.1",
        "LOCKSMITH_SMTP_PORT" to "2525",
        "LOCKSMITH_SMTP_USER" to "locksmith",
        "LOCKSMITH_SMTP_PASSWORD" to "rules-test-smtp-password",
        "LOCKSMITH_MAIL_FROM" to "sign-in@acme.example",
    )
    private val bothSignIns = "signIn" to listOf("password", "google")
    private val ipv4Form = "a host ending in a number must be four numbers 0-255 with no leading zero"

    /** The settings file with siteName and `fields`; a dotted name is a key in nested objects. */
    @Suppress("UNCHECKED_CAST")
    private fun file(vararg fields: Pair<String, Any?>): SettingsFile {
        val root = linkedMapOf<String, Any?>("siteName" to "Acme")
        for ((path, value) in fields) {
            val names = path.split('.')
            var at = root
            for (name in names.dropLast(1)) at = at.getOrPut(name) { linkedMapOf<String, Any?>() } as LinkedHashMap<String, Any?>
            at[names.last()] = value
        }
        return SettingsFile.parse(JsonWriter.write(root))
    }

    private fun compose(file: SettingsFile = file(), env: Map<String, String> = this.env) = LocksmithConfig.compose(file, LocksmithEnv.read(env))

    /** The SMTP adapter is taken as present, as in cases.json. */
    private fun on(config: LocksmithConfig): ConfigReading.On = config.read { true }.let { reading ->
        assertThat(reading).`as`(reading.toString()).isInstanceOf(ConfigReading.On::class.java)
        reading as ConfigReading.On
    }

    private fun problems(config: LocksmithConfig): List<Pair<String?, String>> = config.read { true }.let { reading ->
        assertThat(reading).`as`(reading.toString()).isInstanceOf(ConfigReading.Off::class.java)
        (reading as ConfigReading.Off).problems.map { it.rule to it.text }
    }

    private fun rules(config: LocksmithConfig): List<String?> = problems(config).map { it.first }

    @Test
    fun `no list holds a value twice, in the file or the env`() {
        val twice = listOf(
            file("signIn" to listOf("password", "password")) to ("V1" to "signIn: holds a value twice"),
            file("signUp" to listOf("invite", "invite")) to ("V1" to "signUp: holds a value twice"),
            file("network.allowedHosts" to listOf("acme.example", "acme.example")) to ("V10" to "network.allowedHosts: holds a value twice"),
            file("relax.disableBudgets" to listOf("code", "code")) to ("V18" to "relax.disableBudgets: holds a value twice"),
            file("relax.extraTrustedOrigins" to listOf("https://b.acme.example", "https://b.acme.example")) to ("V18" to "relax.extraTrustedOrigins: holds a value twice"),
        )
        for ((file, problem) in twice) assertThat(problems(compose(file))).`as`(problem.second).containsExactly(problem)
        assertThat(problems(compose(env = env + ("LOCKSMITH_ALLOWED_HOSTS" to "acme.example,acme.example"))))
            .containsExactly("V10" to "LOCKSMITH_ALLOWED_HOSTS: holds a value twice")
        assertThat(on(compose(env = env + ("LOCKSMITH_ALLOWED_HOSTS" to "acme.example,b.acme.example"))).settings.network.allowedHosts)
            .containsExactly("acme.example", "b.acme.example")
        assertThat(on(compose(file("relax.disableBudgets" to listOf("code", "social")))).settings.relax.disableBudgets).containsExactlyInAnyOrder(Budget.CODE, Budget.SOCIAL)
    }

    @Test
    fun `V2 password sign-up needs password sign-in`() {
        assertThat(problems(compose(file("signIn" to listOf("google"), "signUp" to listOf("password")), env + google).mailer(NoMail)))
            .containsExactly("V2" to "signUp: password sign-up needs password sign-in")
    }

    @Test
    fun `V4 Google sign-in needs both values, a google part needs Google sign-in, and the client secret is its own`() {
        val needsBoth = "V4" to "google: Google sign-in needs google.clientId and google.clientSecret"
        assertThat(problems(compose(file(bothSignIns)))).containsExactly(needsBoth)
        assertThat(problems(compose(file(bothSignIns), env + ("LOCKSMITH_GOOGLE_CLIENT_ID" to "client")))).containsExactly(needsBoth)
        assertThat(problems(compose(file(bothSignIns, "google.clientId" to ""), env + ("LOCKSMITH_GOOGLE_CLIENT_SECRET" to "x")))).containsExactly(needsBoth)
        val unused = "V4" to "google: is given while signIn has no google"
        assertThat(problems(compose(env = env + ("LOCKSMITH_GOOGLE_CLIENT_SECRET" to "x")))).containsExactly(unused)
        assertThat(problems(compose(env = env + ("LOCKSMITH_GOOGLE_CLIENT_ID" to "x")))).containsExactly(unused)
        assertThat(problems(compose(file("google.hostedDomain" to "acme.example")))).containsExactly(unused)
        assertThat(problems(compose(file(bothSignIns), env + google + ("LOCKSMITH_GOOGLE_CLIENT_SECRET" to secret))))
            .containsExactly("V4" to "google.clientSecret: must differ from secret")
        assertThat(problems(compose(file(bothSignIns), env + google + ("LOCKSMITH_GOOGLE_CLIENT_ID" to "x".repeat(257)))))
            .containsExactly("V4" to "LOCKSMITH_GOOGLE_CLIENT_ID: must be at most 256 characters")
        on(compose(file(bothSignIns), env + google + ("LOCKSMITH_GOOGLE_CLIENT_ID" to "x".repeat(256))))
        val fromCode = on(compose(file(bothSignIns), env + ("LOCKSMITH_GOOGLE_CLIENT_ID" to "client")).googleClientSecret("rules-test-google-client-secret"))
        assertThat(fromCode.settings.google?.clientSecret?.reveal()).isEqualTo("rules-test-google-client-secret")
    }

    @Test
    fun `V5 google link is a boolean`() {
        assertThat(problems(compose(file(bothSignIns, "google.link" to "yes"), env + google))).containsExactly("V5" to "google.link: must be true or false")
    }

    @Test
    fun `V8 roles, signUpRole and invites`() {
        val signUpRole = "V8" to "signUpRole: must be a listed role that isn't the owner role"
        assertThat(problems(compose(file("signUpRole" to "owner")))).containsExactly(signUpRole)
        assertThat(problems(compose(file("signUpRole" to "admin")))).containsExactly(signUpRole)
        assertThat(on(compose(file("signUpRole" to "member"))).settings.signUpRole).isEqualTo("member")
        assertThat(problems(compose(file("roles" to listOf("owner"))))).containsExactly("V8" to "roles: invites need a role that isn't the owner role")
        on(compose(file("roles" to listOf("owner"), "signUp" to emptyList<String>())))
        // With the owner role alone, V20 sees the owner admitted, so only V8 refuses open Google sign-up.
        val noRole = "V8" to "signUpRole: no role can take open sign-up"
        assertThat(problems(compose(file("roles" to listOf("owner"), "signUp" to listOf("password"))).mailer(NoMail))).containsExactly(noRole)
        assertThat(problems(compose(file("signIn" to listOf("google"), "signUp" to listOf("google"), "roles" to listOf("owner")), env + google))).containsExactly(noRole)
        assertThat(on(compose(file("signIn" to listOf("google"), "signUp" to listOf("google"), "roles" to listOf("member", "owner")), env + google)).settings.signUpRole)
            .isEqualTo("member")
        assertThat(problems(compose(file("roles" to listOf("member", "member")), noOwner))).containsExactly("V8" to "roles: holds a name twice")
        assertThat(problems(compose(file("roles" to listOf("Member")), noOwner))).containsExactly("V8" to "roles[0].name: must match ^[a-z][a-z0-9_-]{0,31}$")
        assertThat(problems(compose(file("roles" to listOf("m".repeat(33))), noOwner))).containsExactly("V8" to "roles[0].name: must match ^[a-z][a-z0-9_-]{0,31}$")
        on(compose(file("roles" to listOf("m".repeat(32))), noOwner))
        for (roles in listOf(emptyList<String>(), "member")) {
            assertThat(problems(compose(file("roles" to roles), noOwner))).`as`("%s", roles).containsExactly("V8" to "roles: must be a list of at least one role")
        }
        assertThat(problems(compose(file("roles" to listOf(1)), noOwner))).containsExactly("V8" to "roles[0]: must be a name or {name, label, alerts}")
        assertThat(problems(compose(file("roles" to listOf(mapOf("name" to "member", "alerts" to "yes"))), noOwner)))
            .containsExactly("V8" to "roles[0].alerts: must be true or false")
        assertThat(on(compose(file("roles" to listOf(mapOf("name" to "member", "alerts" to true))), noOwner)).settings.roles)
            .containsExactly(LocksmithSettings.Role("member", "Member", true))
    }

    @Test
    fun `V10 baseURL, allowed hosts, the secret and the SMTP env`() {
        assertThat(problems(compose(env = env + ("LOCKSMITH_BASE_URL" to "https://acme.example:65536"))))
            .containsExactly("V10" to "LOCKSMITH_BASE_URL: must be an https origin, or http on loopback, and $ipv4Form")
        assertThat(on(compose(env = env + ("LOCKSMITH_BASE_URL" to "https://acme.example:65535"))).settings.baseURL).isEqualTo("https://acme.example:65535")
        assertThat(problems(compose(env = env + ("LOCKSMITH_SECRET" to "\u007f" + secret))))
            .containsExactly("V10" to "LOCKSMITH_SECRET: must be 32 or more printable ASCII characters, not Better Auth's example")

        fun hosts(vararg names: String) = compose(file("network.allowedHosts" to names.toList()))
        assertThat(problems(hosts("acme.example:65536"))).containsExactly("V10" to "network.allowedHosts: must be lowercase host or host:port names")
        assertThat(on(hosts("acme.example:65535")).settings.network.allowedHosts).containsExactly("acme.example:65535")
        assertThat(problems(hosts())).containsExactly("V10" to "network.allowedHosts: must name a host")
        assertThat(problems(hosts("acme.example", "\ufffd.example"))).containsExactly("V10" to "network.allowedHosts: holds U+FFFD or an unpaired surrogate")
        assertThat(problems(compose(env = env + ("LOCKSMITH_ALLOWED_HOSTS" to "acme.example,"))))
            .containsExactly("V10" to "LOCKSMITH_ALLOWED_HOSTS: must be lowercase host or host:port names")

        assertThat(problems(compose(env = smtp + ("LOCKSMITH_MAIL_FROM" to "sign-in")))).containsExactly("V10" to "LOCKSMITH_MAIL_FROM: must pass the new-email rule")
        for (name in listOf("LOCKSMITH_SMTP_HOST", "LOCKSMITH_SMTP_USER", "LOCKSMITH_SMTP_PASSWORD")) {
            for (value in listOf("x\ufffd", "x\ud800")) {
                assertThat(problems(compose(env = smtp + (name to value)))).`as`(name).containsExactly("V10" to "$name: holds U+FFFD or an unpaired surrogate")
            }
        }
        for (port in listOf("0", "65536")) {
            assertThat(problems(compose(env = smtp + ("LOCKSMITH_SMTP_PORT" to port)))).containsExactly("V14" to "LOCKSMITH_SMTP_PORT: must be a port from 1 to 65535")
        }
        fun secure(text: String?): Boolean? {
            val transport = on(compose(env = smtp + listOfNotNull(text?.let { "LOCKSMITH_SMTP_SECURE" to it }))).settings.mail.transport
            return (transport as LocksmithSettings.MailTransport.Smtp).secure
        }
        assertThat(listOf("true", "false", null).map(::secure)).containsExactly(true, false, null)
    }

    @Test
    fun `V12 role labels, cookiePrefix, siteName and the issuer`() {
        fun label(text: String) = compose(file("roles" to listOf(mapOf("name" to "member", "label" to text), "owner")))
        for (text in listOf("", "x".repeat(65), "Memb\u00e9r", "Member\u007f")) {
            assertThat(problems(label(text))).`as`(text).containsExactly("V12" to "roles[0].label: must be 1-64 printable ASCII characters")
        }
        assertThat(on(label("x".repeat(64))).settings.roles.first().label).isEqualTo("x".repeat(64))
        for (prefix in listOf("Site", "-site", "s".repeat(33))) {
            assertThat(problems(compose(file("cookiePrefix" to prefix)))).`as`(prefix).containsExactly("V12" to "cookiePrefix: must match ^[a-z0-9][a-z0-9-]{0,31}$")
        }
        assertThat(on(compose(file("cookiePrefix" to "s".repeat(32)))).settings.cookiePrefix).isEqualTo("s".repeat(32))
        val siteNameRule = "V12" to "siteName: must be 1-64 printable ASCII characters, without ':'"
        assertThat(problems(compose(file("siteName" to "Acme\u007f")))).containsExactly(siteNameRule)
        assertThat(problems(compose(file("siteName" to "x".repeat(65))))).containsExactly(siteNameRule)
        assertThat(problems(compose().twoFactor(Totp(issuer = "Acme\u007f")))).containsExactly("V12" to "twoFactor.totp.issuer: must be 1-64 printable ASCII characters, without ':'")
    }

    @Test
    fun `V13 basePath and the pages`() {
        assertThat(problems(compose(file("pages.afterSignIn" to "/api/auth/x")))).containsExactly("V13" to "pages.afterSignIn: must not be within basePath")
        assertThat(problems(compose(file("pages.signIn" to "/api/auth")))).containsExactly("V13" to "pages.signIn: must not be within basePath")
        on(compose(file("pages.afterSignIn" to "/api/authx")))
        val pageRule = "must match ^/[A-Za-z0-9/_.~-]*$ without //"
        assertThat(problems(compose(file("pages.signIn" to "/a//b")))).containsExactly("V13" to "pages.signIn: $pageRule")
        assertThat(problems(compose(file("pages.afterSignIn" to "done")))).containsExactly("V13" to "pages.afterSignIn: $pageRule")
        assertThat(problems(compose(file("pages.afterSignIn" to "/sign-in")))).containsExactly("V13" to "pages.afterSignIn: must differ from pages.signIn")
        val longest = "/" + "a".repeat(63)
        assertThat(on(compose(file("basePath" to longest))).settings.basePath).isEqualTo(longest)
        assertThat(problems(compose(file("basePath" to longest + "a")))).containsExactly("V13" to "basePath: must match ^(/[a-z0-9-]+)+$, at most 64 characters")
    }

    @Test
    fun `V14 and V18 ranges, at both ends`() {
        val ranges = listOf(
            Triple("database.poolMax", 1, 20), Triple("selfInviteMinutes", 5, 1440), Triple("invites.days", 1, 7), Triple("invites.wrongCodes", 1, 5),
            Triple("network.trustProxyHops", 0, 10), Triple("password.minLength", 12, 128), Triple("password.maxLength", 12, 128),
            Triple("limits.signIn.perMinute", 1, 999_999_999), Triple("relax.sessionMaxAgeSeconds", 300, 2_592_000), Triple("relax.passwordMinLength", 8, 128),
        )
        for ((key, min, max) in ranges) {
            val rule = if (key.startsWith("relax.")) "V18" else "V14"
            for (value in listOf(min, max)) on(compose(file(key to value)))
            for (value in listOf(min - 1, max + 1).filter { it in 0..999_999_999 }) {
                assertThat(problems(compose(file(key to value)))).`as`("%s %d", key, value).containsExactly(rule to "$key: must be from $min to $max")
            }
        }
        assertThat(problems(compose(env = env + ("LOCKSMITH_TRUST_PROXY_HOPS" to "11")))).containsExactly("V14" to "LOCKSMITH_TRUST_PROXY_HOPS: must be from 0 to 10")
        assertThat(problems(compose(file("relax.passwordMinLength" to 100, "password.maxLength" to 90))))
            .containsExactly("V14" to "password.maxLength: must not be below the password minimum")
    }

    @Test
    fun `a baseURL or trusted origin host that ends in a number only as four numbers 0-255`() {
        fun base(url: String) = compose(env = env + ("LOCKSMITH_BASE_URL" to url))
        for (host in listOf("10.0.0.1", "0.0.0.0", "192.168.100.250", "255.255.255.255", "1.a", "a.0xg", "app.acme.web3")) {
            assertThat(on(base("https://$host")).settings.baseURL).`as`(host).isEqualTo("https://$host")
        }
        assertThat(on(base("http://[::1]:3000")).settings.baseURL).isEqualTo("http://[::1]:3000")
        val written = listOf(
            "127.1", "2130706433", "0177.0.0.1", "010.0.0.1", "10.0x1", "10.0X1", "0x7f.0.0.1", "10.0.0.01", "256.0.0.1", "999.1.1.1",
            "1.2.3", "a.1", "a.0x", "a.1.2.3.4", "1.2.3.4.5",
        )
        for (host in written) {
            assertThat(problems(base("https://$host"))).`as`(host)
                .containsExactly("V10" to "LOCKSMITH_BASE_URL: must be an https origin, or http on loopback, and $ipv4Form")
        }
        fun origins(vararg origins: String) = compose(file("relax.extraTrustedOrigins" to origins.toList()))
        assertThat(on(origins("https://10.0.0.1")).settings.relax.extraTrustedOrigins).containsExactly("https://10.0.0.1")
        for (origin in listOf("https://1.2.3", "https://127.1")) {
            assertThat(problems(origins(origin))).`as`(origin).containsExactly("V18" to "relax.extraTrustedOrigins: must be https origins, and $ipv4Form")
        }
    }

    @Test
    fun `auto hops are 0, or 1 when VERCEL is set`() {
        assertThat(on(compose()).settings.network).isEqualTo(LocksmithSettings.Network(listOf("acme.example"), null, 0))
        assertThat(on(compose(env = env + ("LOCKSMITH_TRUST_PROXY_HOPS" to "auto"))).settings.network.hops).isEqualTo(0)
        assertThat(on(compose(env = env + ("LOCKSMITH_TRUST_PROXY_HOPS" to "auto") + ("VERCEL" to "1"))).settings.network.hops).isEqualTo(1)
        assertThat(on(compose(file("network.trustProxyHops" to 0), env + ("VERCEL" to "1"))).settings.network.hops).isEqualTo(0)
    }

    @Test
    fun `V18 relaxations`() {
        assertThat(problems(compose(file("relax.googleSignUpAnyVerifiedEmail" to "yes"))))
            .containsExactly("V18" to "relax.googleSignUpAnyVerifiedEmail: must be true or false")
        fun cookieDomain(domain: String, baseURL: String = "https://app.acme.example") = compose(file("relax.cookieDomain" to domain), env + ("LOCKSMITH_BASE_URL" to baseURL))
        for (domain in listOf("acme.example", "app.acme.example")) on(cookieDomain(domain))
        on(cookieDomain("acme.web3", "https://app.acme.web3"))
        for (domain in listOf("cme.example", "pp.acme.example")) {
            assertThat(problems(cookieDomain(domain))).`as`(domain).containsExactly("V18" to "relax.cookieDomain: must be baseURL's host or a parent of it")
        }
        // RFC 6265 domain-match: an IP address has no parent, and a cookie Domain can't name an IPv6 one.
        for (baseURL in listOf("http://127.0.0.1:3000", "https://10.0.0.1")) {
            val host = baseURL.substringAfter("//").substringBefore(':')
            on(cookieDomain(host, baseURL))
            for (domain in listOf("0.0.1", "1")) {
                assertThat(problems(cookieDomain(domain, baseURL))).`as`("%s on %s", domain, baseURL)
                    .containsExactly("V18" to "relax.cookieDomain: must be baseURL's host itself: an IP address has no parent")
            }
        }
        assertThat(problems(cookieDomain("localhost", "http://[::1]:3000")))
            .containsExactly("V18" to "relax.cookieDomain: baseURL's host is an IPv6 address, which a cookie Domain can't name: leave cookieDomain out")
        val hostName = "V18" to "relax.cookieDomain: must be a lowercase host name: no port, no IPv6 address"
        assertThat(problems(cookieDomain("[::1]", "http://[::1]:3000"))).containsExactly(hostName)
        assertThat(problems(cookieDomain("app.acme.example:443"))).containsExactly(hostName)
        // The host name rule doesn't need baseURL.
        assertThat(problems(cookieDomain("acme.example:443", "https://127.1"))).containsExactly(
            "V10" to "LOCKSMITH_BASE_URL: must be an https origin, or http on loopback, and $ipv4Form", hostName,
        )
        assertThat(problems(compose(file("relax.passwordMinLength" to 10, "password.minLength" to 12))))
            .containsExactly("V18" to "relax.passwordMinLength: can't be given next to password.minLength")
    }

    @Test
    fun `V19 copy keys, and a notifyAccount that isn't a boolean`() {
        assertThat(problems(compose(file("copy" to mapOf("inviteSubject" to "x"))))).containsExactly("V19" to "copy.inviteSubject: isn't a copy key")
        assertThat(problems(compose(file("copy" to "x")))).containsExactly("V19" to "copy: must be an object")
        on(compose(file("copy" to emptyMap<String, String>())))
        assertThat(problems(compose(file("mail.notifyAccount" to "yes")))).containsExactly("V19" to "mail.notifyAccount: must be true or false")
        assertThat(on(compose(file("mail.notifyAccount" to false))).settings.mail.notifyAccount).isFalse()
    }

    @Test
    fun `V15 the hosted domain is a lowercase domain`() {
        fun hostedDomain(domain: String) = compose(file(bothSignIns, "google.hostedDomain" to domain), env + google)
        for (domain in listOf("", "acme", "-acme.example", "acme.example ", "Acme.example")) {
            assertThat(problems(hostedDomain(domain))).`as`("'%s'", domain).containsExactly("V15" to "google.hostedDomain: must be a lowercase domain")
        }
        for (domain in listOf("acme.example", "a-b.acme.example")) assertThat(on(hostedDomain(domain)).settings.google?.hostedDomain).isEqualTo(domain)
    }

    @Test
    fun `V16 and V20 still run next to another key's problem`() {
        val ghost = Totp(requiredFor = setOf("ghost"), setup = TotpSetup.AT_SIGN_IN)
        assertThat(rules(compose().twoFactor(Totp(requiredFor = setOf("ghost"), setup = TotpSetup.AT_SIGN_IN, issuer = "a:b")))).containsExactly("V25", "V12", "V16")
        // V16 reads only the roles and the module, so another key that fails doesn't hide it.
        val failing = listOf(
            compose(file("signIn" to emptyList<String>())) to "V1", compose(file("signUp" to listOf("x"))) to "V1", compose(file("signUpRole" to 5)) to "V8",
            compose(file(bothSignIns, "google.link" to "yes"), env + google) to "V5", compose(env = env + ("LOCKSMITH_OWNER_EMAIL" to "owner")) to "V9",
        )
        for ((config, rule) in failing) assertThat(rules(config.twoFactor(ghost))).`as`(rule).containsExactly(rule, "V25", "V16")
        val noRoleForGoogle = compose(file(bothSignIns, "signUp" to emptyList<String>()), env + google)
        assertThat(problems(noRoleForGoogle)).containsExactly("V20" to "signIn: Google sign-in has no role to admit and linking is off")
        assertThat(rules(noRoleForGoogle.twoFactor(Totp(issuer = "a:b")))).containsExactly("V12", "V20")
        assertThat(rules(compose(file(bothSignIns, "signUp" to emptyList<String>()), env + google + ("LOCKSMITH_OWNER_EMAIL" to "owner")))).containsExactly("V9", "V20")
        // V20 reads whether an owner is given: a Google-only site admits its owner, even while owner.email fails V9.
        val googleOnly = file("signIn" to listOf("google"), "signUp" to emptyList<String>())
        on(compose(googleOnly, env + google))
        assertThat(rules(compose(googleOnly, env + google + ("LOCKSMITH_OWNER_EMAIL" to "owner")))).containsExactly("V9")
        assertThat(rules(compose(googleOnly, noOwner + google))).containsExactly("V7", "V20")
    }

    @Test
    fun `V23 for each key two parts can give`() {
        val twoParts = "is given in two parts with different values"
        val other = "postgres://other@127.0.0.1:5432/locksmith"
        assertThat(problems(compose().databaseUrl(other))).containsExactly("V23" to "database.url: $twoParts")
        assertThat(problems(compose(env = env + ("LOCKSMITH_DATABASE_URL_UNPOOLED" to other)).databaseMigrationUrl("postgres://x@127.0.0.1/y")))
            .containsExactly("V23" to "database.migrationUrl: $twoParts")
        // Each part's rule reads the URL, so another spelling of the same URL is the same value.
        on(compose(env = env + ("LOCKSMITH_DATABASE_URL" to "postgres://u@db.example/db?sslmode=require")).databaseUrl("postgresql://u@DB.example:5432/db?sslmode=verify-full"))
        on(compose(env = env + ("LOCKSMITH_DATABASE_URL" to "postgres://@127.0.0.1/db")).databaseUrl("postgres://127.0.0.1/db"))
        on(compose(env = env + ("LOCKSMITH_DATABASE_URL" to "postgres://u:@127.0.0.1/db")).databaseUrl("postgres://u@127.0.0.1/db"))
        on(compose(env = env + ("LOCKSMITH_DATABASE_URL" to "postgres://:@127.0.0.1/db")).databaseUrl("postgres://127.0.0.1/db"))
        assertThat(problems(compose().baseURL("https://other.example"))).containsExactly("V23" to "baseURL: $twoParts")
        val googleSite = file(bothSignIns, "google.clientId" to "client")
        on(compose(googleSite, env + google))
        assertThat(problems(compose(googleSite, env + google + ("LOCKSMITH_GOOGLE_CLIENT_ID" to "other")))).containsExactly("V23" to "google.clientId: $twoParts")
        assertThat(problems(compose(file(bothSignIns), env + google).googleClientSecret("another-google-client-secret")))
            .containsExactly("V23" to "google.clientSecret: $twoParts")
        on(compose(file("alerts.to" to "Alerts@acme.example"), env + ("LOCKSMITH_ALERT_TO" to "alerts@ACME.example")).mailer(NoMail))
        assertThat(problems(compose(file("alerts.to" to "alerts@acme.example"), env + ("LOCKSMITH_ALERT_TO" to "other@acme.example")).mailer(NoMail)))
            .containsExactly("V23" to "alerts.to: $twoParts")
        for ((given, text) in listOf(1 to "2", "auto" to "0")) {
            assertThat(problems(compose(file("network.trustProxyHops" to given), env + ("LOCKSMITH_TRUST_PROXY_HOPS" to text))))
                .`as`("%s and %s", given, text).containsExactly("V23" to "network.trustProxyHops: $twoParts")
        }
        val oidc = file("oidc" to emptyMap<String, Any>())
        assertThat(problems(compose(oidc, env + ("LOCKSMITH_OIDC_SIGNING_KEY" to "key")).oidc(Oidc()).oidcSigningKey("another key")))
            .containsExactly("V23" to "oidc.signingKey: $twoParts")
        assertThat(problems(compose(oidc, env + ("LOCKSMITH_OIDC_CLIENTS" to "[]")).oidc(Oidc()).oidcClients("[{}]"))).containsExactly("V23" to "oidc.clients: $twoParts")
    }

    @Test
    fun `V26 oidc basePath and the pages`() {
        val block = "oidc" to emptyMap<String, Any>()
        assertThat(problems(compose(file(block, "pages.afterSignIn" to "/api/oauth2/done")).oidc(Oidc()))).containsExactly("V26" to "oidc.basePath: overlaps pages.afterSignIn")
        assertThat(problems(compose(file(block, "pages.signIn" to "/api/oauth2")).oidc(Oidc()))).containsExactly("V26" to "oidc.basePath: overlaps pages.signIn")
        assertThat(problems(compose(file(block, "basePath" to "/api")).oidc(Oidc()))).containsExactly("V26" to "oidc.basePath: overlaps basePath")
    }
}
