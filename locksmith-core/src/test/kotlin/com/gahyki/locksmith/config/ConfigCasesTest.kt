package com.gahyki.locksmith.config

import com.gahyki.locksmith.ContractFiles
import com.gahyki.locksmith.ContractFiles.bool
import com.gahyki.locksmith.ContractFiles.get
import com.gahyki.locksmith.ContractFiles.list
import com.gahyki.locksmith.ContractFiles.plain
import com.gahyki.locksmith.ContractFiles.string
import com.gahyki.locksmith.json.JsonNull
import com.gahyki.locksmith.json.JsonObject
import com.gahyki.locksmith.json.JsonValue
import com.gahyki.locksmith.json.JsonWriter
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Assumptions.abort
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.TestFactory

/** `contract/config/cases.json` against the Kotlin reader: problems, warnings, routes, effective settings and fingerprints. */
class ConfigCasesTest {
    private val cases = ContractFiles.json("config/cases.json")["cases"].list
    private val routes = ContractFiles.json("routes.json")["routes"].list

    /** Cases a later PR passes, which takes the case off this list. A case may be listed before the sync brings it. */
    private val later = mapOf<String, String>()

    @TestFactory
    fun `the Kotlin reader gives each case's verdicts`(): List<DynamicTest> = cases.filter { it["kotlin"] != JsonNull }.map { case ->
        dynamicTest(case["id"].string) {
            later[case["id"].string]?.let { owner -> abort<Unit>("${case["id"].string} is passed in $owner") }
            known(case, "case", "id", "description", "input", "ts", "kotlin", "effective", "fingerprint")
            val expected = case["kotlin"]
            known(expected, "kotlin verdict", "problems", "warnings", "routes", "oidcOff")
            val problems = expected["problems"].list.map { it.string }
            val reading = config(case["input"]).read { true }
            if (problems.isEmpty()) {
                assertThat(reading).`as`(reading.toString()).isInstanceOf(ConfigReading.On::class.java)
                reading as ConfigReading.On
                assertThat(reading.warnings.map { it.rule }).isEqualTo(expected["warnings"].list.map { it.string })
                assertThat(routesOn(reading)).isEqualTo(expected["routes"].list.map { it.string })
                assertThat(Fingerprint.effective(reading.settings)).isEqualTo(plain(case["effective"]!!))
                assertThat(reading.fingerprint).isEqualTo(case["fingerprint"].string)
            } else {
                assertThat(reading).isInstanceOf(ConfigReading.Off::class.java)
                assertThat(ruleIds((reading as ConfigReading.Off).problems)).`as`(reading.problems.toString()).isEqualTo(problems)
                assertThatThrownBy { config(case["input"]).onInvalid(OnInvalid.THROW).read { true } }
                    .isInstanceOfSatisfying(LocksmithConfigError::class.java) { assertThat(it.problems).isEqualTo(reading.problems) }
            }
        }
    }

    @TestFactory
    fun `V27 waits for the OIDC secret parsers`(): List<DynamicTest> =
        cases.filter { it["kotlin"] != JsonNull && it["kotlin"]["oidcOff"] != null }.map { case ->
            dynamicTest("${case["id"].string}: oidcOff") { abort<Unit>("V27 needs the OIDC secret parsers, which come with the OIDC provider") }
        }

    @TestFactory
    fun `each expected fingerprint is JCS and SHA-256 over the case's effective settings`(): List<DynamicTest> =
        cases.filter { it["fingerprint"] != null }.map { case ->
            dynamicTest(case["id"].string) { assertThat(Fingerprint.ofEffective(plain(case["effective"]!!))).isEqualTo(case["fingerprint"].string) }
        }

    /** A field this test doesn't read would leave part of a case unchecked, so a new one fails until the test reads it. */
    private fun known(value: JsonValue?, what: String, vararg fields: String) {
        val new = (value as JsonObject).fields.keys - fields.toSet()
        if (new.isNotEmpty()) error("cases.json's $what has fields this test doesn't read: $new. Teach this test and the reader")
    }

    private fun ruleIds(problems: List<ConfigProblem>) = problems.mapNotNull { it.rule }.distinct().sortedBy { it.removePrefix("V").toInt() }

    /** The routes routes.json's predicates turn on, in its order. */
    private fun routesOn(reading: ConfigReading.On): List<String> = routes.filter { on(it["on"].string, reading) }.map { it["id"].string }

    private fun on(predicate: String, reading: ConfigReading.On): Boolean {
        if (predicate == "always") return true
        val policy = reading.policy
        fun atom(term: String): Boolean = when {
            term.startsWith("signIn ∋ ") -> reading.settings.signIn.any { it.value == term.removePrefix("signIn ∋ ") }
            term.startsWith("signUp ∋ ") -> reading.settings.signUp.any { it.value == term.removePrefix("signUp ∋ ") }
            term == "totpOn" -> policy.totpOn
            term == "passwordRedemption" -> policy.passwordRedemption
            term == "googleInvites" -> policy.googleInvites
            term == "inviteTotp" -> policy.inviteTotp
            term == "linkOn" -> policy.linkOn
            term == "setupOn" -> policy.setupOn
            else -> error("routes.json predicate term `$term` is new: teach this test and Policy")
        }
        return predicate.split(" || ").any { alternative -> alternative.split(" && ").all(::atom) }
    }

    private fun config(input: JsonValue?): LocksmithConfig {
        known(input, "input", "file", "fileText", "env", "code")
        val fileText = input["fileText"]?.string ?: JsonWriter.write(input["file"] as JsonObject)
        val env = (input["env"] as JsonObject).fields.mapValues { (_, value) -> value.string }
        var config = LocksmithConfig.compose(SettingsFile.parse(fileText.toByteArray(Charsets.UTF_8)), LocksmithEnv.read(env))
        val code = input["code"] ?: return config
        known(code, "input.code", "twoFactor", "mailer", "oidc", "consumerDatabase")
        code["twoFactor"]?.takeIf { it != JsonNull }?.let { module ->
            known(module, "input.code.twoFactor", "totp")
            val options = module["totp"]
            known(options, "input.code.twoFactor.totp", "requiredFor", "setup", "issuer")
            config = config.twoFactor(
                Totp(
                    requiredFor = options["requiredFor"]?.list?.map { it.string }?.toSet(),
                    setup = options["setup"]?.let { setup -> TotpSetup.entries.single { it.value == setup.string } } ?: TotpSetup.AUTO,
                    issuer = options["issuer"]?.string,
                ),
            )
        }
        if (code["mailer"]?.bool == true) config = config.mailer(NoMail)
        if (code["oidc"]?.bool == true) config = config.oidc(Oidc())
        if (code["consumerDatabase"]?.bool == true) config = config.consumerDatabase(testDataSource())
        return config
    }
}
