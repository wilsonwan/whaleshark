package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import java.io.File
import java.io.IOException
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.minutes
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** One session as the sessions widget shows it. [line] says what goes on in it. */
internal data class WidgetSession(
    val target: NoticeDestination,
    val title: String,
    val project: String,
    val state: SessionState,
    val status: String,
    val line: String? = null,
    val pinnedAt: Long? = null,
    val unread: Boolean = false,
    /** When it asked for the person, or else last moved. */
    val at: Long = 0,
    /** Whether its computer was away while others were read, so that this is only last known. */
    val away: Boolean = false,
    val pinPosition: Int? = null,
    val pinKey: String? = null,
) {
    val needsYou
        get() = state == SessionState.NEEDS_YOU && !away

    /** The session without what the person or the agent wrote in it. */
    fun masked() = copy(title = "Session in $project", line = null)
}

/** One limit window as the usage widget shows it. [left] is the share not used yet, 0 to 100. */
internal data class WidgetLimit(
    val agent: String,
    val name: String,
    val left: Double?,
    val resetsAt: Long?,
    val readAt: Long? = null,
    val current: Boolean = false,
    val machine: String? = null,
    val accountKey: String? = null,
)

internal data class ComputerRead(val at: Long, val live: Boolean)

/**
 * What a widget shows and when it was read. [at] is 0 if the reading time is unknown; [live] says
 * whether the reading is current.
 */
internal data class Known<T>(
    val items: List<T> = emptyList(),
    val at: Long = 0,
    val live: Boolean = false,
    val computers: Map<String, ComputerRead> = emptyMap(),
    /** The agents nobody answered for, whose limits are therefore not read. */
    val open: Set<String> = emptySet(),
)

internal fun List<WidgetLimit>.knownLimits() =
    if (isEmpty()) Known<WidgetLimit>()
    else Known(this, minOf { it.readAt ?: 0L }, all { it.current && it.readAt != null })

internal fun Known<WidgetLimit>.filterLimits(keep: (WidgetLimit) -> Boolean) =
    items.filter(keep).take(MOST_WIDGET_ROWS).knownLimits().copy(open = open)

internal fun Known<WidgetLimit>.stale() =
    items.map { it.copy(current = false) }.knownLimits().copy(open = open)

internal data class WidgetState(
    val sessions: Known<WidgetSession> = Known(),
    val limits: Known<WidgetLimit> = Known(),
)

/**
 * The sessions to show after a read: fresh ones from the connections that are up, the last known
 * ones from those that are not, and nothing from connections that were removed.
 */
internal fun mergeSessions(
    known: Known<WidgetSession>,
    fresh: Map<String, List<WidgetSession>>,
    machines: Set<String>,
    now: Long,
): Known<WidgetSession> {
    val computers = machines.associateWith { id ->
        if (id in fresh) ComputerRead(now, true)
        else
            ComputerRead(
                known.computers[id]?.at ?: if (known.computers.isEmpty()) known.at else 0L,
                false,
            )
    }
    if (fresh.isEmpty())
        return known.copy(
            items = known.items.filter { it.target.machine in machines },
            live = false,
            computers = computers,
        )
    val kept =
        known.items
            .filter { it.target.machine in machines && it.target.machine !in fresh }
            .map { it.copy(away = true) }
    val order =
        compareByDescending<WidgetSession> { it.needsYou }
            .thenByDescending { it.pinnedAt != null }
            .thenByDescending { it.state == SessionState.WORKING }
            .thenByDescending { it.at }
    val items = (fresh.values.flatten() + kept).sortedWith(order).candidates(now)
    val same =
        known.live &&
            known.items == items &&
            now - known.at in 0 until SAME_FOR &&
            known.computers.keys == machines &&
            known.computers.filterValues { it.live }.keys == fresh.keys
    return if (same) known else Known(items, now, live = true, computers = computers)
}

