package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

enum class BackgroundKind(val wire: String) {
    COMMAND("command"),
    SUBAGENT("subagent"),
    OTHER("other"),
}

enum class BackgroundOutcome(val wire: String) {
    DONE("done"),
    FAILED("failed"),
    STOPPED("stopped"),
}

/** [at] is in milliseconds since the epoch. */
data class BackgroundEnd(val at: Long, val how: BackgroundOutcome)

/**
 * Something the agent runs beside the conversation. [text] is the command, or what the agent calls
 * it, and [item] is the subagent's item in the timeline. [since] is in milliseconds since the
 * epoch, and [end] is null while it runs.
 */
data class SessionBackground(
    val id: String,
    val kind: BackgroundKind,
    val text: String,
    val since: Long,
    val item: String?,
    val canStop: Boolean,
    val end: BackgroundEnd?,
)

private const val MAX_KIND_LENGTH = 32

private fun Fields.kind(key: String) = text(key, MAX_KIND_LENGTH)

private fun readEntry(fields: Fields): SessionBackground {
    val kind = fields.kind("kind")
    val end = if ("end" in fields.json) fields.fields("end") else null
    return SessionBackground(
        id = fields.text("id", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
        kind = BackgroundKind.entries.find { it.wire == kind } ?: BackgroundKind.OTHER,
        text = fields.text("text", ProtocolLimits.MAX_BACKGROUND_TEXT_LENGTH),
        since = fields.count("since"),
        item = if ("item" in fields.json) fields.string("item") else null,
        canStop = fields.boolean("canStop"),
        end =
            end?.let {
                val how = it.kind("how")
                BackgroundEnd(
                    it.count("at"),
                    BackgroundOutcome.entries.find { known -> known.wire == how }
                        ?: BackgroundOutcome.DONE,
                )
            },
    )
}

internal fun readBackground(session: Fields): List<SessionBackground>? =
    if ("background" !in session.json) null
    else
        session.list(
            "background",
            max = ProtocolLimits.MAX_BACKGROUND_ENTRIES,
            read = ::readEntry,
        )

/** Stops the one entry [id] of the session's background, and nothing else. */
fun stopBackground(session: String, id: String) =
    SessionCall(
        SessionMethods.stopBackground,
        buildJsonObject {
            put("session", entityId(session))
            put("id", entityId(id))
        },
    )
