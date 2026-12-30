package com.gahyki.locksmith.validation

import com.gahyki.locksmith.json.StrictJson
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

class ValidationTest {
    private val accountAccepted = listOf(
        "owner@example.com", "a.b@c.example", "o'brien+tag@mail.example.org", "x_y-z@sub-domain.example.org", "1@2.example",
        "x@a.bc", "a@${"b".repeat(70)}.com", "a@b-.com", "a@b.example",
    )
    private val accountRefused = listOf(
        "jos\u00e9@example.com", "friend@example.c", "a!b@example.com", "not an email", "a..b@example.com", ".a@example.com",
        "a@example.com\n", " a@example.com", "a@-b.com", "a@b.c1", "a@b", "@b.com", "x,y@a.bc", "<x>@a.bc",
    )

    @Test
    fun `the account email rule is zod's`() {
        for (email in accountAccepted) assertThat(Email.isAccountEmail(email)).`as`(email).isTrue()
        for (email in accountRefused) assertThat(Email.isAccountEmail(email)).`as`(email).isFalse()
    }

    @Test
    fun `the hand-written account rule agrees with zod's pattern`() {
        // zod 4.6.7's z.email() pattern.
        val zod = Regex("(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}")
        val alphabet = "aZ09_'+-.@!e\u00e9 "
        val random = java.util.Random(7)
        repeat(300_000) {
            val text = String(CharArray(1 + random.nextInt(11)) { alphabet[random.nextInt(alphabet.length)] })
            assertThat(Email.isAccountEmail(text)).`as`(text).isEqualTo(zod.matches(text))
        }
        for (email in accountAccepted + accountRefused) assertThat(Email.isAccountEmail(email)).`as`(email).isEqualTo(zod.matches(email))
    }

    @Test
    fun `the new email rule adds caps and label rules to zod's`() {
        for (email in listOf("owner@example.com", "o'brien+tag@mail.example.org", "a@b-c.example", "x@a.bc")) {
            assertThat(Email.isNewEmail(email)).`as`(email).isTrue()
        }
        val refused = listOf(
            "x,y@a.bc", "<x>@a.bc", "a@b-.com", "a@${"b".repeat(64)}.com", "${"a".repeat(65)}@example.com",
            "a@example.c0m", "a@example.${"c".repeat(64)}", "${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.com",
        )
        for (email in refused) assertThat(Email.isNewEmail(email)).`as`(email).isFalse()
        // An account zod lets in, with a 70-character label, keeps signing in under the account rule.
        assertThat(Email.isAccountEmail("a@${"b".repeat(70)}.com")).isTrue()
        assertThat(Email.isNewEmail("a@${"b".repeat(70)}.com")).isFalse()
        assertThat(Email.isAccountEmail("a@b-.com")).isTrue()
    }

    @Test
    fun `both email rules stay linear on crafted input`() {
        val crafted = listOf(
            "a".repeat(9000), "a.".repeat(4500), "a@" + "a.".repeat(4500), "a@" + "a".repeat(9000), "a@" + "a-".repeat(4500),
            "a".repeat(4500) + "@" + "a".repeat(4500) + "!", "'+".repeat(4500) + "@", "a@b." + "a".repeat(9000) + "1",
        )
        for (rule in listOf(Email::isAccountEmail, Email::isNewEmail)) {
            for (text in crafted) assertThat(rule(text)).`as`("${text.take(12)}\u2026 ${text.length}").isFalse()
            for (text in crafted) {
                // The best of five runs, so a pause on a busy machine isn't counted.
                val ms = (1..5).minOf {
                    val start = System.nanoTime()
                    check(!rule(text))
                    (System.nanoTime() - start) / 1_000_000.0
                }
                assertThat(ms).`as`("${text.take(12)}\u2026 ${text.length}").isLessThan(10.0)
            }
        }
    }

    @Test
    fun `a new password refuses unpaired surrogates, controls and U+FFFD`() {
        assertThat(Passwords.isAcceptableNew("correct horse battery staple \u00fc 🪐")).isTrue()
        for (bad in listOf("a\ud800bcdefghijkl", "a\udc00bcdefghijkl", "abcdefghijkl\u0000", "abc\tdefghijkl", "abcdefghijkl\u007f", "abc\u0085defghijkl", "abcdefghijkl\ufffd")) {
            assertThat(Passwords.isAcceptableNew(bad)).`as`(bad).isFalse()
        }
    }

    @Test
    fun `the backup-code compare visits every code`() {
        val codes = List(10) { "code$it-xxxxx" }
        var compared = 0
        val spy = { a: String, b: String -> compared++; ConstantTime.equals(a, b) }
        assertThat(ConstantTime.contains(codes, codes[0], spy)).isTrue()
        assertThat(compared).isEqualTo(10)
        compared = 0
        assertThat(ConstantTime.contains(codes, "nope", spy)).isFalse()
        assertThat(compared).isEqualTo(10)
    }

