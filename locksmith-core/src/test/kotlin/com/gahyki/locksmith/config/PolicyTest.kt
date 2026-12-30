package com.gahyki.locksmith.config

import com.gahyki.locksmith.config.InviteKind.OPERATOR
import com.gahyki.locksmith.config.InviteKind.OWNER
import com.gahyki.locksmith.config.InviteKind.SELF
import com.gahyki.locksmith.config.SignInMethod.GOOGLE
import com.gahyki.locksmith.config.SignInMethod.PASSWORD
import com.gahyki.locksmith.json.JsonWriter
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

class PolicyTest {
    private fun policy(file: Map<String, Any?>, owner: Boolean = true, totp: Totp? = null): Policy {
        val env = mapOf(
            "LOCKSMITH_BASE_URL" to "https://acme.example",
            "LOCKSMITH_SECRET" to "policy-test-secret-0123456789-abcdefghij",
            "LOCKSMITH_DATABASE_URL" to "postgres://locksmith@127.0.0.1:5432/locksmith",
        ) + (if (owner) mapOf("LOCKSMITH_OWNER_EMAIL" to "owner@acme.example") else emptyMap()) +
            (if ("google" in (file["signIn"] as List<*>? ?: emptyList<Any>())) google else emptyMap())
        val settings = SettingsFile.parse(JsonWriter.write(mapOf("siteName" to "Acme") + file))
        val reading = LocksmithConfig.compose(settings, LocksmithEnv.read(env)).twoFactor(totp).mailer(NoMail).read()
        assertThat(reading).`as`(reading.toString()).isInstanceOf(ConfigReading.On::class.java)
        return (reading as ConfigReading.On).policy
    }

    private val google = mapOf("LOCKSMITH_GOOGLE_CLIENT_ID" to "client", "LOCKSMITH_GOOGLE_CLIENT_SECRET" to "policy-test-google-client-secret")
    private val passwordAndGoogle = mapOf("signIn" to listOf("password", "google"))

    @Test
    fun `methods follow the kind and the sign-in methods, in answer order`() {
        val both = policy(passwordAndGoogle + ("signUp" to listOf("invite", "password")))
        assertThat(both.methods(OPERATOR)).containsExactly(PASSWORD, GOOGLE)
        assertThat(both.methods(SELF)).containsExactly(PASSWORD)
        assertThat(both.methods(OWNER)).containsExactly(GOOGLE)
        val passwordOnly = policy(emptyMap())
        assertThat(passwordOnly.methods(OPERATOR)).containsExactly(PASSWORD)
        assertThat(passwordOnly.methods(OWNER)).isEmpty()
        val googleOwner = policy(mapOf("signIn" to listOf("google"), "signUp" to emptyList<String>()))
        assertThat(googleOwner.methods(OWNER)).containsExactly(GOOGLE)
        assertThat(googleOwner.methods(OPERATOR)).containsExactly(GOOGLE)
        assertThat(googleOwner.kindAllowed(OWNER)).isTrue()
        assertThat(googleOwner.kindAllowed(OPERATOR)).isFalse()
        assertThat(googleOwner.googleRoles).containsExactly("owner")
        assertThat(both.kindAllowed(OWNER)).isFalse()
        assertThat(both.kindAllowed(SELF)).isTrue()
        assertThat(passwordOnly.kindAllowed(SELF)).isFalse()
        assertThat(passwordOnly.kindAllowed(OPERATOR)).isTrue()
        val googleNoOwner = policy(mapOf("signIn" to listOf("google")), owner = false)
        assertThat(googleNoOwner.kindAllowed(OWNER)).isFalse()
    }

