package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus

internal class MachineSessions(
    val link: MachineLink,
    name: String,
    parent: CoroutineScope,
    project: MutableStateFlow<String?>,
    worker: CoroutineDispatcher = Dispatchers.Default,
    val machineId: String = name,
    val drafts: Drafts = Drafts(),
) {
    internal val scope = parent + SupervisorJob(parent.coroutineContext.job)
    val actions = SessionActions(link, name, scope, worker)
    val selected = MutableStateFlow<String?>(null)

    val connection
        get() = link.state.value as? Connected

    val agents = AgentList(this)
    private val composers = mutableMapOf<String, ComposerState>()
    var composer by mutableStateOf<ComposerState?>(null)
        private set

    private val opened = MutableStateFlow<TimelineStore?>(null)
    val timeline = opened.asStateFlow()
    private val retryStore = MutableStateFlow<TimelineStore?>(null)

    fun reopen(store: TimelineStore) {
        if (store === opened.value) retryStore.value = store
    }

    init {
        scope.launch {
            combine(selected, link.state, ::Pair).collect { (id, state) ->
                if (id != null && state is Connected) agents.refresh(state)
            }
        }
        scope.launch {
            combine(selected, link.directory.snapshot, link.state, ::Triple).collect {
                (id, snapshot, state) ->
                val epoch = snapshot.cursor?.epoch
                fun session(key: String) =
                    snapshot.entities[EntityKey("session", key)]?.data as? EntityData.Session
                composers.entries.removeAll { (key, controls) ->
                    val row = session(key)
                    val summary = row?.request?.takeIf { row.state == SessionState.NEEDS_YOU }
                    val removed = controls.epoch != epoch || row == null
                    if (removed || controls.request?.summary != summary) {
                        controls.request?.leave()
                        controls.request = null
                    }
                    removed
                }
                val row = id?.let(::session)
                val controls =
                    if (id != null && row != null && epoch != null)
                        composers.getOrPut(id) { ComposerState(this@MachineSessions, id, epoch) }
                    else null
                if (composer !== controls) composer?.request?.leave()
                composer = controls
                if (
                    controls != null && row?.state == SessionState.NEEDS_YOU && row.request != null
                ) {
                    val request =
                        controls.request
                            ?: PendingRequest(controls, checkNotNull(row.request)).also {
                                controls.request = it
                            }
                    request.connect(state as? Connected)
                }
            }
        }
        scope.launch {
            timeline.collectLatest { store ->
                store?.snapshot?.collect {
                    composers[store.session]?.request?.checkTimeline()
                }
            }
        }
        scope.launch {
            combine(selected, link.directory.snapshot, retryStore, ::Triple).collect {
                (id, directory, retry) ->
                val filter = project.value
                if (
                    filter != null &&
                        directory.cursor != null &&
                        EntityKey("project", filter) !in directory.entities
                ) {
                    project.compareAndSet(filter, null)
                }
                val store = opened.value
                if (store?.session == id && (store == null || retry !== store)) return@collect
                retryStore.compareAndSet(retry, null)
                opened.value = null
                store?.close()
                opened.value =
                    if (id != null && EntityKey("session", id) in directory.entities)
                        actions.open(id)
                    else null
            }
        }
    }

    fun cancel() = scope.cancel()
}
