package com.gahyki.locksmith.config

enum class SignInMethod(val value: String) {
    PASSWORD("password"),
    GOOGLE("google"),
}

enum class SignUpMethod(val value: String) {
    INVITE("invite"),
    PASSWORD("password"),
    GOOGLE("google"),
}

/** The kinds of invite: an operator's, an open sign-up's own, and the owner's. */
enum class InviteKind(val value: String) {
    OPERATOR("operator"),
    SELF("self"),
    OWNER("owner"),
}