    @Test
    fun `patterns match the whole input with ASCII digits only`() {
        assertThat(Patterns.TOTP_CODE.matches("012345")).isTrue()
        for (bad in listOf("12345", "1234567", " 123456", "123456\n", "\u0661\u0662\u0663\u0664\u0665\u0666", "12345\uff16")) {
            assertThat(Patterns.TOTP_CODE.matches(bad)).`as`(bad).isFalse()
        }
        assertThat(Patterns.BACKUP_CODE.matches("abcde-12345")).isTrue()
        assertThat(Patterns.BACKUP_CODE.matches("not-a-backup-code")).isFalse()
        assertThat(Patterns.INVITE_TOKEN.matches("A".repeat(32))).isTrue()
        assertThat(Patterns.INVITE_TOKEN.matches("A".repeat(31) + "-")).isFalse()
    }

    @Test
    fun `schemas refuse unknown keys without naming them and say what zod says`() {
        val schema = ObjectSchema.of {
            string("token", pattern = Patterns.INVITE_TOKEN)
            string("code", pattern = Patterns.TOTP_CODE)
        }
        fun message(json: String) = (schema.validate(StrictJson.parse(json)) as ObjectSchema.Result.Invalid).message
        assertThat(message("""{"code":123456}""")).isEqualTo(
            "[body.token] Invalid input: expected string, received undefined; [body.code] Invalid input: expected string, received number",
        )
        assertThat(message("""{"token":"x","code":"123456"}""")).isEqualTo("[body.token] Invalid string: must match pattern /^[A-Za-z0-9]{32}$/")
        assertThat(message("""{"token":"${"a".repeat(32)}","code":"123456","rememberMe":false}""")).isEqualTo("[body] Unrecognized key")
        assertThat(message("[]")).isEqualTo("[body] Invalid input: expected object, received array")
        assertThat(schema.validate(StrictJson.parse("""{"token":"${"a".repeat(32)}","code":"123456"}"""))).isInstanceOf(ObjectSchema.Result.Valid::class.java)
        val capped = ObjectSchema.of { string("password", maxLength = 128) }
        assertThat((capped.validate(StrictJson.parse("""{"password":"${"x".repeat(129)}"}""")) as ObjectSchema.Result.Invalid).message)
            .isEqualTo("[body.password] Too big: expected string to have <=128 characters")
        val secret = "s3cret-value"
        assertThat(message("""{"token":"$secret","code":"$secret"}""")).doesNotContain(secret)
    }

    @Test
    fun `trim is JavaScript's`() {
        assertThat("\ufeff\u00a0 x \u2028\u3000".jsTrim()).isEqualTo("x")
        assertThat("\u001cx".jsTrim()).isEqualTo("\u001cx")
        for (space in listOf("\r\n", "\r", "\u000b", "\u000c", "\u1680", "\u2000", "\u2007", "\u200a", "\u2028", "\u2029", "\u205f", "\u3000", "\ufeff", "\u00a0 \t\n")) {
            assertThat("${space}Bo${space}b$space".jsTrim()).`as`("trim around and inside %s", space).isEqualTo("Bo${space}b")
        }
        for (other in listOf("\u0085", "\u180e", "\u200b", "\u001c")) {
            assertThat("${other}Bob$other".jsTrim()).`as`("trim around %s", other).isEqualTo("${other}Bob$other")
        }
    }

    @Test
    fun `IP literals are read strictly`() {
        for (good in listOf("0.0.0.0", "10.0.0.1", "255.255.255.255", "198.51.100.7")) assertThat(IpText.isV4(good)).`as`(good).isTrue()
        for (bad in listOf("01.2.3.4", "256.1.1.1", "1.2.3", "1.2.3.4.5", "1.2.3.4:80", " 1.2.3.4", "1.2.3.\u0664", "")) {
            assertThat(IpText.isV4(bad)).`as`(bad).isFalse()
        }
        assertThat(IpText.isLoopbackV4("127.0.0.1")).isTrue()
        assertThat(IpText.isLoopbackV4("128.0.0.1")).isFalse()
        assertThat(IpText.v6Groups("2001:DB8::1")).containsExactly(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1)
        assertThat(IpText.v6Groups("::")).containsExactly(0, 0, 0, 0, 0, 0, 0, 0)
        assertThat(IpText.v6Groups("::ffff:192.0.2.1")).containsExactly(0, 0, 0, 0, 0, 0xffff, 0xc000, 0x201)
        assertThat(IpText.v6Groups("1:2:3:4:5:6:7:8")).containsExactly(1, 2, 3, 4, 5, 6, 7, 8)
        for (bad in listOf("1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1::2::3", "1:2:3:4:5:6:7::8", "12345::", "[::1]", "fe80::1%eth0", "::ffff:01.2.3.4", "1.2.3.4")) {
            assertThat(IpText.v6Groups(bad)).`as`(bad).isNull()
        }
        assertThat(IpText.isLiteral("::1")).isTrue()
        assertThat(IpText.isLiteral("example.com")).isFalse()
    }
}
