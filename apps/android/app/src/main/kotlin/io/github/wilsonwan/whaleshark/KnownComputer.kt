package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.SubagentPlace
import io.github.wilsonwan.whaleshark.protocol.SubagentStatus

/** What the app knows of the computer where a subagent works, and of its session there. */
internal data class KnownComputer(
    val connection: String,
    val sessions: MachineSessions?,
    val hasSession: Boolean,
    val sessionTitle: String?,
    val connected: Boolean,
    val away: Boolean,
    val needsYou: Boolean,
) {
    val canStop
        get() = hasSession && connected
}

@Composable
internal fun knownComputer(on: SubagentPlace): KnownComputer? {
    val same =
        LocalServers.current
            .filter { it.serverId == on.computer }
            .map { machine ->
                key(machine.entry.id) {
                    val source = machine.source()
                    val session = source.directory.session(on.session)
                    KnownComputer(
                        source.id,
                        source.sessions,
                        session != null,
                        session?.let(source.directory::sessionRow)?.title,
                        source.connected != null,
                        source.away,
                        session?.let(source.directory::sessionRow)?.session?.subagentState ==
                            SubagentState.ASKS,
                    )
                }
            }
    return same.find { it.canStop }
        ?: same.find { it.hasSession }
        ?: same.find { it.connected }
        ?: same.firstOrNull()
}

/** The name of the other computer, and that it is away while that matters. */
internal fun ItemContent.Subagent.placeWords(computer: KnownComputer?): String? {
    val name = on?.name?.oneLine()?.ifEmpty { "Another computer" } ?: return null
    return if (status == SubagentStatus.RUNNING && computer?.away == true) "$name is away" else name
}
