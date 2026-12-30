package com.gahyki.locksmith.config

import com.gahyki.locksmith.json.JsonObject
import com.gahyki.locksmith.json.JsonRefused
import com.gahyki.locksmith.json.StrictJson
import tools.jackson.core.JacksonException
import tools.jackson.core.JsonToken
import tools.jackson.core.ObjectReadContext
import tools.jackson.core.StreamReadConstraints
import tools.jackson.core.StreamReadFeature
import tools.jackson.core.json.JsonFactory
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.file.Files
import java.nio.file.Path

/**
 * The settings file `locksmith.json`, read from its text: strict JSON, that is UTF-8 with no BOM, one object, no key twice
 * in any object, and nothing after it but JSON whitespace. Text that isn't, or nests objects and arrays more than 64 deep
 * (the top object included, as the TypeScript reader counts), is V28, and then the only problem reported. Printing it
 * shows the top-level keys, escaped as a problem shows them, never a value.
 */
class SettingsFile private constructor(internal val value: JsonObject?) {
    override fun toString(): String = if (value == null) "SettingsFile(not strict JSON)" else "SettingsFile(${value.fields.keys.joinToString(", ", transform = ConfigText::shown)})"

    companion object {
        /** No settings file: the same as one holding `{}`. */
        val EMPTY: SettingsFile = SettingsFile(JsonObject(LinkedHashMap()))

        internal const val MAX_DEPTH = 64

        // Only the nesting depth is capped, so a long or large value meets its key's rule instead.
        private val factory: JsonFactory = JsonFactory.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .streamReadConstraints(
                StreamReadConstraints.builder()
                    .maxNestingDepth(MAX_DEPTH)
                    .maxStringLength(Int.MAX_VALUE)
                    .maxNameLength(Int.MAX_VALUE)
                    .maxNumberLength(Int.MAX_VALUE)
                    .build(),
            )
            .build()

        fun read(path: Path): SettingsFile = parse(Files.readAllBytes(path))

        fun parse(bytes: ByteArray): SettingsFile {
            val text = try {
                Charsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString()
            } catch (_: CharacterCodingException) {
                return SettingsFile(null)
            }
            return parse(text)
        }

        fun parse(text: String): SettingsFile {
            if (text.startsWith('\ufeff')) return SettingsFile(null)
            return try {
                factory.createParser(ObjectReadContext.empty(), text).use { parser ->
                    val first = parser.nextToken()
                    if (first != JsonToken.START_OBJECT) return SettingsFile(null)
                    val value = StrictJson.read(parser, first) as JsonObject
                    if (parser.nextToken() != null) return SettingsFile(null)
                    SettingsFile(value)
                }
            } catch (_: JacksonException) {
                SettingsFile(null)
            } catch (_: JsonRefused) {
                SettingsFile(null)
            }
        }
    }
}
