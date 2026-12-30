package com.gahyki.locksmith.config

data class Limit(val perMinute: Int, val perHour: Int, val perClientPerHour: Int)

/** The budgets of `contract/routes.json`, with their default limits. */
enum class Budget(val value: String, val defaults: Limit) {
    SIGN_IN("signIn", Limit(20, 40, 10)),
    REGISTER("register", Limit(10, 30, 8)),
    CODE("code", Limit(10, 60, 15)),
    SETUP("setup", Limit(10, 30, 8)),
    SIGN_UP("signUp", Limit(10, 30, 8)),
    SOCIAL("social", Limit(20, 100, 25)),
}
