package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

private const val MOST_PAUSES = 200

/**
 * When the person put away what a pause had stopped, by connection and project. It stays on this
 * phone, for the projects where that was last.
 */
internal class KeptPauses(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("project-pauses", scope, context, io)
    private var times by mutableStateOf(emptyMap<String, Long>())

    var ready by mutableStateOf(context == null)
        private set

    suspend fun load() {
        val stored =
            store
                .read { file ->
                    file.all.mapNotNull { (key, at) -> (at as? Long)?.let { key to it } }
                }
                .orEmpty()
        times = stored.toMap() + times
        ready = true
        dropOld()
    }

    fun hidden(machine: String, project: String) = key(machine, project) in times

    fun putAway(machine: String, project: String, at: Long) {
        val key = key(machine, project)
        times = times + (key to at)
        store.save { putLong(key, at) }
        dropOld()
    }

    fun forget(machine: String, finished: (String) -> Boolean = { true }) {
        if (times.isEmpty()) return
        val prefix = key(machine, "")
        drop(times.keys.filter { it.startsWith(prefix) && finished(it.removePrefix(prefix)) })
    }

    private fun dropOld() =
        drop(times.entries.sortedByDescending { it.value }.drop(MOST_PAUSES).map { it.key })

    private fun drop(keys: List<String>) {
        if (keys.isEmpty()) return
        times = times - keys.toSet()
        store.save { keys.forEach(::remove) }
    }

    private fun key(machine: String, project: String) = "$machine\n$project"
}