private fun List<WidgetSession>.candidates(now: Long): List<WidgetSession> {
    if (size <= MOST_KEPT_SESSIONS) return this
    val kept = take(MOST_KEPT_SESSIONS).toMutableSet()
    for (computer in groupBy { it.target.machine }.values) {
        for (kind in WidgetRows.entries) {
            kept.addAll(WidgetChoice(setOf(kind)).shown(computer, now, includeAway = true).rows)
        }
    }
    return kept.toList()
}

/** The sessions a widget may show with one choice or another. */
internal fun DirectorySnapshot.widgetSessions(
    machine: String,
    now: Long,
    pins: SessionPinOrder = SessionPinOrder(),
): List<WidgetSession> =
    sessions().mapNotNull { row ->
        val session = row.session
        if (session.archivedAt != null || (session.snoozedUntil ?: 0) > now) return@mapNotNull null
        val asks = session.state == SessionState.NEEDS_YOU
        val own = session.parent == null
        val lively =
            session.pinnedAt != null ||
                session.state == SessionState.WORKING ||
                session.state.recentlyFinished(row.at, now)
        if (!asks && !(own && lively)) return@mapNotNull null
        val key = pins.key(HomeRow(machine, row))
        WidgetSession(
            NoticeDestination(machine, row.id),
            hideKeys(row.title),
            hideKeys(row.project),
            session.state,
            row.status.words,
            row.sentence?.let(::hideKeys),
            session.pinnedAt,
            session.unread,
            row.at,
            pinPosition = pins.position(key),
            pinKey = key,
        )
    }

internal fun SessionState.recentlyFinished(at: Long, now: Long) =
    at > now - RECENT &&
        (this == SessionState.DONE || this == SessionState.STOPPED || this == SessionState.ERROR)

/** How long a finished session counts as recent. */
private val RECENT = 24.hours.inWholeMilliseconds

/** Nothing is drawn again within this time when only the time of reading differs. */
private val SAME_FOR = 5.minutes.inWholeMilliseconds

private const val MOST_KEPT_SESSIONS = 60
private val MOST_CANDIDATES =
    MOST_KEPT_SESSIONS + MAX_MACHINES * WidgetRows.entries.size * MOST_WIDGET_ROWS

/** At most this many rows are shown, as more do not fit on a home screen. */
internal const val MOST_WIDGET_ROWS = 20

/** The largest widget file read back; a bigger one is ignored as damaged. */
private const val MOST_WIDGET_BYTES = 256 * 1024L

private fun WidgetSession.json() =
    JSONObject()
        .put("machine", target.machine)
        .put("session", target.id)
        .put("title", title)
        .put("project", project)
        .put("state", state.name)
        .put("status", status)
        .put("line", line)
        .put("pinnedAt", pinnedAt)
        .put("pinPosition", pinPosition)
        .put("pinKey", pinKey)
        .put("unread", unread)
        .put("at", at)
        .put("away", away)

private fun WidgetLimit.json() =
    JSONObject()
        .put("agent", agent)
        .put("name", name)
        .put("left", left ?: -1.0)
        .put("resetsAt", resetsAt ?: 0)
        .put("readAt", readAt)
        .put("current", current)
        .put("machine", machine)
        .put("accountKey", accountKey)

private fun <T> Known<T>.json(item: (T) -> JSONObject) =
    JSONObject()
        .put("at", at)
        .put("live", live)
        .put(
            "computers",
            if (computers.isEmpty()) null
            else
                JSONObject().also { all ->
                    for ((id, read) in computers) all.put(
                        id,
                        JSONObject().put("at", read.at).put("live", read.live),
                    )
                },
        )
        .put("open", if (open.isEmpty()) null else JSONArray(open))
        .put("items", JSONArray().also { array -> items.forEach { array.put(item(it)) } })

