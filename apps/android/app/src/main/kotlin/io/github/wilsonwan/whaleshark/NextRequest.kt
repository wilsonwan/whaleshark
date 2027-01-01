package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private val DirectoryActivity.ready
    get() = current && !pending

private val EntityData.Session.waiting
    get() = request?.takeIf { archivedAt == null && state == SessionState.NEEDS_YOU }

private data class Waiting(
    val machine: String,
    val sessions: MachineSessions,
    val connection: Connected,
    val epoch: String,
    val id: String,
    val request: SessionRequest,
) {
    fun available(): Boolean {
        val pending = sessions.pendingRequest(id, epoch)
        return pending?.summary != request ||
            !pending.closed && !pending.busy && !pending.uncertainOn(connection)
    }

    fun resolve(shell: Shell): Machine? {
        val current = shell.machines.value?.find { it.entry.id == machine } ?: return null
        if (current.sessions !== sessions || sessions.connection !== connection) return null
        val directory = sessions.link.directory
        val snapshot = directory.snapshot.value
        if (!directory.activity.value.ready || snapshot.cursor?.epoch != epoch) return null
        val row = snapshot.session(id)?.data as? EntityData.Session
        return current.takeIf { row?.waiting == request && available() }
    }
}

internal val LocalAfterSend = compositionLocalOf<(() -> Unit)?> { null }

internal fun Shell.openAfterSend(
    current: Machine,
    session: String,
    pins: SessionPinOrder,
    open: (Machine, String) -> Unit,
) {
    val all = machines.value ?: return
    val byId = all.associateBy { it.entry.id }
    val directories = buildMap {
        for (machine in all) {
            val owner = machine.sessions ?: continue
            val directory = owner.link.directory
            if (owner.connection != null && directory.activity.value.ready)
                put(machine.entry.id, directory.snapshot.value)
        }
    }
    val computers = buildMap {
        for (machine in all) machine.serverId?.let { put(machine.entry.id, it) }
    }
    val rows = directories.flatMap { (id, directory) ->
        directory.sessions().map { HomeRow(id, it) }
    }
    val now = System.currentTimeMillis()
    val list = homeList(rows, now, across = SessionsAcross(directories, computers), pins = pins)
    var unread: HomeRow? = null
    for (row in list.waiting + list.recent) {
        if (row.connection == current.entry.id && row.row.id == session) continue
        val data = row.row.session
        val machine = byId.getValue(row.connection)
        val request = data.waiting
        if (request != null) {
            val owner = machine.sessions ?: continue
            val connection = owner.connection ?: continue
            val epoch = directories.getValue(row.connection).cursor?.epoch ?: continue
            val target = Waiting(row.connection, owner, connection, epoch, row.row.id, request)
            if (target.available()) return open(machine, row.row.id)
        }
        if (
            unread == null &&
                data.state == SessionState.DONE &&
                data.unread &&
                data.section(now) == Section.SESSIONS
        )
            unread = row
    }
    unread?.let { row -> open(byId.getValue(row.connection), row.row.id) }
}

private val requestOrder = compareBy<Waiting>({ it.request.at }, { it.id }, { it.machine })

@Composable
private fun HomeSource.waitingSessions(): List<Waiting> {
    val owner = sessions ?: return emptyList()
    val connection = connected ?: return emptyList()
    val epoch = directory.cursor?.epoch ?: return emptyList()
    val activity by owner.link.directory.activity.collectAsState()
    if (!activity.ready) return emptyList()
    return remember(owner, connection, directory) {
        directory.entities.values.mapNotNull { entity ->
            val row = entity.data as? EntityData.Session ?: return@mapNotNull null
            val request = row.waiting ?: return@mapNotNull null
            val hidden =
                when (val owner = directory.ownerOf(entity.id)) {
                    null -> false
                    is MissionOf -> directory.mission(owner.mission)?.archivedAt != null
                    is RunOf -> true
                }
            if (hidden) return@mapNotNull null
            Waiting(id, owner, connection, epoch, entity.id, request)
        }
    }
}

/** The request in another session that waits longest after the one shown. */
internal class NextRequest(
    private val key: Any,
    val count: Int,
    private val here: Boolean,
    private val compact: Boolean,
    val enabled: Boolean,
    val open: () -> Unit,
) {
    val waiting: String
        get() {
            val noun = if (count == 1) "session" else "sessions"
            return if (here) "$count other $noun waiting" else "$count $noun waiting"
        }

    val action
        get() =
            HeaderAction(key) { shape ->
                NextRequestButton(shape, this, labelled = !here && !compact)
            }

    val entry
        get() =
            MenuEntry(
                "Next request · $waiting",
                LineIcons.needsYou,
                enabled = enabled,
                tag = "next-request",
                act = open,
            )
}

@Composable
internal fun nextRequest(
    sources: List<HomeSource>,
    current: Machine?,
    session: String?,
    shell: Shell,
    compact: Boolean = false,
    open: (Machine, String) -> Unit,
): NextRequest? {
    val waiting = mutableListOf<Waiting>()
    for (source in sources) {
        val requests = key(source.id) { source.waitingSessions() }
        requests.filterTo(waiting) { it.available() }
    }
    waiting.sortWith(requestOrder)
    val index = waiting.indexOfFirst { it.machine == current?.entry?.id && it.id == session }
    val here = waiting.getOrNull(index)
    val others = if (here == null) waiting.size else waiting.size - 1
    if (others == 0) return null
    val next = waiting[(index + 1) % waiting.size]
    fun answering() =
        current?.sessions?.composer?.takeIf { it.id == session }?.request?.busy == true
    return NextRequest(next, others, session != null, compact, !answering()) {
        if (!answering() && (here == null || here.resolve(shell) != null))
            next.resolve(shell)?.let { open(it, next.id) }
    }
}

@Composable
private fun NextRequestButton(
    shape: Shape,
    next: NextRequest,
    labelled: Boolean,
) {
    val count = next.count
    val enabled = next.enabled
    val colors = LocalWhalesharkColors.current
    HeaderSurface(
        next.open,
        Modifier.sizeIn(minHeight = touchTarget, minWidth = touchTarget),
        Modifier.testTag("next-request").semantics {
            role = Role.Button
            if (!labelled) contentDescription = "Next request"
            stateDescription = next.waiting
        },
        enabled = enabled,
        shape = shape,
        color =
            if (enabled) colors[ColorTokens.statusApprBadgeBg]
            else MaterialTheme.colorScheme.surfaceContainerHighest,
        contentColor =
            if (enabled) colors[ColorTokens.statusApprBadgeFg]
            else MaterialTheme.colorScheme.onSurfaceVariant,
    ) {
        Row(
            Modifier.padding(
                horizontal = if (labelled) 16.dp else 9.dp,
                vertical = if (labelled) 8.dp else 0.dp,
            ),
            horizontalArrangement =
                Arrangement.spacedBy(if (labelled) 8.dp else 4.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(LineIcons.needsYou, contentDescription = null, Modifier.size(20.dp))
            if (labelled)
                Text(
                    "Next request",
                    Modifier.weight(1f, fill = false),
                    style = MaterialTheme.typography.labelLarge,
                )
            Text(
                if (count > 99) "99+" else "$count",
                Modifier.clearAndSetSemantics {},
                style = MaterialTheme.typography.labelLarge,
                maxLines = 1,
            )
        }
    }
}
