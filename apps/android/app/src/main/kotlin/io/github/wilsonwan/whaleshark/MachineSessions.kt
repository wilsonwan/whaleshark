package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityKey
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
) {
    private val scope = parent + SupervisorJob(parent.coroutineContext.job)
    val actions = SessionActions(link, name, scope, worker)
    val selected = MutableStateFlow<String?>(null)

    private val opened = MutableStateFlow<TimelineStore?>(null)
    val timeline = opened.asStateFlow()
    private val retryStore = MutableStateFlow<TimelineStore?>(null)

    fun reopen(store: TimelineStore) {
        if (store === opened.value) retryStore.value = store
    }

    init {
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
