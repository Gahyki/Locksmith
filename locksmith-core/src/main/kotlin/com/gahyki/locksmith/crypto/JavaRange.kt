package com.gahyki.locksmith.crypto

import java.util.Locale

/**
 * The Java majors on which [NodeText.nfkc] gives the digest in the contract's `vectors/nfkc-node.txt`, for each code point
 * alone ([NodeText.nfkc] says what that leaves out). CI's contract-pin job runs the vectors on each one; a major joins only
 * once they pass.
 */
object JavaRange {
    const val OLDEST = 25
    const val NEWEST = 27

    /** Text whose NFKC Java 25's own tables and the vectors give differently, with the vectors' answer, which NodeText patches in. */
    private val KNOWN = listOf("\ua7f1" to "S")

    /** Why Locksmith must stay off on this runtime, or null when it may run. The NFKC check fails only if NodeText's patch is gone. */
    fun problem(): String? = problem(Runtime.version().feature(), NodeText::nfkc)

    internal fun problem(major: Int, nfkc: (String) -> String): String? {
        if (major !in OLDEST..NEWEST) {
            return "Java $major is outside $OLDEST to $NEWEST, the majors whose NFKC matches the contract's, so password hashes could differ from TypeScript's."
        }
        for ((text, expected) in KNOWN) {
            val given = nfkc(text)
            if (given != expected) {
                return "NFKC of ${codePoints(text)} gives ${codePoints(given)} on this runtime, not ${codePoints(expected)}, so password hashes would differ from TypeScript's."
            }
        }
        return null
    }

    private fun codePoints(text: String): String =
        if (text.isEmpty()) "nothing" else text.codePoints().toArray().joinToString(" ") { String.format(Locale.ROOT, "U+%04X", it) }
}
