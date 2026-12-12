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
    private val actions = SessionActions(link, name, scope, worker)
    val selected = MutableStateFlow<String?>(null)

    init {
        scope.launch {
            var store: TimelineStore? = null
            selected.combine(link.directory.snapshot, ::Pair).collect { (id, directory) ->
                val filter = project.value
                if (
                    filter != null &&
                        directory.cursor != null &&
                        EntityKey("project", filter) !in directory.entities
                ) {
                    project.compareAndSet(filter, null)
                }
                if (store?.session == id) return@collect
                store?.close()
                store =
                    if (id != null && EntityKey("session", id) in directory.entities)
                        actions.open(id)
                    else null
            }
        }
    }

    fun cancel() = scope.cancel()
}
