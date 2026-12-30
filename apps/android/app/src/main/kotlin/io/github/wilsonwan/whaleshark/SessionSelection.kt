package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal fun HomeSource.target(
    row: SessionRow,
    now: Long,
    fromArchive: Boolean = false,
): RowTarget? {
    val machine = sessions ?: return null
    val connection = connected ?: return null
    val epoch = directory.cursor?.epoch ?: return null
    return RowTarget(machine, connection, epoch, row, row.session.section(now), fromArchive)
}

internal class SessionSelection {
    private var checked by mutableStateOf<Map<SessionAt, RowTarget?>?>(null)
    val selecting
        get() = checked != null

    var busy by mutableStateOf(false)
        private set

    var result by mutableStateOf<ListResult?>(null)
        private set

    fun begin() {
        if (!busy) checked = emptyMap()
    }

    fun close() {
        checked = null
    }

    fun contains(at: SessionAt) = checked?.containsKey(at) == true

    fun toggle(at: SessionAt, target: RowTarget?) {
        if (busy) return
        val previous = checked.orEmpty()
        checked = if (at in previous) previous - at else previous + (at to target)
    }

    fun all(rows: List<HomeRow>, sources: Map<String, HomeSource>, now: Long) {
        if (!selecting || busy) return
        val previous = checked.orEmpty()
        checked = rows.associate {
            it.at to
                if (it.at in previous) previous[it.at]
                else sources[it.connection]?.target(it.row, now)
        }
    }

    fun choices(
        rows: List<HomeRow>,
        sources: Map<String, HomeSource>,
        now: Long,
    ): SelectedSessions {
        val picked = checked.orEmpty()
        val selected = rows.filter { it.at in picked }.distinctBy { it.at }
        val families = mutableMapOf<String, SessionBranches>()
        val available = selected.mapNotNull { row ->
            val before = picked[row.at] ?: return@mapNotNull null
            val source = sources[row.connection] ?: return@mapNotNull null
            val target = source.target(row.row, now) ?: return@mapNotNull null
            if (
                source.id != row.connection ||
                    target.machine.machineId != row.connection ||
                    target.machine !== before.machine ||
                    target.connection !== before.connection ||
                    target.epoch != before.epoch ||
                    !target.row.sameSession(before.row) ||
                    target.directory() == null ||
                    target.machine.rowActions.busy(row.row.id) ||
                    target.machine.moving.busy(row.row.id)
            )
                return@mapNotNull null
            val tree = families.getOrPut(row.connection) { SessionBranches(source.directory) }
            SelectedRow(row.at, target, tree.below(row.row.id), tree.unresolved.isNotEmpty())
        }
        return SelectedSessions(selected.mapTo(mutableSetOf()) { it.at }, available)
    }

    fun submit(scope: CoroutineScope, batch: SessionBatch, until: Long? = null) {
        if (busy || !selecting || batch.targets.isEmpty()) return
        close()
        run(scope) { batch.applyToRows(until) }
    }

    fun undo(scope: CoroutineScope, last: ListResult) {
        if (busy || result !== last || !last.undoable) return
        run(scope) { last.undo() }
    }

    private fun run(scope: CoroutineScope, apply: suspend () -> ListResult?) {
        busy = true
        result = null
        scope.launch {
            try {
                result = apply()
            } finally {
                busy = false
            }
        }
    }

    fun dismiss(last: ListResult) {
        if (result === last) result = null
    }
}

internal class SessionBranches(directory: DirectorySnapshot) {
    private val children = mutableMapOf<String, MutableList<SessionRow>>()
    val unresolved = mutableMapOf<String, String?>()

    init {
        for (entity in directory.entities.values) {
            val session = entity.data as? EntityData.Session ?: continue
            if (session.parent == null) continue
            val above = parents(entity.id, directory::parentOf)
            if (
                session.archivedAt == null &&
                    (above == null || directory.session(above.last()) == null)
            )
                unresolved[entity.id] = above?.last()
            val row = directory.sessionRow(entity) ?: continue
            for (parent in above.orEmpty()) children.getOrPut(parent) { mutableListOf() }.add(row)
        }
    }

    fun below(id: String): List<SessionRow> = children[id].orEmpty()
}

internal fun SessionRow.canArchive(machine: MachineSessions) =
    !session.running &&
        session.hold == null &&
        !session.move.blocksWriting &&
        !machine.moving.busy(id) &&
        !machine.rowActions.busy(id)

internal fun SessionRow.groupReady(below: List<SessionRow>, machine: MachineSessions) =
    !session.running &&
        session.hold == null &&
        below.none { it.session.archivedAt == session.archivedAt && !it.canArchive(machine) }

internal class SelectedRow(
    val at: SessionAt,
    val target: RowTarget,
    val below: List<SessionRow>,
    val missing: Boolean,
) {
    val active = below.filter { it.session.archivedAt == null }
    val above =
        parents(target.row.id, target.machine.link.directory.snapshot.value::parentOf).orEmpty()
    val choices =
        target.row.choices(target.section).filter {
            (it != RowAction.ARCHIVE && it != RowAction.UNARCHIVE) ||
                target.row.groupReady(below, target.machine)
        }
}

internal class SelectedSessions(
    private val selected: Set<SessionAt>,
    private val rows: List<SelectedRow>,
) {
    val count
        get() = selected.size

    fun batch(action: RowAction): SessionBatch {
        val eligible = rows.filter { action in it.choices }
        val targets =
            when (action) {
                RowAction.PIN -> eligible.asReversed()
                RowAction.ARCHIVE -> {
                    val ids = eligible.mapTo(mutableSetOf()) { it.at }
                    eligible.filter { row ->
                        row.above.none { SessionAt(row.at.connection, it) in ids }
                    }
                }
                RowAction.UNARCHIVE -> eligible.sortedBy { it.above.size }
                else -> eligible
            }
        return SessionBatch(action, selected, eligible.size, targets)
    }
}

internal class SessionBatch(
    val action: RowAction,
    val selected: Set<SessionAt>,
    val eligible: Int,
    val targets: List<SelectedRow>,
) {
    val manualWake
        get() = targets.isNotEmpty() && targets.all { it.target.manualWake }

    val label
        get() = if (eligible == selected.size) action.label else "${action.label} ($eligible)"

    val warning: String?
        get() =
            archiveWarning(
                targets.sumOf { it.active.size },
                targets.any { it.missing },
            )
}
