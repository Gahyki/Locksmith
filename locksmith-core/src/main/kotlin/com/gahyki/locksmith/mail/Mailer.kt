package com.gahyki.locksmith.mail

/** One mail Locksmith sends. Its text can hold a link with a token, so printing it shows none of it. */
data class Mail(val to: String, val subject: String, val text: String) {
    override fun toString(): String = "Mail([redacted])"
}

/** Sends Locksmith's mail. One passed in code is the mail transport, in place of the SMTP env (CONTRACT.md, What counts as mail). */
interface Mailer {
    fun send(mail: Mail)
}
