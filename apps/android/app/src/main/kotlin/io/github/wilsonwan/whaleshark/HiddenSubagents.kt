package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import io.github.wilsonwan.whaleshark.protocol.SessionState

internal val Subagent.identity: String
    get() =
        when (this) {
            is Subagent.Child -> "child:$key"
            is Subagent.Task -> {
                val on = content.on
                when {
                    on != null -> "away:${on.computer.length}:${on.computer}:${on.session}"
                    content.child != null -> "child:${content.child}"
                    else -> "task:$key"
                }
            }
        }

internal val Subagent.finished
    get() =
        state >= SubagentState.DONE &&
            (this !is Subagent.Child || row.session.state != SessionState.IDLE)

@Stable
internal class HiddenSubagents(machine: MachineSessions, session: String, context: Context) {
    private val store =
        OrderedPreferences("hidden-subagents", machine.scope, context, machine.worker)
    private val key = "${machine.machineId.length}:${machine.machineId}:$session"
    private var ids by mutableStateOf(emptySet<String>())
    var loaded by mutableStateOf(false)
        private set

    suspend fun load() {
        val saved = store.read { it.getStringSet(key, null)?.toSet() }.orEmpty()
        ids = ids + saved
        loaded = true
        if (ids != saved) save()
    }

    private fun save() {
        val snapshot = ids
        if (loaded) store.save { putStringSet(key, snapshot) }
    }

    fun hide(entry: Subagent) {
        if (!entry.finished) return
        ids = ids + entry.identity
        save()
    }

    fun restore(entry: Subagent) {
        if (entry.identity !in ids) return
        ids = ids - entry.identity
        save()
    }

    fun hidden(entry: Subagent) = entry.finished && entry.identity in ids
}

@Composable
internal fun rememberHiddenSubagents(machine: MachineSessions, session: String): HiddenSubagents {
    val context = LocalContext.current.applicationContext
    val hidden = remember(machine, session) { HiddenSubagents(machine, session, context) }
    LaunchedEffect(hidden) { hidden.load() }
    return hidden
}
