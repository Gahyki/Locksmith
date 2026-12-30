package com.gahyki.locksmith.config

/** A value settings hold but never print: a secret, or an object passed in code such as a Mailer or a DataSource. */
class Redacted<out T : Any>(private val value: T) {
    fun reveal(): T = value

    override fun toString(): String = "[redacted]"

    override fun equals(other: Any?): Boolean = other is Redacted<*> && other.value == value

    override fun hashCode(): Int = value.hashCode()
}
