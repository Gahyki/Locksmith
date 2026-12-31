package com.gahyki.locksmith.validation

import com.gahyki.locksmith.json.StrictJson
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test

class ValidationTest {
    private val accountAccepted = listOf(
        "owner@example.com", "a.b@c.example", "o'brien+tag@mail.example.org", "x_y-z@sub-domain.example.org", "1@2.example",
        "x@a.bc", "a@${"b".repeat(70)}.com", "a@b-.com", "a@b.example",
    )
    private val accountRefused = listOf(
        "jos\u00e9@example.com", "friend@example.c", "a!b@example.com", "not an email", "a..b@example.com", ".a@example.com",
        "a@example.com\n", " a@example.com", "a@-b.com", "a@b.c1", "a@b", "@b.com", "x,y@a.bc", "<x>@a.bc", "a'@example.com",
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
        // At each cap: a 64-character local part, 63-character labels and, with a 57-character label, 254 characters in all.
        fun atCaps(label: Int) = "${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(label)}.com"
        val longest = atCaps(57)
        assertThat(longest).hasSize(254)
        for (email in listOf("owner@example.com", "o'brien+tag@mail.example.org", "a@b-c.example", "x@a.bc", longest, "a@example.${"c".repeat(63)}")) {
            assertThat(Email.isNewEmail(email)).`as`(email).isTrue()
        }
        val refused = listOf(
            "x,y@a.bc", "<x>@a.bc", "a@b-.com", "a@${"b".repeat(64)}.com", "${"a".repeat(65)}@example.com",
            "a@example.c0m", "a@example.${"c".repeat(64)}", atCaps(58),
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
        assertThat(Passwords.isAcceptableNew("correct horse battery staple \u00fc \u00a0~ 🪐")).isTrue()
        for (bad in listOf(
            "a\ud800bcdefghijkl", "a\udc00bcdefghijkl", "abcdefghijkl\u0000", "abc\tdefghijkl", "abcdefghijkl\u001f", "abcdefghijkl\u007f", "abc\u0085defghijkl",
            "abc\u009fdefghijkl", "abcdefghijkl\ufffd",
        )) {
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
    fun `a schema runs each field's rule, skips optional fields left out and reads booleans`() {
        val schema = ObjectSchema.of {
            string("password", maxLength = 128) { if (Passwords.isAcceptableNew(it)) null else "Invalid string: not a new password" }
            string("code", pattern = Patterns.TOTP_CODE, required = false)
            boolean("rememberMe")
            boolean("agreed", required = true)
        }
        fun validate(json: String) = schema.validate(StrictJson.parse(json))
        assertThat((validate("""{"password":"a\u0000b","agreed":true}""") as ObjectSchema.Result.Invalid).message)
            .isEqualTo("[body.password] Invalid string: not a new password")
        assertThat((validate("""{"password":"p","rememberMe":"yes"}""") as ObjectSchema.Result.Invalid).message).isEqualTo(
            "[body.rememberMe] Invalid input: expected boolean, received string; [body.agreed] Invalid input: expected boolean, received undefined",
        )
        val bare = (validate("""{"password":"p","agreed":false}""") as ObjectSchema.Result.Valid).fields
        assertThat(bare.string("password")).isEqualTo("p")
        assertThat(bare.has("code")).isFalse()
        assertThat(bare.stringOrNull("code")).isNull()
        assertThat(bare.booleanOrNull("rememberMe")).isNull()
        assertThat(bare.booleanOrNull("agreed")).isFalse()
        val full = (validate("""{"password":"p","code":"123456","rememberMe":true,"agreed":true}""") as ObjectSchema.Result.Valid).fields
        assertThat(full.has("code")).isTrue()
        assertThat(full.stringOrNull("code")).isEqualTo("123456")
        assertThat(full.booleanOrNull("rememberMe")).isTrue()
        assertThatThrownBy { ObjectSchema.of { string("a"); boolean("a") } }.isInstanceOf(IllegalArgumentException::class.java)
        assertThat(ObjectSchema.EMPTY.validate(StrictJson.parse("{}"))).isInstanceOf(ObjectSchema.Result.Valid::class.java)
        assertThat((ObjectSchema.EMPTY.validate(StrictJson.parse("""{"a":1}""")) as ObjectSchema.Result.Invalid).message).isEqualTo("[body] Unrecognized key")
    }

    @Test
    fun `constant-time equality compares UTF-16 units, as Better Auth's does`() {
        assertThat(ConstantTime.equals("abc\u00e9", "abc\u00e9")).isTrue()
        for ((a, b) in listOf("abc" to "abd", "abc" to "ab", "?" to "\ud800", "a\ud800" to "a\udbff", "\u0161" to "a")) {
            assertThat(ConstantTime.equals(a, b)).`as`("%s vs %s", a, b).isFalse()
        }
    }

    @Test
    fun `trim is JavaScript's`() {
        // ECMAScript's white space and line terminators: tab, VT, FF, every Zs space, U+FEFF, LF, CR, U+2028 and U+2029.
        val spaces = "\t\n\u000b\u000c\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
        assertThat((Char.MIN_VALUE..Char.MAX_VALUE).filter(::isJsSpace).joinToString("")).isEqualTo(spaces)
        for (space in spaces) {
            assertThat("${space}Bo${space}b$space".jsTrim()).`as`("trim around and inside U+%04X", space.code).isEqualTo("Bo${space}b")
        }
        assertThat("\ufeff\u00a0 x \u2028\u3000".jsTrim()).isEqualTo("x")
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
        // The longest form, at the 45-character cap.
        assertThat(IpText.v6Groups("ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255")).containsExactly(0xffff, 0xffff, 0xffff, 0xffff, 0xffff, 0xffff, 0xffff, 0xffff)
        for (bad in listOf("1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1::2::3", "1:2:3:4:5:6:7::8", "12345::", "[::1]", "fe80::1%eth0", "::ffff:01.2.3.4", "1.2.3.4")) {
            assertThat(IpText.v6Groups(bad)).`as`(bad).isNull()
        }
        assertThat(IpText.isLiteral("::1")).isTrue()
        assertThat(IpText.isLiteral("example.com")).isFalse()
    }
}