private fun <T> JSONObject?.known(most: Int = Int.MAX_VALUE, read: (JSONObject) -> T): Known<T> {
    if (this == null) return Known()
    val array = optJSONArray("items") ?: JSONArray()
    val items =
        (0 until minOf(array.length(), most)).mapNotNull {
            array.optJSONObject(it)?.let(read)
        }
    val all = optJSONObject("computers")
    val computers =
        all?.keys()
            ?.asSequence()
            ?.associateWith { id ->
                val read = all.getJSONObject(id)
                ComputerRead(read.optLong("at"), read.optBoolean("live"))
            }
            .orEmpty()
    val unanswered = optJSONArray("open") ?: JSONArray()
    val open = List(unanswered.length()) { unanswered.getString(it) }.toSet()
    return Known(items, optLong("at"), optBoolean("live"), computers, open)
}

private fun JSONObject.session(mask: (String) -> String) =
    WidgetSession(
        NoticeDestination(getString("machine"), getString("session")),
        mask(getString("title")),
        mask(getString("project")),
        SessionState.entries.find { it.name == getString("state") } ?: SessionState.IDLE,
        getString("status"),
        if (has("line")) mask(getString("line")) else null,
        if (has("pinnedAt")) getLong("pinnedAt") else null,
        getBoolean("unread"),
        getLong("at"),
        optBoolean("away"),
        if (has("pinPosition")) getInt("pinPosition") else null,
        if (has("pinKey")) getString("pinKey") else null,
    )

private fun JSONObject.limit() =
    WidgetLimit(
        getString("agent"),
        getString("name"),
        optDouble("left", -1.0).takeIf { it in 0.0..100.0 },
        optLong("resetsAt").takeIf { it > 0 },
        if (has("readAt")) getLong("readAt") else null,
        optBoolean("current"),
        if (has("machine")) getString("machine") else null,
        if (has("accountKey")) getString("accountKey") else null,
    )

/** Keeps what the widgets show in a file, so they show it after the app has stopped. */
internal class WidgetStore(private val file: File) {
    fun read(): WidgetState {
        if (!file.isFile || file.length() > MOST_WIDGET_BYTES) return WidgetState()
        return try {
            val root = JSONObject(file.readText())
            var changed = false
            fun masked(text: String) = hideKeys(text).also { if (it != text) changed = true }
            val state =
                WidgetState(
                    root.optJSONObject("sessions").known(MOST_CANDIDATES) { it.session(::masked) },
                    root.optJSONObject("limits").known { it.limit() },
                )
            if (changed) write(state)
            state
        } catch (_: JSONException) {
            WidgetState()
        }
    }

    fun write(state: WidgetState, choices: Collection<WidgetChoice> = emptyList()): Boolean {
        val sessions = state.sessions
        fun encode(items: List<WidgetSession>, limits: Known<WidgetLimit> = state.limits) =
            JSONObject()
                .put("sessions", sessions.copy(items = items).json { it.json() })
                .put("limits", limits.json { it.json() })
                .toString()
        val text = encode(sessions.items)
        if (text.encodeToByteArray().size <= MOST_WIDGET_BYTES) return file.replaceWith(text)

        val priority =
            (choices + WidgetChoice()).distinct().map { choice ->
                choice.shown(sessions.items, sessions.at, includeAway = true)
            }
        val ordered = priority.flatMap { it.asking } + priority.flatMap { it.rows } + sessions.items
        val empty = encode(emptyList(), Known(at = Long.MAX_VALUE, open = state.limits.open))
        var left = MOST_WIDGET_BYTES - empty.encodeToByteArray().size
        fun fits(row: JSONObject): Boolean {
            val bytes = row.toString().encodeToByteArray().size + 1
            if (bytes > left) return false
            left -= bytes
            return true
        }
        val limits =
            state.limits.items
                .takeWhile { fits(it.json()) }
                .knownLimits()
                .copy(open = state.limits.open)
        val kept = ordered.distinct().filter { fits(it.json()) }.toSet()
        return file.replaceWith(encode(sessions.items.filter { it in kept }, limits))
    }
}

/** Writes the whole of [text] or leaves the file as it was. */
internal fun File.replaceWith(text: String): Boolean {
    val next = File(parentFile, "$name.new")
    try {
        next.writeText(text)
        return next.renameTo(this)
    } catch (_: IOException) {
        return false
    } finally {
        if (next.isFile) next.delete()
    }
}
