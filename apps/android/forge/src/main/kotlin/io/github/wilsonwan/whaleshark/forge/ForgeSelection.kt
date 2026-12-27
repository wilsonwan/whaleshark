package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.protocol.*

enum class PullTab {
    Overview,
    Activity,
    Files,
}

data class Selection(
    val redirected: Boolean = false,
    val outsideList: Boolean = false,
    val pull: PullDetail? = null,
    val retryMerge: Boolean = false,
    val section: PullTab = PullTab.Overview,
    val files: ChangedFiles? = null,
    val path: String? = null,
    val diff: ForgeDiff? = null,
    val since: String? = null,
    val runId: String? = null,
    val requestedJob: String? = null,
    val run: RunDetail? = null,
    val log: JobLog? = null,
)

data class JobLog(
    val job: String,
    val page: LogPage? = null,
    val query: String = "",
    val hits: LogMatches? = null,
    val index: Int = -1,
    val focus: Long? = null,
    val jump: Long = 0,
)

data class PatchRow(
    val line: DiffLine,
    val old: Long?,
    val new: Long?,
    val threads: List<ForgeThread>,
)

fun FileChange.rows(threads: List<ForgeThread>): List<PatchRow> {
    val positions =
        threads
            .filter { !it.outdated && it.path == path && it.line != null }
            .groupBy { it.side to it.line }
    return buildList {
        for (hunk in hunks.orEmpty()) {
            var old = hunk.oldStart
            var new = hunk.newStart
            for (line in hunk.lines) {
                val left = if (line.kind != LineKind.ADDED) old++ else null
                val right = if (line.kind != LineKind.REMOVED) new++ else null
                add(
                    PatchRow(
                        line,
                        left,
                        right,
                        positions["old" to left].orEmpty() + positions["new" to right].orEmpty(),
                    )
                )
            }
        }
    }
}

internal fun LogPage.contiguous(start: Long, count: Int): Boolean =
    lines.size <= count &&
        lines.withIndex().all { (i, l) -> l.line == start + i && l.line <= total }

internal fun Browser.lineAnchor(side: String, line: Long, extend: Boolean): Anchor? {
    val patch = selection.diff?.diff ?: return null
    if (line !in 1..Int.MAX_VALUE.toLong()) return null
    val start =
        if (extend) {
            val first = anchor?.takeIf { it.side == side && it.path == patch.path } ?: return null
            first.startLine ?: first.line
        } else null
    val choice = Anchor(patch.path, side, line.toInt(), start)
    if (!choice.valid) return null
    return choice.takeIf {
        patch.rows(emptyList()).any { (if (side == "old") it.old else it.new) == line }
    }
}
