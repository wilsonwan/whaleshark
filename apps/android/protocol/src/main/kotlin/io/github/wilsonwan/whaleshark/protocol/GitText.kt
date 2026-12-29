package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * Feature of servers that let the person say how the texts of commits and pull requests are
 * written, for all folders and for one.
 */
const val GIT_TEXT_RULES = "git-text-rules"

const val MAX_GIT_TEXT_RULES_BYTES = 2000

/** How the texts of commits and pull requests are written. */
enum class GitTextStyle(val wire: String) {
    REPOSITORY("repository"),
    CONVENTIONAL("conventional"),
    CUSTOM("custom");

    companion object {
        fun of(wire: String) = entries.find { it.wire == wire }
    }
}

/**
 * How they are written in one folder. A null [style] follows the computer. The [rules] stay with
 * every style.
 */
data class ProjectGitText(val style: GitTextStyle?, val rules: String)

/** Whether a server takes [text] as rules. */
fun validGitTextRules(text: String) =
    text.toByteArray().size <= MAX_GIT_TEXT_RULES_BYTES &&
        text.none { it.isISOControl() && it != '\n' && it != '\t' }

private const val INHERIT = "inherit"

internal fun readGitTextStyle(value: JsonElement, path: String) =
    GitTextStyle.of(readText(value, path, ProtocolLimits.MAX_MODE_ID_LENGTH))

internal fun readGitTextRules(value: JsonElement, path: String) =
    readBounded(value, path, MAX_GIT_TEXT_RULES_BYTES)

/** Null for a style this version does not know. */
internal fun readProjectGitText(value: JsonElement, path: String): ProjectGitText? {
    val data = Fields(readObject(value, path), path)
    val name = data.text("style", ProtocolLimits.MAX_MODE_ID_LENGTH)
    val style = GitTextStyle.of(name)
    if (style == null && name != INHERIT) return null
    return ProjectGitText(style, readGitTextRules(data.required("rules"), data.at("rules")))
}

/** Sets how texts are written in [project]. Only for a server that announces [GIT_TEXT_RULES]. */
fun setProjectGitText(project: String, text: ProjectGitText): SessionCall<Unit> {
    require(validGitTextRules(text.rules))
    return choose(project) {
        putJsonObject("gitText") {
            put("style", text.style?.wire ?: INHERIT)
            put("rules", text.rules)
        }
    }
}
