package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.put

const val SESSION_TITLE_INSTRUCTIONS = "session-title-instructions"

/** Blank text clears an override. Keep all whitespace around a nonblank instruction. */
fun String.titleInstructionsValue() = if (all { it.isWhitespace() || it == '\uFEFF' }) "" else this

internal fun readTitleInstructions(value: JsonElement, path: String): String {
    val text = readGitTextRules(value, path)
    if (!validGitTextRules(text)) invalid(path, "invalid title instructions")
    return text.titleInstructionsValue()
}

/** An empty choice follows the computer. Requires [SESSION_TITLE_INSTRUCTIONS]. */
fun setProjectTitleInstructions(project: String, titleInstructions: String): SessionCall<Unit> {
    require(validGitTextRules(titleInstructions))
    return choose(project) { put("titleInstructions", titleInstructions.titleInstructionsValue()) }
}
