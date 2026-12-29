package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The sessions of a project. The [coordinators] are the one it has now and one it had before. */
internal class ProjectSessions(val coordinators: Set<String>, val threads: Set<String>) {
    operator fun contains(id: String) = id in coordinators || id in threads
}

/** The sessions of a project, with one pass over this directory. */
internal fun DirectorySnapshot.sessionsOf(detail: MissionDetail): ProjectSessions {
    val coordinators = mutableSetOf<String>()
    val threads = detail.parts.mapNotNullTo(mutableSetOf()) { it.session }
    val id = detail.mission.id
    for (entity in entities.values) {
        val of = (entity.data as? EntityData.Session)?.mission?.takeIf { it.id == id } ?: continue
        if (of.part == null) coordinators += entity.id else threads += entity.id
    }
    detail.mission.session?.let { coordinators += it }
    mission(id)?.session?.let { coordinators += it }
    return ProjectSessions(coordinators, threads - coordinators)
}

private val Schedule.writesTo
    get() = (target as? ScheduleTarget.Same)?.session

/** Whether the automation belongs to the project that has these [sessions]. */
internal fun Schedule.belongsTo(sessions: ProjectSessions) =
    listOfNotNull(madeBy, writesTo).any { it in sessions }

/** The thread that gets the messages of the automation, or else the one that made it. */
internal fun Schedule.threadIn(sessions: ProjectSessions): String? =
    listOfNotNull(writesTo, madeBy).find { it in sessions.threads }

/** What the tab says when its rows do not say everything. */
internal enum class ScheduledNote {
    OLD,
    LOADING,
    EMPTY,
    EMPTY_ARCHIVED,
    SOME_FAILED,
}

/** With [unread] or [failed], the details of some automations are not known. */
internal fun scheduledNote(
    rows: Boolean,
    unread: Boolean,
    failed: Boolean,
    connected: Boolean,
    archived: Boolean,
): ScheduledNote? =
    when {
        failed && connected -> ScheduledNote.SOME_FAILED
        rows -> null
        unread || failed -> ScheduledNote.LOADING.takeIf { connected }
        archived -> ScheduledNote.EMPTY_ARCHIVED
        else -> ScheduledNote.EMPTY
    }

internal class ScheduledRow(val row: AutomationRow, val thread: String?)

internal class Scheduled(
    val rows: List<ScheduledRow>,
    val note: ScheduledNote?,
    /** The ids of those whose details could not be read. */
    val failed: List<String>,
    /** Whether nothing is still on its way. */
    val settled: Boolean,
) {
    val arrangement
        get() = if (note == ScheduledNote.EMPTY) LastInTheMiddle else Arrangement.Top
}

/** Puts the last item in the middle of the space that the others leave free. */
private object LastInTheMiddle : Arrangement.Vertical {
    override fun Density.arrange(totalSize: Int, sizes: IntArray, outPositions: IntArray) {
        var used = 0
        for ((index, size) in sizes.withIndex()) {
            outPositions[index] = used
            used += size
        }
        if (sizes.isNotEmpty())
            outPositions[sizes.lastIndex] += ((totalSize - used) / 2).coerceAtLeast(0)
    }
}

private fun scheduledOf(
    source: HomeSource,
    book: AutomationBook,
    detail: MissionDetail,
    sessions: ProjectSessions,
): Scheduled {
    val directory = source.directory
    val all = book.lastRead(directory)
    val threads = mutableMapOf<String, String?>()
    val own = all.filter { automation ->
        val read = automation.detail?.takeIf { it.belongsTo(sessions) } ?: return@filter false
        threads[automation.id] = read.threadIn(sessions)?.let { directory.threadTitle(it, detail) }
        true
    }
    val (attention, on, off) = automationList(own.map { AutomationRow(source, it) })
    val rows = (attention + on + off).map { ScheduledRow(it, threads[it.automation.id]) }
    val failed = all.filter { it.failure != null }.map { it.id }
    val unread = directory.cursor == null || all.any { it.detail == null && it.failure == null }
    val archived = directory.mission(detail.mission.id)?.archivedAt != null
    val note =
        if (book.old) ScheduledNote.OLD
        else
            scheduledNote(
                rows.isNotEmpty(),
                unread,
                failed.isNotEmpty(),
                source.connected != null,
                archived,
            )
    return Scheduled(rows, note, failed, !unread)
}

private fun DirectorySnapshot.threadTitle(id: String, detail: MissionDetail) =
    (session(id)?.data as? EntityData.Session)?.title
        ?: detail.parts.find { it.session == id }?.title

