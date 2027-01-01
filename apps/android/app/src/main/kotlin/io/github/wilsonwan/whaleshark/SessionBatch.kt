package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.sessions.SessionResult

private fun DirectorySnapshot.row(id: String) = session(id)?.let(::sessionRow)

private fun SessionRow.unchanged(row: SessionRow) =
    sameSession(row) &&
        session.lastActivity == row.session.lastActivity &&
        session.archivedAt == row.session.archivedAt &&
        session.pinnedAt == row.session.pinnedAt &&
        session.snoozedUntil == row.session.snoozedUntil &&
        session.wokeAt == row.session.wokeAt &&
        session.state == row.session.state &&
        !row.session.move.blocksWriting

private fun DirectorySnapshot.sameBranch(
    root: SessionRow,
    expected: List<SessionRow>,
    machine: MachineSessions,
    undo: Boolean = false,
): Boolean {
    if (root.session.running || root.session.hold != null) return false
    val branches = SessionBranches(this)
    val known = expected.associateBy { it.id }
    if (undo) {
        val missing = branches.unresolved[root.id]
        for ((id, ancestor) in branches.unresolved) {
            if (id == root.id || id in known) continue
            if (missing == null || ancestor != missing) return false
        }
    }
    val active = branches.below(root.id).filter { it.session.archivedAt == null }
    return active.size == known.size &&
        active.all {
            it.canArchive(machine) && known[it.id]?.unchanged(it) == true
        }
}

private fun SessionRow.restoredFrom(before: DirectorySnapshot, stamp: Long?): Boolean {
    if (stamp == null || session.archivedAt != null || session.snoozedUntil != null) return false
    val old = before.row(id) ?: return session.created <= stamp
    return old.session.archivedAt == stamp && sameSession(old)
}

private fun SelectedRow.ready(
    action: RowAction,
    directory: DirectorySnapshot,
    current: SessionRow,
): Boolean {
    val previous = target.row
    if (
        current.session.archivedAt != previous.session.archivedAt ||
            current.session.section(System.currentTimeMillis()) != target.section
    )
        return false
    return when (action) {
        RowAction.ARCHIVE ->
            previous.unchanged(current) && directory.sameBranch(current, active, target.machine)
        RowAction.SNOOZE,
        RowAction.WAKE -> current.session.snoozedUntil == previous.session.snoozedUntil
        RowAction.PIN,
        RowAction.UNPIN -> current.session.pinnedAt == previous.session.pinnedAt
        RowAction.UNREAD,
        RowAction.UNARCHIVE -> true
        else -> false
    }
}

internal class ChangedRows(
    val selected: SelectedRow,
    val after: Map<String, SessionRow>,
    val picked: Set<String>,
) {
    val count
        get() = picked.size
}

private class SelectionReport {
    val failures = mutableListOf<String>()
    var skipped = 0

    fun accepted(
        reply: SessionResult<Unit>?,
        action: RowAction,
        target: RowTarget,
        count: Int = 1,
    ): Boolean {
        when (reply) {
            null -> skipped += count
            is SessionResult.Failure -> {
                skipped += count - 1
                val verb = if (action == RowAction.WAKE) "wake" else action.label.lowercase()
                failures +=
                    "Could not $verb “${target.row.isolatedTitle}” on ${target.machine.name.oneLine()}. ${reply.displayMessage()}"
            }
            is SessionResult.Success -> return true
        }
        return false
    }
}

internal suspend fun SessionBatch.applyToRows(until: Long?): ListResult {
    val report = SelectionReport()
    val changes = mutableListOf<ChangedRows>()
    val covered = mutableSetOf<SessionAt>()
    for (chosen in targets) {
        if (chosen.at in covered) continue
        val target = chosen.target
        lateinit var before: DirectorySnapshot
        val reply =
            target.machine.rowActions.changeSelected(target, action, until) { directory, row ->
                before = directory
                chosen.ready(action, directory, row)
            }
        if (!report.accepted(reply, action, target)) continue
        val directory = target.directory()
        val id = target.row.id
        val after = mutableMapOf<String, SessionRow>()
        val root = directory?.row(id)
        if (root != null && root.sameSession(target.row)) after[id] = root
        covered += chosen.at
        val picked = mutableSetOf(id)
        if (directory != null && root != null && id in after) {
            val members =
                when (action) {
                    RowAction.ARCHIVE ->
                        chosen.active.mapNotNull { old ->
                            directory.row(old.id)?.takeIf {
                                it.sameSession(old) &&
                                    it.session.archivedAt != null &&
                                    it.session.archivedAt == root.session.archivedAt
                            }
                        }
                    RowAction.UNARCHIVE ->
                        directory.subagents(id).filter {
                            it.restoredFrom(before, target.row.session.archivedAt)
                        }
                    else -> emptyList()
                }
            for (row in members) {
                after[row.id] = row
                val at = SessionAt(chosen.at.connection, row.id)
                if (at in selected && covered.add(at)) picked += row.id
            }
        }
        changes += ChangedRows(chosen, after, picked)
    }
    return ListResult(
        action,
        changes,
        until,
        covered.size,
        selected.size - covered.size - report.failures.size,
        report.failures,
    )
}

