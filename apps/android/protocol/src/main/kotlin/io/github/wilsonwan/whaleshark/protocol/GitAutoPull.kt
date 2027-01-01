package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.put

const val GIT_AUTO_PULL = "git-auto-pull"

data class GitAutoPullStatus(
    val state: String,
    val branch: String?,
    val behind: Long?,
    val reason: String?,
)

internal fun readGitAutoPullStatus(value: JsonElement, path: String): GitAutoPullStatus {
    val fields = Fields(readObject(value, path), path)
    return GitAutoPullStatus(
        fields.string("state"),
        fields.optional("branch") { text, where ->
            readBounded(text, where, ProtocolLimits.MAX_PATH_LENGTH)
        },
        fields.optional("behind", ::readCount),
        fields.optional("reason", ::readString),
    )
}

fun setProjectAutoPull(project: String, enabled: Boolean?) =
    choose(project) {
        put("gitAutoPull", enabled)
    }
