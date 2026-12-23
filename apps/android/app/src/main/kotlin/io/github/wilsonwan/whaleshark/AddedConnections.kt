package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.setup.MachineSetup
import io.github.wilsonwan.whaleshark.setup.Progress
import io.github.wilsonwan.whaleshark.setup.SetupState
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first

/** The connections that were added and neither connected nor started an install since. */
internal class AddedConnections(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("added", scope, context, io)
    private var ids by mutableStateOf(emptySet<String>())

    suspend fun load() {
        ids += store.read { it.getStringSet(IDS, null).orEmpty().toSet() }.orEmpty()
    }

    fun holds(id: String) = id in ids

    fun add(id: String) {
        ids += id
        val all = ids
        store.save { putStringSet(IDS, all) }
    }

    /** Returns once the change is on the phone's storage. */
    suspend fun remove(id: String) {
        if (id !in ids) return
        ids -= id
        val all = ids
        store.write { putStringSet(IDS, all) }
    }

    private companion object {
        const val IDS = "ids"
    }
}

private sealed interface Next {
    data object Nothing : Next

    data class Install(val offer: SetupState.Ready) : Next
}

private fun next(state: MachineState?, setup: SetupState, progress: Progress): Next? {
    if (state is MachineState.Connected || progress.action == Operation.INSTALL) return Next.Nothing
    if ((state as? MachineState.NotInstalled)?.reason != NotInstalledReason.Missing) return null
    if (setup !is SetupState.Ready || !setup.canInstall) return null
    if (progress.action != null && progress.result == null) return null
    return if (setup.replaces) Next.Nothing else Next.Install(setup)
}

/**
 * Installs the server on the computer of a connection that was just added, at most once: the
 * connection leaves [added] before the install starts. Returns when there is nothing left to do.
 */
internal suspend fun installAdded(
    id: String,
    connection: MachineConnection,
    setup: MachineSetup,
    added: AddedConnections,
) {
    if (!added.holds(id)) return
    var refused: SetupState.Ready? = null
    while (true) {
        val next =
            combine(connection.attaches, setup.setupState, setup.progress) { attach, state, progress
                    ->
                    next(attach?.state, state, progress)
                }
                .first { it != null && (it !is Next.Install || it.offer !== refused) }
        added.remove(id)
        if (next !is Next.Install) return
        setup.install(next.offer)
        if (setup.progress.value.action == Operation.INSTALL) return
        refused = next.offer
    }
}
