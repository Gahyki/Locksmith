package com.gahyki.locksmith.crypto

import java.security.SecureRandom

/** Gives these bytes, once. */
internal class OnceRandom(private val bytes: ByteArray) : SecureRandom() {
    constructor(vararg values: Int) : this(ByteArray(values.size) { values[it].toByte() })

    private var given = false

    override fun nextBytes(out: ByteArray) {
        check(!given && out.size == bytes.size)
        given = true
        bytes.copyInto(out)
    }
}
