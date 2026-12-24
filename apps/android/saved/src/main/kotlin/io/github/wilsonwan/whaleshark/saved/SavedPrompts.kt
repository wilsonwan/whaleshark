package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.hideKeys
import java.text.Collator
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val PREFIX = "prompt/"
private const val MAX_VALUE_BYTES = 32 * 1024
private const val MAX_BYTES = 512 * 1024
private const val NAME_GUESS = 40
private val sentenceEnd = Regex("\\n|[.!?](?:\\s|$)")

/** A text of the person's own for the message box. */
data class SavedPrompt(val id: String, val name: String, val text: String)

/**
 * The prompts of the person from all their devices. Each is a setting of its own, so two devices
 * that change different ones at once keep both changes, and of two changes to one the later counts.
 */
class SavedPrompts internal constructor(private val kept: Kept) {
    private val shown = MutableStateFlow(emptyList<SavedPrompt>())
    private val order =
        compareBy<SavedPrompt, String>(
                Collator.getInstance().apply { strength = Collator.SECONDARY }::compare
            ) {
                it.name
            }
            .thenBy { it.id }

    /** By name. */
    val all: StateFlow<List<SavedPrompt>> = shown.asStateFlow()

    init {
        kept.onChange { name ->
            if (!name.startsWith(PREFIX)) return@onChange
            val id = name.removePrefix(PREFIX)
            val prompt = kept[name]?.value?.let { read(id, it) }
            shown.value = inOrder(shown.value.filter { it.id != id } + listOfNotNull(prompt))
        }
    }

    fun inOrder(prompts: List<SavedPrompt>) = prompts.sortedWith(order)

    /** Keeps a new prompt, or a change of the one with [id]. Returns why it did not, or null. */
    fun save(name: String, text: String, id: String = "${UUID.randomUUID()}"): String? {
        val prompt = SavedPrompt(id, name.trim(), text)
        val value = prompt.json()
        val all = JsonArray(shown.value.filter { it.id != id }.map { it.json() } + value)
        return when {
            read(id, value) == null -> "A saved prompt needs a name and a text."
            listOf(prompt.name, text).any { hideKeys(it) != it } ->
                "This looks like it has a key in it. Take the key out to save the prompt."
            value.bytes() > MAX_VALUE_BYTES -> "This text is too long for a saved prompt."
            all.bytes() > MAX_BYTES -> "There is no room for more saved prompts. Remove one first."
            else -> {
                kept.change(PREFIX + id, value)
                null
            }
        }
    }

    fun remove(id: String) = kept.change(PREFIX + id, JsonNull)

    fun restore(prompt: SavedPrompt) = kept.change(PREFIX + prompt.id, prompt.json())

    companion object {
        const val MAX_NAME = 80

        /** A name to begin with: the first sentence of the first line, cut at a word. */
        fun nameFor(text: String): String {
            val line = text.trim().split(sentenceEnd, 2).first().trim()
            if (line.length <= NAME_GUESS) return line
            return line.take(NAME_GUESS + 1).substringBeforeLast(' ', line.take(NAME_GUESS))
        }

        private fun read(id: String, value: JsonElement): SavedPrompt? {
            fun word(key: String) =
                ((value as? JsonObject)?.get(key) as? JsonPrimitive)?.takeIf { it.isString }
            val name = word("name")?.content?.trim() ?: return null
            val text = word("text")?.content ?: return null
            return SavedPrompt(id, name, text).takeIf {
                id.isNotEmpty() && name.length in 1..MAX_NAME && text.isNotBlank()
            }
        }

        private fun SavedPrompt.json() = buildJsonObject {
            put("name", name)
            put("text", text)
        }

        private fun JsonElement.bytes() = toString().toByteArray().size
    }
}
