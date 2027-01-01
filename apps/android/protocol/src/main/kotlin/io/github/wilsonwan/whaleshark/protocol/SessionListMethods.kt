package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val START_ANEW = "start-anew"
const val RESTART_AGENT = "restart-agent"
const val CHECKED_SESSION_ACTIONS = "checked-session-actions"
const val RESTORE_PIN = "restore-pin"
const val MANUAL_WAKE = "manual-wake"
const val CHECKED_SESSION_LIST_WRITES = "checked-session-list-writes"

internal fun kotlinx.serialization.json.JsonObjectBuilder.checkRevision(revision: Cursor?) {
    if (revision == null) return
    require(
        revision.epoch.length in 1..Limits.MAX_EPOCH_LENGTH && revision.seq in 0..MAX_SAFE_INTEGER
    )
    put(
        "ifUnchanged",
        buildJsonObject {
            put("epoch", revision.epoch)
            put("seq", revision.seq)
        },
    )
}

const val UNTIL_WOKEN = 8_640_000_000_000_000L
const val SUGGEST_NAME = "suggest-name"
const val ARCHIVE_AFTER_MERGE = "archive-after-merge"
const val AUTOMATIC_ARCHIVE = "automatic-archive"
const val DELETE_SESSION = "delete-session"

const val PRIVATE_FILES = "delete-session-files"

data class PrivateFiles(val path: String, val bytes: Long?, val shared: Boolean)

const val DELETE_SESSION_WORKTREE = "delete-session-worktree"

/** What becomes of a session's worktree when the session is deleted. [state] is an open set. */
data class DeletedWorktree(
    val folder: String,
    val branch: String,
    val state: String,
    val files: Long?,
    val commits: Long?,
    val message: String?,
    val fingerprint: String?,
)

/** What deleting a session leaves on the disk, or can delete there too. */
data class DeletionCheck(val folder: PrivateFiles?, val worktree: DeletedWorktree?)

data class LeftWorktree(val folder: String, val message: String?)

data class DeleteResult(val keptPath: String?, val keptWorktree: LeftWorktree?)

fun privateFiles(session: String) =
    SessionCall(SessionMethods.privateFiles, buildJsonObject { put("session", entityId(session)) })

/** [removeWorktree] is the fingerprint that [privateFiles] gave for the session's worktree. */
fun deleteSession(session: String, deleteFiles: Boolean = false, removeWorktree: String? = null) =
    SessionCall(
        SessionMethods.delete,
        buildJsonObject {
            put("session", entityId(session))
            if (deleteFiles) put("deleteFiles", true)
            if (removeWorktree != null) put("removeWorktree", removeWorktree)
        },
    )

internal fun Fields.keptReason() =
    optional("message") { value, path -> readText(value, path, MAX_KEPT_REASON) }

internal fun readDeletedWorktree(fields: Fields) =
    with(fields) {
        DeletedWorktree(
            text("folder", Limits.MAX_PATH_LENGTH),
            string("branch"),
            text("state", 64),
            optional("files", ::readCount),
            optional("commits", ::readCount),
            keptReason(),
            optional("fingerprint") { value, path -> readText(value, path, 64) },
        )
    }

private const val MAX_KEPT_REASON = 200

const val KEEP_RUNS = "keep-runs"

fun setAutoArchive(session: String, neverAutoArchive: Boolean) =
    SessionCall(
        SessionMethods.setAutoArchive,
        buildJsonObject {
            put("session", entityId(session))
            put("neverAutoArchive", neverAutoArchive)
        },
    )

fun previewArchive(active: Boolean, days: Int, keepPullRequests: Boolean) =
    SessionCall(
        SessionMethods.previewArchive,
        buildJsonObject {
            require(days in 1..365)
            put("archiveInactive", active)
            put("archiveIdleDays", days)
            put("archiveKeepPullRequests", keepPullRequests)
        },
    )

fun unsentSessions(device: String, sessions: List<String>) =
    SessionCall(
        SessionMethods.unsent,
        buildJsonObject {
            put("device", entityId(device))
            put("sessions", JsonArray(sessions.map { JsonPrimitive(entityId(it)) }))
        },
    )

fun fitsTitleInput(input: String) =
    input.length <= 2 * Limits.MAX_TITLE_INPUT_LENGTH &&
        input.codePointCount(0, input.length) <= Limits.MAX_TITLE_INPUT_LENGTH

fun sessionTitle(input: String): String? {
    if (!fitsTitleInput(input)) return null
    val title = input.trimmed()
    if (title.codePointCount(0, title.length) !in 1..Limits.MAX_TITLE_LENGTH) return null
    return title.takeUnless {
        it.codePoints().anyMatch { code -> code < 32 || code == 127 || code in 0xd800..0xdfff }
    }
}

fun suggestName(session: String, title: String) =
    SessionCall(
        SessionMethods.suggestName,
        buildJsonObject {
            put("session", entityId(session))
            put("title", requireNotNull(sessionTitle(title)))
        },
    )

fun renameSession(session: String, title: String, expected: String? = null) =
    SessionCall(
        SessionMethods.rename,
        buildJsonObject {
            expected?.let {
                put("expected", if (it.isEmpty()) it else requireNotNull(sessionTitle(it)))
            }
            put("session", entityId(session))
            put("title", requireNotNull(sessionTitle(title)))
        },
    )

fun pinSession(
    session: String,
    pinned: Boolean,
    restore: Long? = null,
    ifUnchanged: Cursor? = null,
) =
    SessionCall(
        SessionMethods.pin,
        buildJsonObject {
            put("session", entityId(session))
            put("pinned", pinned)
            checkRevision(ifUnchanged)
            if (restore != null) {
                require(pinned && restore in 0..MAX_SAFE_INTEGER)
                put("restore", restore)
            }
        },
    )

/** Puts a session of an automation among the person's own, or takes it out again. */
fun keepSession(session: String, kept: Boolean) =
    SessionCall(
        SessionMethods.keep,
        buildJsonObject {
            put("session", entityId(session))
            put("kept", kept)
        },
    )

/** Continues the session by itself after its usage limit resets, or takes that back. */
fun goOnAfterLimit(session: String, on: Boolean) =
    SessionCall(
        SessionMethods.goOn,
        buildJsonObject {
            put("session", entityId(session))
            put("on", on)
        },
    )

fun snoozeSession(
    session: String,
    until: Long?,
    expected: Long? = null,
    checking: Boolean = expected != null,
    ifUnchanged: Cursor? = null,
) =
    SessionCall(
        SessionMethods.snooze,
        buildJsonObject {
            checkRevision(ifUnchanged)
            if (checking) put("expected", expected)
            require(until == null || until in 0..MAX_SAFE_INTEGER)
            put("session", entityId(session))
            put("until", until)
        },
    )

fun markRead(session: String, seq: Long? = null) =
    SessionCall(
        SessionMethods.markRead,
        buildJsonObject {
            put("session", entityId(session))
            if (seq != null) {
                require(seq in 0..MAX_SAFE_INTEGER)
                put("seq", seq)
            }
        },
    )

fun markUnread(session: String) =
    SessionCall(SessionMethods.markUnread, buildJsonObject { put("session", entityId(session)) })