internal class ListResult(
    val action: RowAction,
    private val changes: List<ChangedRows>,
    private val until: Long?,
    val succeeded: Int,
    val skipped: Int,
    val failures: List<String>,
    undoing: Boolean = false,
) {
    val order = nextDone()
    val undoable = changes.isNotEmpty() && action != RowAction.UNREAD
    val restorablePins
        get() = changes.map { HomeRow(it.selected.at.connection, it.selected.target.row) }

    val text = buildString {
        val what =
            when {
                undoing -> "restored"
                action == RowAction.PIN -> "pinned"
                action == RowAction.UNPIN -> "unpinned"
                action == RowAction.ARCHIVE -> "archived"
                action == RowAction.UNARCHIVE -> "unarchived"
                action == RowAction.SNOOZE -> "snoozed"
                action == RowAction.WAKE -> "woken"
                else -> "marked as unread"
            }
        append(if (succeeded == 1) "1 session $what" else "$succeeded sessions $what")
        if (skipped > 0) append(", $skipped skipped")
        if (failures.isNotEmpty()) append(", ${failures.size} failed")
    }

    val warning
        get() =
            if (action == RowAction.UNARCHIVE)
                archiveWarning(
                    changes.sumOf { (it.after.size - 1).coerceAtLeast(0) },
                    changes.any { it.selected.missing },
                )
            else null

    suspend fun undo(): ListResult? {
        val report = SelectionReport()
        val ordered =
            if (action == RowAction.UNPIN || action == RowAction.UNARCHIVE) changes.asReversed()
            else changes
        var restored = 0
        for (change in ordered) {
            val target = change.selected.target
            val saved = change.after[target.row.id]
            if (saved == null) {
                report.skipped += change.count
                continue
            }
            val back =
                when (action) {
                    RowAction.WAKE -> RowAction.SNOOZE
                    RowAction.UNARCHIVE -> RowAction.ARCHIVE
                    else -> action.undo ?: continue
                }
            val previous = target.row.session
            val deadline = previous.snoozedUntil.takeIf { action == RowAction.WAKE }
            val restore = previous.pinnedAt.takeIf { action == RowAction.UNPIN }
            var archived = emptyList<SessionRow>()
            val answer =
                target.machine.rowActions.changeSelected(target, back, deadline, restore) {
                    directory,
                    live ->
                    val session = live.session
                    when (action) {
                        RowAction.ARCHIVE -> {
                            val stamp = saved.session.archivedAt
                            if (stamp == null || stamp != session.archivedAt) false
                            else {
                                archived =
                                    (listOf(target.row) + change.selected.active).filter {
                                        val current = directory.row(it.id)
                                        current != null &&
                                            current.sameSession(it) &&
                                            change.after[it.id]?.session?.archivedAt == stamp &&
                                            current.session.archivedAt == stamp
                                    }
                                true
                            }
                        }
                        RowAction.UNARCHIVE ->
                            saved.unchanged(live) &&
                                directory.sameBranch(
                                    live,
                                    change.after.values.filter { it.id != live.id },
                                    target.machine,
                                    undo = true,
                                )
                        RowAction.PIN ->
                            saved.session.pinnedAt != null &&
                                session.pinnedAt == saved.session.pinnedAt
                        RowAction.UNPIN -> session.pinnedAt == null && restore != null
                        RowAction.SNOOZE -> until != null && session.snoozedUntil == until
                        RowAction.WAKE ->
                            deadline != null &&
                                session.snoozedUntil == null &&
                                saved.unchanged(live)
                        else -> false
                    }
                }
            if (!report.accepted(answer, back, target, change.count)) continue
            if (action == RowAction.ARCHIVE) {
                report.skipped += 1 + change.selected.active.size - archived.size
                for (row in archived) {
                    if (report.restore(target, row) && row.id in change.picked) restored++
                }
            } else restored += change.count
        }
        if (report.skipped == 0 && report.failures.isEmpty()) return null
        return ListResult(
            action,
            emptyList(),
            null,
            restored,
            report.skipped,
            report.failures,
            undoing = true,
        )
    }
}

private suspend fun SelectionReport.restore(parent: RowTarget, before: SessionRow): Boolean {
    val current = parent.directory()?.row(before.id)
    if (current == null || current.session.archivedAt != null || !current.sameSession(before)) {
        skipped++
        return false
    }
    val target =
        RowTarget(parent.machine, parent.connection, parent.epoch, before, Section.SESSIONS)
    val actions = parent.machine.rowActions
    var restored = true
    val pin = before.session.pinnedAt
    if (pin != null && current.session.pinnedAt != pin) {
        val reply =
            actions.changeSelected(target, RowAction.PIN, restore = pin) { _, row ->
                row.session.pinnedAt == null && row.session.archivedAt == null
            }
        restored = accepted(reply, RowAction.PIN, target)
    }
    val wake = before.session.snoozedUntil ?: return restored
    if (wake <= System.currentTimeMillis() || current.session.snoozedUntil == wake) return restored
    val reply =
        actions.changeSelected(target, RowAction.SNOOZE, until = wake) { _, row ->
            row.session.archivedAt == null && row.session.snoozedUntil == null
        }
    return accepted(reply, RowAction.SNOOZE, target) && restored
}
