package com.gahyki.locksmith.crypto

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

class JavaRangeTest {
    @Test
    fun `this runtime may run Locksmith`() {
        assertThat(JavaRange.problem()).isNull()
    }

    @Test
    fun `when contract-pin names a Java major, the tests run on it`() {
        val asked = System.getProperty("locksmith.testJava") ?: return
        assertThat(Runtime.version().feature()).isEqualTo(asked.toInt())
    }

    @Test
    fun `a major outside the range is refused, and every major in it is let through`() {
        for (major in JavaRange.OLDEST..JavaRange.NEWEST) assertThat(JavaRange.problem(major, NodeText::nfkc)).`as`("Java %d", major).isNull()
        assertThat(JavaRange.problem(JavaRange.OLDEST - 1, NodeText::nfkc)).isEqualTo(
            "Java 24 is outside 25 to ${JavaRange.NEWEST}, the majors whose NFKC matches the contract's, so password hashes could differ from TypeScript's.",
        )
        assertThat(JavaRange.problem(JavaRange.NEWEST + 1, NodeText::nfkc)).startsWith("Java ${JavaRange.NEWEST + 1} is outside 25 to ${JavaRange.NEWEST},")
    }

    @Test
    fun `the self-test refuses a runtime whose NFKC leaves U+A7F1 alone or drops it`() {
        assertThat(JavaRange.problem(JavaRange.OLDEST) { it }).isEqualTo(
            "NFKC of U+A7F1 gives U+A7F1 on this runtime, not U+0053, so password hashes would differ from TypeScript's.",
        )
        assertThat(JavaRange.problem(JavaRange.OLDEST) { "" }).startsWith("NFKC of U+A7F1 gives nothing on this runtime,")
    }
}
