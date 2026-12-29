package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ProjectRemoval
import java.util.Locale

internal data class RemovalLine(val text: String, val folders: List<String> = emptyList())

private fun count(count: Long, one: String, many: String) =
    if (count == 1L) "1 $one" else "%,d $many".format(Locale.US, count)

internal fun ProjectRemoval.lines(): List<RemovalLine> = buildList {
    fun line(count: Long, one: String, many: String) {
        if (count > 0) add(RemovalLine(count(count, one, many)))
    }
    line(
        sessions,
        "session will be deleted, archived ones included",
        "sessions will be deleted, archived ones included",
    )
    line(running, "running agent will be stopped", "running agents will be stopped")
    line(terminals, "open terminal will be closed", "open terminals will be closed")
    line(automations, "automation will be removed", "automations will be removed")
    line(variables, "saved variable will be deleted", "saved variables will be deleted")
    line(worktrees, "worktree will be removed", "worktrees will be removed")
    if (kept.count > 0) {
        val unlisted = kept.count - kept.listed.size
        add(
            RemovalLine(
                count(
                    kept.count,
                    "worktree will be kept on disk because it has unsaved work:",
                    "worktrees will be kept on disk because they have unsaved work:",
                ),
                kept.listed.map { it.folder } +
                    listOfNotNull(
                        "and %,d more".format(Locale.US, unlisted).takeIf { unlisted > 0 }
                    ),
            )
        )
    }
}
