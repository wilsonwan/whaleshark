package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The deepest nesting of objects and arrays a message may have: far above the examples, which nest
 * at most 12 levels, and low enough that a hostile body cannot overflow a recursive parser's stack.
 */
internal const val MAX_NESTING = 64

/** 2^53 - 1, the largest integer a JavaScript reader holds exactly. */
internal const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L

private val jsonNumber = Regex("-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")

/**
 * What kotlinx-serialization's parser accepts and JavaScript's `JSON.parse` refuses: a bare word or
 * a number outside the JSON grammar (`NaN`, `hello`, `01`, `+1`, `.5`, `'x'`) as a value, and a
 * control character written raw inside a string. Also the nesting depth, which the parser has no
 * bound for. Returns the problem, or null.
 */
internal fun jsonTextProblem(text: String): String? {
    var depth = 0
    var inString = false
    var escaped = false
    var wordStart = -1
    for (i in text.indices) {
        val char = text[i]
        if (inString) {
            when {
                escaped -> escaped = false
                char == '\\' -> escaped = true
                char == '"' -> inString = false
                char < ' ' -> return "a message is not valid JSON"
            }
            continue
        }
        val endsWord = char == '"' || char in "{}[],:" || char in " \t\n\r"
        if (!endsWord) {
            if (wordStart < 0) wordStart = i
            continue
        }
        if (wordStart >= 0) {
            if (!isJsonWord(text.substring(wordStart, i))) return "a message is not valid JSON"
            wordStart = -1
        }
        when (char) {
            '"' -> inString = true
            '{',
            '[' ->
                if (++depth > MAX_NESTING)
                    return "a message is nested deeper than $MAX_NESTING levels"
            '}',
            ']' -> depth--
        }
    }
    if (wordStart >= 0 && !isJsonWord(text.substring(wordStart)))
        return "a message is not valid JSON"
    return null
}

private fun isJsonWord(word: String) =
    word == "true" || word == "false" || word == "null" || jsonNumber.matches(word)

internal class JsonReadException(val path: String, val expected: String) :
    Exception("$path: $expected")

internal fun invalid(path: String, expected: String): Nothing =
    throw JsonReadException(path.ifEmpty { "(the message)" }, expected)

internal class Fields(val json: JsonObject, val path: String) {
    fun at(key: String) = if (path.isEmpty()) key else "$path.$key"

    fun required(key: String): JsonElement = json[key] ?: invalid(at(key), "required")

    /**
     * A field that may be absent. Present, it is read like a required one, so `null` is invalid.
     */
    fun <T> optional(key: String, read: (JsonElement, String) -> T): T? =
        json[key]?.let { read(it, at(key)) }

    /** A field that may be absent or `null`. */
    fun <T> nullable(key: String, read: (JsonElement, String) -> T): T? =
        json[key]?.takeIf { it !is JsonNull }?.let { read(it, at(key)) }

    fun string(key: String) = readString(required(key), at(key))

    fun text(key: String, max: Int) = readText(required(key), at(key), max)

    fun count(key: String) = readCount(required(key), at(key))

    fun boolean(key: String): Boolean {
        val value = required(key)
        if (value !is JsonPrimitive || value.isString || value.content !in setOf("true", "false")) {
            invalid(at(key), "expected a boolean")
        }
        return value.content == "true"
    }

    fun obj(key: String) = readObject(required(key), at(key))

    fun fields(key: String) = Fields(obj(key), at(key))

    fun array(key: String) = readArray(required(key), at(key))
}

internal fun readObject(value: JsonElement, path: String): JsonObject =
    value as? JsonObject ?: invalid(path, "expected an object")

internal fun readArray(value: JsonElement, path: String): JsonArray =
    value as? JsonArray ?: invalid(path, "expected an array")

internal fun readString(value: JsonElement, path: String): String =
    (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: invalid(path, "expected a string")

/** A string of 1 to [max] characters, counted as Unicode code points. */
internal fun readText(value: JsonElement, path: String, max: Int): String {
    val text = readString(value, path)
    if (text.codePointCount(0, text.length) !in 1..max)
        invalid(path, "expected 1 to $max characters")
    return text
}

/** An integer from 0 to 2^53 - 1, however it is written (`3`, `3.0`, `3e0`). */
internal fun readCount(value: JsonElement, path: String): Long {
    val number = readWholeNumber(value, path, "expected an integer from 0 to 2^53 - 1")
    if (number !in 0..MAX_SAFE_INTEGER) invalid(path, "expected an integer from 0 to 2^53 - 1")
    return number
}

/** An integer from -(2^53 - 1) to 2^53 - 1. */
internal fun readInteger(value: JsonElement, path: String): Long =
    readWholeNumber(value, path, "expected an integer from -(2^53 - 1) to 2^53 - 1")

private fun readWholeNumber(value: JsonElement, path: String, expected: String): Long {
    val text = (value as? JsonPrimitive)?.takeIf { !it.isString }?.content
    if (text == null || !jsonNumber.matches(text)) invalid(path, expected)
    val number = text.toDouble()
    if (number != Math.rint(number) || Math.abs(number) > MAX_SAFE_INTEGER) invalid(path, expected)
    return number.toLong()
}
