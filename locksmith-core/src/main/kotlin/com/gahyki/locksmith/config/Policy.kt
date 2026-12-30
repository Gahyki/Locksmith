package com.gahyki.locksmith.config

/** The derived values of CONTRACT.md (Config, Derived values), computed exactly. They decide the routes and the next steps. */
class Policy internal constructor(
    private val signIn: Set<SignInMethod>,
    private val signUp: Set<SignUpMethod>,
    private val signUpRole: String?,
    roles: List<String>,
    private val ownerEmail: String?,
    ownerRole: String?,
    val linkOn: Boolean,
    private val totp: Totp?,
) {
    constructor(settings: LocksmithSettings) : this(
        signIn = settings.signIn.toSet(),
        signUp = settings.signUp.toSet(),
        signUpRole = settings.signUpRole,
        roles = settings.roles.map { it.name },
        ownerEmail = settings.owner?.email,
        ownerRole = settings.owner?.role,
        linkOn = settings.google?.link == true,
        totp = settings.twoFactor?.let { Totp(it.requiredFor, it.setup, it.issuer) },
    )

    private val roles: List<String> = roles.toList()

    /** Null without an owner. */
    val ownerRole: String? = ownerRole.takeIf { ownerEmail != null }

    val totpOn: Boolean = totp != null

    fun totpRequired(role: String): Boolean = totp != null && (totp.requiredFor == null || role in totp.requiredFor)

    val totpUsed: Boolean = roles.any(::totpRequired)

    val invitable: List<String> = roles.filter { it != this.ownerRole }

    val googleInvites: Boolean =
        SignInMethod.GOOGLE in signIn && (SignUpMethod.INVITE in signUp || (ownerEmail != null && SignInMethod.PASSWORD !in signIn))

    val passwordRedemption: Boolean =
        SignInMethod.PASSWORD in signIn && (SignUpMethod.INVITE in signUp || SignUpMethod.PASSWORD in signUp)

    val redeemRoles: Set<String> = buildSet {
        if (SignUpMethod.INVITE in signUp) addAll(invitable)
        if (SignUpMethod.PASSWORD in signUp) signUpRole?.let(::add)
    }

    val inviteTotp: Boolean = redeemRoles.any(::totpRequired)

    val googleRoles: Set<String> = buildSet {
        if (SignUpMethod.GOOGLE in signUp) signUpRole?.let(::add)
        if (googleInvites && SignUpMethod.INVITE in signUp) addAll(invitable)
        if (googleInvites && this@Policy.ownerRole != null && SignInMethod.PASSWORD !in signIn) add(this@Policy.ownerRole)
    }

    val setupOn: Boolean = totp != null &&
        ((totp.setup == TotpSetup.AT_SIGN_IN && totpUsed) || (SignInMethod.GOOGLE in signIn && googleRoles.any(::totpRequired)))

    /** Whether a sign-in whose first factor is `firstFactor` may set TOTP up. */
    fun offerSetup(firstFactor: SignInMethod): Boolean = setupOn && (totp?.setup == TotpSetup.AT_SIGN_IN || firstFactor == SignInMethod.GOOGLE)

    fun kindAllowed(kind: InviteKind): Boolean = when (kind) {
        InviteKind.OPERATOR -> SignUpMethod.INVITE in signUp
        InviteKind.SELF -> SignUpMethod.PASSWORD in signUp
        InviteKind.OWNER -> ownerEmail != null && SignInMethod.GOOGLE in signIn && SignInMethod.PASSWORD !in signIn
    }

    /** The sign-in methods an invite of `kind` redeems with, in answer order: password, google. Derived, never stored. */
    fun methods(kind: InviteKind): List<SignInMethod> = buildList {
        if (kind == InviteKind.SELF || (kind == InviteKind.OPERATOR && passwordRedemption)) add(SignInMethod.PASSWORD)
        if (kind != InviteKind.SELF && googleInvites) add(SignInMethod.GOOGLE)
    }

    /** A stored role as it counts: null when unknown; the owner role only for owner.email, any other role only for another email. */
    fun roleOf(stored: String, email: String): String? {
        if (stored !in roles) return null
        val isOwnerEmail = ownerEmail != null && ConfigText.asciiLower(email) == ownerEmail
        return stored.takeIf { (it == ownerRole) == isOwnerEmail }
    }

    /** `twoFactorEnabled` is the user row's, null when unset; `rowExists` whether a twoFactor row exists. */
    fun hasFactor(twoFactorEnabled: Boolean?, rowExists: Boolean): Boolean = totpOn && (twoFactorEnabled == true || rowExists)

    /** `rowVerified` is the twoFactor row's `verified`, null when the row has none or there is no row. */
    fun factorUsable(twoFactorEnabled: Boolean?, rowExists: Boolean, rowVerified: Boolean?): Boolean =
        totpOn && twoFactorEnabled == true && rowExists && rowVerified != false
}
