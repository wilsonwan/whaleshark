package io.github.wilsonwan.whaleshark

import java.io.File
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** One limit window as the usage widget shows it. [left] is the share not used yet, 0 to 100. */
internal data class WidgetLimit(
    val agent: String,
    val name: String,
    val left: Double?,
    val resetsAt: Long?,
)

/**
 * What a widget shows and when it was read. [at] is 0 until something was read; [live] says whether
 * a connection was up when it was written.
 */
internal data class Known<T>(
    val items: List<T> = emptyList(),
    val at: Long = 0,
    val live: Boolean = false,
)

internal data class WidgetState(
    val sessions: Known<LiveSession> = Known(),
    val limits: Known<WidgetLimit> = Known(),
)

/**
 * The sessions to show after a read: fresh ones from the connections that are up, the last known
 * ones from those that are not, and nothing from connections that were removed.
 */
internal fun mergeSessions(
    known: Known<LiveSession>,
    fresh: Map<String, List<LiveSession>>,
    machines: Set<String>,
    now: Long,
): Known<LiveSession> {
    if (fresh.isEmpty())
        return known.copy(
            items = known.items.filter { it.target.machine in machines },
            live = false,
        )
    val kept = known.items.filter { it.target.machine in machines && it.target.machine !in fresh }
    val (asking, rest) = (fresh.values.flatten() + kept).partition { it.needsYou }
    return Known((asking + rest).take(MOST_WIDGET_ROWS), now, live = true)
}

/** At most this many rows are kept, as more do not fit on a home screen. */
internal const val MOST_WIDGET_ROWS = 20

/** The largest widget file read back; a bigger one is ignored as damaged. */
private const val MOST_WIDGET_BYTES = 256 * 1024L

private fun LiveSession.json() =
    JSONObject()
        .put("machine", target.machine)
        .put("session", target.session)
        .put("title", title)
        .put("project", project)
        .put("connection", connection)
        .put("status", status)
        .put("needsYou", needsYou)

private fun WidgetLimit.json() =
    JSONObject()
        .put("agent", agent)
        .put("name", name)
        .put("left", left ?: -1.0)
        .put("resetsAt", resetsAt ?: 0)

private fun <T> Known<T>.json(item: (T) -> JSONObject) =
    JSONObject()
        .put("at", at)
        .put("live", live)
        .put("items", JSONArray().also { array -> items.forEach { array.put(item(it)) } })

private fun <T> JSONObject?.known(read: (JSONObject) -> T): Known<T> {
    if (this == null) return Known()
    val array = optJSONArray("items") ?: JSONArray()
    val items =
        (0 until minOf(array.length(), MOST_WIDGET_ROWS)).mapNotNull {
            array.optJSONObject(it)?.let(read)
        }
    return Known(items, optLong("at"), optBoolean("live"))
}

private fun JSONObject.session() =
    LiveSession(
        NoticeDestination(getString("machine"), getString("session")),
        getString("title"),
        getString("project"),
        getString("connection"),
        getString("status"),
        getBoolean("needsYou"),
    )

private fun JSONObject.limit() =
    WidgetLimit(
        getString("agent"),
        getString("name"),
        optDouble("left", -1.0).takeIf { it in 0.0..100.0 },
        optLong("resetsAt").takeIf { it > 0 },
    )

/** Keeps what the widgets show in a file, so they show it after the app has stopped. */
internal class WidgetStore(private val file: File) {
    fun read(): WidgetState {
        if (!file.isFile || file.length() > MOST_WIDGET_BYTES) return WidgetState()
        return try {
            val root = JSONObject(file.readText())
            WidgetState(
                root.optJSONObject("sessions").known { it.session() },
                root.optJSONObject("limits").known { it.limit() },
            )
        } catch (_: JSONException) {
            WidgetState()
        }
    }

    fun write(state: WidgetState) {
        val root =
            JSONObject()
                .put("sessions", state.sessions.json { it.json() })
                .put("limits", state.limits.json { it.json() })
        val next = File(file.parentFile, file.name + ".new")
        next.writeText(root.toString())
        if (!next.renameTo(file)) next.delete()
    }
}
