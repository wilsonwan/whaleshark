package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val GOING_BACK = "going-back"
const val GUARDED_EDITS = "guarded-edits"

/** What going back to a message brings back. */
enum class GoesBack {
    CONVERSATION,
    /** The conversation and the files. */
    FILES,
}

/** Why going back to a message leaves the files as they are. */
enum class FilesStay(internal val wire: String) {
    NO_REPOSITORY("no-repository"),
    TOO_OLD("too-old"),
    NOT_KEPT("not-kept"),
    OTHER_FOLDER("other-folder"),
    TRUST_CHANGED("trust-changed"),
}

/** What can be done from the person's message [item]. */
data class MessagePoint(
    val item: String,
    /** Whether it can be sent again in other words, as what a new message replaces. */
    val edit: Boolean,
    /** Null when it cannot go back. */
    val goBack: GoesBack?,
    /** Whether a new session can begin from it. */
    val copy: Boolean,
    /** Null when the server gave no reason, or one that this app does not know. */
    val filesStay: FilesStay? = null,
)

/** Files that would lose changes the server cannot attribute to the agent. */
data class LostFiles(
    val paths: List<String>,
    /** How many more there are. */
    val more: Long,
    /** Goes along as [LostFilesAnswer.Change], to go on. */
    val token: String,
)

/** Nothing happened yet when [lost] is there. */
data class GoneBack(val lost: LostFiles?)

/** What the person said about [LostFiles]. */
sealed interface LostFilesAnswer {
    /** Every file stays as it is. */
    data object Keep : LostFilesAnswer

    data class Change(val token: String) : LostFilesAnswer
}

/** A session that went back, which can be undone until a new message is sent. */
data class WentBack(val files: Boolean)

object GoingBack {
    private val points =
        SessionMethod("sessions.points") {
            it.list("points", max = Limits.MAX_SESSION_POINTS, read = ::readPoint)
        }
    private val goBack = SessionMethod("sessions.goBack", ::readGoneBack)
    private val undo = SessionMethod("sessions.undoGoBack", ::readGoneBack)
    private val copy =
        SessionMethod("sessions.copy") { it.text("session", Limits.MAX_ENTITY_ID_LENGTH) }

    internal val methods = listOf(points, goBack, undo, copy)

    /** The messages of the session that something can be done from. */
    fun points(session: String) =
        SessionCall(points, buildJsonObject { put("session", entityId(session)) })

    /** Takes the message [item] and all after it out of the conversation. */
    fun goBack(session: String, item: String, answer: LostFilesAnswer? = null) =
        SessionCall(
            goBack,
            buildJsonObject {
                put("session", entityId(session))
                put("item", itemId(item))
                put(answer)
            },
        )

    /** Brings back what [goBack] took. */
    fun undo(session: String, answer: LostFilesAnswer? = null) =
        SessionCall(
            undo,
            buildJsonObject {
                put("session", entityId(session))
                put(answer)
            },
        )

    /** Makes a new session that knows the conversation up to the answer to [item]. */
    fun copy(session: String, item: String) =
        SessionCall(
            copy,
            buildJsonObject {
                put("session", entityId(session))
                put("item", itemId(item))
            },
        )
}

private fun JsonObjectBuilder.put(answer: LostFilesAnswer?) {
    when (answer) {
        null -> Unit
        LostFilesAnswer.Keep -> put("keepFiles", true)
        is LostFilesAnswer.Change -> put("confirmed", answer.token)
    }
}

private fun readPoint(f: Fields) =
    MessagePoint(
        f.text("item", Limits.MAX_ITEM_ID_LENGTH),
        f.boolean("edit"),
        f.optional("goBack") { value, path ->
            if (readText(value, path, 32) == "files") GoesBack.FILES else GoesBack.CONVERSATION
        },
        f.boolean("copy"),
        f.optional("filesStay") { value, path ->
            val reason = readText(value, path, 32)
            FilesStay.entries.find { it.wire == reason }
        },
    )

private fun readGoneBack(f: Fields) =
    GoneBack(
        f.optional("lost") { _, _ ->
            val lost = f.fields("lost")
            LostFiles(
                lost.array("paths").mapIndexed { i, path ->
                    readText(path, "${lost.at("paths")}[$i]", Limits.MAX_PATH_LENGTH)
                },
                lost.count("more"),
                lost.text("token", 128),
            )
        }
    )