    @Test
    fun `totpRequired, inviteTotp and the setup offers`() {
        val ownerOnly = policy(emptyMap(), totp = Totp(requiredFor = setOf("owner")))
        assertThat(ownerOnly.totpRequired("owner")).isTrue()
        assertThat(ownerOnly.totpRequired("member")).isFalse()
        assertThat(ownerOnly.inviteTotp).isFalse()
        assertThat(ownerOnly.setupOn).isFalse()
        assertThat(ownerOnly.offerSetup(GOOGLE)).isFalse()
        // inviteTotp reads the roles an invite or open sign-up can give: here only signUpRole, not admin.
        val openSignUp = policy(mapOf("roles" to listOf("member", "admin", "owner"), "signUp" to listOf("password")), totp = Totp(requiredFor = setOf("admin")))
        assertThat(openSignUp.invitable).contains("admin")
        assertThat(openSignUp.inviteTotp).isFalse()
        // Setup after Google needs a role Google admits that needs TOTP: Google admits member here, and only owner needs it.
        val googleMembers = policy(passwordAndGoogle, totp = Totp(requiredFor = setOf("owner")))
        assertThat(googleMembers.googleRoles).containsExactly("member")
        assertThat(googleMembers.setupOn).isFalse()
        assertThat(googleMembers.offerSetup(GOOGLE)).isFalse()
        val everyone = policy(emptyMap(), totp = Totp())
        assertThat(everyone.totpRequired("member")).isTrue()
        assertThat(everyone.inviteTotp).isTrue()
        assertThat(everyone.offerSetup(PASSWORD)).isFalse()
        val atSignIn = policy(emptyMap(), totp = Totp(setup = TotpSetup.AT_SIGN_IN))
        assertThat(atSignIn.offerSetup(PASSWORD)).isTrue()
        val google = policy(passwordAndGoogle, totp = Totp())
        assertThat(google.offerSetup(GOOGLE)).isTrue()
        assertThat(google.offerSetup(PASSWORD)).isFalse()
        val none = policy(emptyMap())
        assertThat(none.totpOn).isFalse()
        assertThat(none.totpRequired("owner")).isFalse()
        assertThat(none.totpUsed).isFalse()
    }

    @Test
    fun `roleOf gives the owner role only to the owner email`() {
        val policy = policy(mapOf("roles" to listOf("member", "admin", "owner")))
        assertThat(policy.ownerRole).isEqualTo("owner")
        assertThat(policy.invitable).containsExactly("member", "admin")
        assertThat(policy.roleOf("owner", "Owner@Acme.example")).isEqualTo("owner")
        assertThat(policy.roleOf("owner", "someone@acme.example")).isNull()
        assertThat(policy.roleOf("admin", "someone@acme.example")).isEqualTo("admin")
        assertThat(policy.roleOf("admin", "owner@acme.example")).isNull()
        assertThat(policy.roleOf("premium", "someone@acme.example")).isNull()
        val noOwner = policy(emptyMap(), owner = false)
        assertThat(noOwner.ownerRole).isNull()
        assertThat(noOwner.roleOf("member", "owner@acme.example")).isEqualTo("member")
    }

    @Test
    fun `factors count only with the module`() {
        val on = policy(emptyMap(), totp = Totp())
        assertThat(on.hasFactor(twoFactorEnabled = true, rowExists = false)).isTrue()
        assertThat(on.hasFactor(twoFactorEnabled = null, rowExists = true)).isTrue()
        assertThat(on.hasFactor(twoFactorEnabled = false, rowExists = false)).isFalse()
        assertThat(on.factorUsable(twoFactorEnabled = true, rowExists = true, rowVerified = null)).isTrue()
        assertThat(on.factorUsable(twoFactorEnabled = true, rowExists = true, rowVerified = false)).isFalse()
        assertThat(on.factorUsable(twoFactorEnabled = true, rowExists = false, rowVerified = null)).isFalse()
        assertThat(on.factorUsable(twoFactorEnabled = null, rowExists = true, rowVerified = true)).isFalse()
        val off = policy(emptyMap())
        assertThat(off.hasFactor(twoFactorEnabled = true, rowExists = true)).isFalse()
        assertThat(off.factorUsable(twoFactorEnabled = true, rowExists = true, rowVerified = true)).isFalse()
    }
}
