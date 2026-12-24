package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.SHARED_PROJECTS

/**
 * Forgets what was shared about projects that no computer has. It waits until every computer is
 * connected and can tell, since a project may be on the one that is off.
 */
@Composable
internal fun ForgetUnusedProjects(machines: List<Machine>, list: ProjectsToBring) {
    val settings = LocalSharers.current.settings
    val waiting by list.all.collectAsState()
    val keys = machines.map { machine ->
        key(machine.entry.id) {
            val directory = machine.directory()
            val connection = machine.state() as? Connected
            directory
                .takeIf { it.cursor != null && SHARED_PROJECTS in connection?.features.orEmpty() }
                ?.projects()
                ?.mapNotNull { it.data.sharedKey }
        }
    }
    val inUse = (keys.filterNotNull().flatten() + waiting.map { it.key }).toSet()
    val canTell = keys.isNotEmpty() && null !in keys
    LaunchedEffect(settings, canTell, inUse) {
        if (canTell) settings.forgetUnusedProjects(inUse)
    }
}
