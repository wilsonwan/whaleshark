package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.unit.dp
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The [main] ones are what a tool works on, such as a command, a path or an address. */
internal data class NamedInput(val name: String, val value: String, val main: Boolean)

private val mainNames =
    setOf(
        "command",
        "cmd",
        "script",
        "path",
        "file path",
        "notebook path",
        "url",
        "uri",
        "resources",
        "query",
        "pattern",
    )

private const val MOST_INPUTS = 100
private const val DEEPEST = 8

private val camel = Regex("([a-z\\d])([A-Z])")
private val underscores = Regex("_+")

private fun plainName(key: String) =
    key.replace(camel, "$1 $2").replace(underscores, " ").trim().lowercase().ifEmpty { "“$key”" }

private fun MutableList<NamedInput>.flatten(names: List<String>, element: JsonElement) {
    val parts =
        when (element) {
            is JsonObject -> element.map { (key, each) -> plainName(key) to each }
            is JsonArray -> element.mapIndexed { index, each -> "${index + 1}" to each }
            is JsonPrimitive -> emptyList()
        }
    val texts = parts.map { (_, each) -> (each as? JsonPrimitive)?.takeIf { it.isString }?.content }
    val value =
        when {
            element is JsonPrimitive -> element.content
            parts.isEmpty() || names.size == DEEPEST -> element.toString()
            element is JsonArray && null !in texts -> texts.joinToString("\n")
            else -> return parts.forEach { (name, each) -> flatten(names + name, each) }
        }
    val name = names.joinToString(" › ").replaceFirstChar(Char::uppercase)
    add(NamedInput(name, value.ifEmpty { "(empty)" }, names.singleOrNull() in mainNames))
}

/**
 * Every input of a tool, those it works on first. Null for an input that is not an object with
 * names, or one with too many to read, which is then shown as it came.
 */
internal fun namedInputs(input: String): List<NamedInput>? {
    if (input.count { it == '{' || it == '[' } > MOST_INPUTS * DEEPEST) return null
    val read =
        try {
            Json.parseToJsonElement(input) as? JsonObject
        } catch (_: SerializationException) {
            null
        }
    val inputs = read?.let {
        buildList { for ((key, each) in it) flatten(listOf(plainName(key)), each) }
    }
    return inputs?.takeIf { it.size <= MOST_INPUTS }?.sortedByDescending { it.main }
}

@Composable
internal fun ToolInput(input: String) {
    val inputs = remember(input) { namedInputs(input) }
    if (inputs == null) return Wrapped(input)
    if (inputs.isEmpty()) return
    for (each in inputs) Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        ProvideTextStyle(MaterialTheme.typography.labelMedium) {
            CompositionLocalProvider(
                LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant
            ) {
                Revealed(each.name)
            }
        }
        if (each.main) Wrapped(each.value) else Revealed(each.value)
    }
    var open by rememberSaveable(input) { mutableStateOf(false) }
    DetailsToggle("Details", "input-details", open) { open = !open }
    if (open) Wrapped(input)
}
