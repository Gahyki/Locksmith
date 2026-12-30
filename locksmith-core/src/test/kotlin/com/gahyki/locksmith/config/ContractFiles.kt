package com.gahyki.locksmith.config

import com.gahyki.locksmith.json.JsonArray
import com.gahyki.locksmith.json.JsonBool
import com.gahyki.locksmith.json.JsonNull
import com.gahyki.locksmith.json.JsonNumber
import com.gahyki.locksmith.json.JsonObject
import com.gahyki.locksmith.json.JsonString
import com.gahyki.locksmith.json.JsonValue
import com.gahyki.locksmith.json.StrictJson
import tools.jackson.core.ObjectReadContext
import tools.jackson.core.StreamReadFeature
import tools.jackson.core.json.JsonFactory

/** The contract's JSON files, which the build copies into the test resources, read without StrictJson's request limits. */
internal object ContractFiles {
    private val factory = JsonFactory.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build()

    fun json(name: String): JsonValue {
        val text = (javaClass.getResourceAsStream("/$name") ?: error("$name isn't in the test resources")).use { it.readBytes().toString(Charsets.UTF_8) }
        return factory.createParser(ObjectReadContext.empty(), text).use { parser -> StrictJson.read(parser, parser.nextToken()) }
    }

    /** As plain values: maps, lists, strings, booleans, Ints and null. */
    fun plain(value: JsonValue): Any? = when (value) {
        is JsonObject -> value.fields.mapValues { (_, item) -> plain(item) }
        is JsonArray -> value.items.map(::plain)
        is JsonString -> value.value
        is JsonNumber -> value.text.toInt()
        is JsonBool -> value.value
        JsonNull -> null
    }

    operator fun JsonValue.get(key: String): JsonValue? = (this as JsonObject).fields[key]

    val JsonValue.list: List<JsonValue> get() = (this as JsonArray).items

    val JsonValue.string: String get() = (this as JsonString).value

    val JsonValue.bool: Boolean get() = (this as JsonBool).value
}
