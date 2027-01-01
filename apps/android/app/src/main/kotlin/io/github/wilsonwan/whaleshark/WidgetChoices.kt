package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.SessionState
import java.io.File
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** The sessions a widget can have rows for, in the order of the rows. */
internal enum class WidgetRows(val title: String, val detail: String? = null) {
    NEEDS_YOU("Those that need you", "Without this, only their number is at the top"),
    PINNED("Pinned"),
    RUNNING("Running"),
    FINISHED("Recently finished", "In the last 24 hours"),
}

/**
 * What the person chose for one placed widget. Computers and agents are kept as the ones left out,
 * so that a new one is shown.
 */
internal data class WidgetChoice(
    val rows: Set<WidgetRows> = setOf(WidgetRows.PINNED, WidgetRows.RUNNING),
    val withoutComputers: Set<String> = emptySet(),
    val withoutAgents: Set<String> = emptySet(),
)

internal fun <T> Set<T>.with(item: T, wanted: Boolean) = if (wanted) this + item else this - item

internal class SessionsShown(val asking: List<WidgetSession>, val rows: List<WidgetSession>)

/** What a widget with this choice shows of [sessions]. The one that asked first leads. */
internal fun WidgetChoice.shown(
    sessions: List<WidgetSession>,
    now: Long,
    includeAway: Boolean = false,
): SessionsShown {
    val mine = sessions.filter { it.target.machine !in withoutComputers }
    val newest = mine.sortedByDescending { it.at }
    val asking =
        mine
            .filter { it.state == SessionState.NEEDS_YOU && (includeAway || !it.away) }
            .sortedBy { it.at }
    val chosen =
        WidgetRows.entries
            .filter { it in rows }
            .flatMap { kind ->
                when (kind) {
                    WidgetRows.NEEDS_YOU -> asking
                    WidgetRows.PINNED ->
                        newest
                            .filter { it.pinnedAt != null }
                            .sortedWith(
                                compareBy<WidgetSession> { it.pinPosition ?: -1 }
                                    .thenByDescending { it.pinnedAt }
                                    .thenBy { it.pinKey }
                            )
                    WidgetRows.RUNNING ->
                        newest.filter { it.state == SessionState.WORKING }.sortedBy { it.away }
                    WidgetRows.FINISHED -> newest.filter { it.state.recentlyFinished(it.at, now) }
                }
            }
    return SessionsShown(asking, chosen.distinctBy { it.target }.take(MOST_WIDGET_ROWS))
}

private const val MOST_CHOICE_BYTES = 64 * 1024L

/** Keeps the choices of the placed widgets by the id that Android gave each. */
internal class WidgetChoiceStore(private val file: File) {
    fun read(): Map<Int, WidgetChoice> = synchronized(guard) { load() }

    fun save(id: Int, choice: WidgetChoice) = synchronized(guard) { store(load() + (id to choice)) }

    fun forget(ids: Set<Int>) =
        synchronized(guard) {
            val all = load()
            if (all.keys.any { it in ids }) store(all - ids)
        }

    private fun load(): Map<Int, WidgetChoice> {
        if (!file.isFile || file.length() > MOST_CHOICE_BYTES) return emptyMap()
        return try {
            val root = JSONObject(file.readText())
            root
                .keys()
                .asSequence()
                .mapNotNull { key ->
                    key.toIntOrNull()?.let { it to root.getJSONObject(key).choice() }
                }
                .toMap()
        } catch (_: JSONException) {
            emptyMap()
        }
    }

    private fun store(choices: Map<Int, WidgetChoice>): Boolean {
        val root = JSONObject()
        for ((id, choice) in choices) root.put(id.toString(), choice.json())
        return file.replaceWith(root.toString())
    }

    private companion object {
        val guard = Any()
    }
}

private fun WidgetChoice.json() =
    JSONObject()
        .put("rows", JSONArray(rows.map { it.name }))
        .put("withoutComputers", JSONArray(withoutComputers))
        .put("withoutAgents", JSONArray(withoutAgents))

private fun JSONObject.choice(): WidgetChoice {
    val names = texts("rows")
    return WidgetChoice(
        WidgetRows.entries.filter { it.name in names }.toSet(),
        texts("withoutComputers"),
        texts("withoutAgents"),
    )
}

private fun JSONObject.texts(name: String): Set<String> {
    val array = getJSONArray(name)
    return (0 until array.length()).map(array::getString).toSet()
}