/** The automations of the project, which are read while this is on the page. */
@Composable
internal fun rememberScheduled(view: MissionView, list: LazyListState): Scheduled {
    val book = view.sessions.automations
    LifecycleResumeEffect(book) {
        val leave = book.show()
        onPauseOrDispose { leave() }
    }
    val source = view.source
    val detail = view.detail
    val sessions = remember(source.directory, detail) { source.directory.sessionsOf(detail) }
    val scheduled by
        remember(book, source, detail) {
            derivedStateOf { scheduledOf(source, book, detail, sessions) }
        }
    KeepListPlace(list, scheduled.settled)
    return scheduled
}

/** Goes to the place where the person was once all rows are there again. */
@Composable
private fun KeepListPlace(list: LazyListState, settled: Boolean) {
    var index by rememberSaveable { mutableIntStateOf(0) }
    var offset by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(list, settled) {
        if (!settled) return@LaunchedEffect
        val moved = list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > 0
        if (!moved && (index > 0 || offset > 0)) list.scrollToItem(index, offset)
        snapshotFlow { list.firstVisibleItemIndex to list.firstVisibleItemScrollOffset }
            .collect { (item, by) ->
                index = item
                offset = by
            }
    }
}

internal fun LazyListScope.scheduled(view: MissionView, scheduled: Scheduled) {
    val book = view.sessions.automations
    if (book.failure != null) item("scheduled-failure") { AutomationFailure(book) }
    items(scheduled.rows, { "scheduled-${it.row.automation.id}" }, { "scheduled" }) {
        ScheduledLine(view, it)
    }
    when (scheduled.note) {
        null -> Unit
        ScheduledNote.OLD ->
            item("scheduled-old") {
                Column(missionSide.fillMaxWidth().padding(vertical = 16.dp)) {
                    Text(AUTOMATIONS_UPDATE)
                    UpdateHere({ it.entry.id == view.source.id })
                }
            }
        ScheduledNote.SOME_FAILED ->
            item("scheduled-unread") {
                Box(missionSide.padding(vertical = 8.dp)) {
                    FailureLine("Some automations could not be read.", "scheduled-retry") {
                        scheduled.failed.forEach(book::retry)
                    }
                }
            }
        else -> item("scheduled-note") { NothingScheduled(scheduled.note) }
    }
}

/** One part of the page, so that a screen reader says the change of its text once. */
@Composable
private fun NothingScheduled(note: ScheduledNote) =
    Box(
        Modifier.fillMaxWidth().testTag("scheduled-note").semantics(mergeDescendants = true) {
            liveRegion = LiveRegionMode.Polite
        }
    ) {
        if (note == ScheduledNote.EMPTY)
            Quiet(LineIcons.calendarClock, "Nothing is scheduled yet") {
                Text(
                    "What you ask the coordinator to do regularly shows up here.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        else
            Box(missionSide.padding(vertical = 16.dp)) {
                QuietWords(
                    if (note == ScheduledNote.LOADING) "Loading automations…"
                    else "This project has no automations."
                )
            }
    }

@Composable
private fun ScheduledLine(view: MissionView, scheduled: ScheduledRow) {
    val row = scheduled.row
    val id = row.automation.id
    val book = view.sessions.automations
    val words = rememberTimeWords()
    val open by rememberUpdatedState(view.doors.automation)
    val time = row.automation.detail?.time?.let(words::time)
    val about = listOfNotNull(time, scheduled.thread?.oneLine()).joinToString(" · ")
    AutomationLine(
        row.look(about, words, view.now, view.row.archivedAt == null),
        selected = false,
        maxOf(2, rowLines()),
        { book.turn(id, it) },
    ) {
        open(id)
    }
}

/**
 * The page of an automation inside the project [mission], over its overview, and the form over that
 * page. All three have the id of their connection in front. It is [behind] a session that was
 * opened from the page, because Back leads there again.
 */
internal data class ProjectAutomation(
    val mission: String,
    val page: String?,
    val form: String?,
    val behind: Boolean = false,
) {
    /** The pages over the overview, from the lowest. */
    val routes
        get() =
            listOfNotNull(page?.let { "$PAGE_IN_PROJECT$it" }, form?.let { "$FORM_IN_PROJECT$it" })

    companion object {
        val saver =
            listSaver<ProjectAutomation?, Any?>(
                { it?.run { listOf(mission, page, form, behind) }.orEmpty() },
                { saved ->
                    (saved.getOrNull(0) as? String)?.let {
                        ProjectAutomation(
                            it,
                            saved.getOrNull(1) as? String,
                            saved.getOrNull(2) as? String,
                            saved.getOrNull(3) as? Boolean == true,
                        )
                    }
                },
            )
    }
}

internal const val PAGE_IN_PROJECT = "project-automation/"
internal const val FORM_IN_PROJECT = "project-automation-form/"
