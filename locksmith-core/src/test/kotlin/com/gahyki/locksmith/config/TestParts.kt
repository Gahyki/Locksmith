package com.gahyki.locksmith.config

import com.gahyki.locksmith.mail.Mail
import com.gahyki.locksmith.mail.Mailer
import java.lang.reflect.Proxy
import javax.sql.DataSource

/** A Mailer that sends nothing. */
internal object NoMail : Mailer {
    override fun send(mail: Mail) = Unit
}

/** A DataSource that only prints. */
internal fun testDataSource(): DataSource = Proxy.newProxyInstance(DataSource::class.java.classLoader, arrayOf(DataSource::class.java)) { _, method, _ ->
    if (method.name == "toString") "test DataSource" else throw UnsupportedOperationException(method.name)
} as DataSource
