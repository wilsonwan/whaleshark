package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal val missionSide = Modifier.padding(horizontal = 20.dp)

internal enum class MissionTab(val label: String) {
    NOW("Now"),
    DECISIONS("Decisions"),
    DONE("Done"),
    RULES("Rules"),
}

/** Where the pages of a project lead. */
internal class MissionDoors(
    val back: (() -> Unit)?,
    val session: (String) -> Unit,
    /**
     * Shows the chat, with these words in the message box unless they are null. Itself null while
     * there is no chat.
     */
    val chat: ((String?) -> Unit)?,
    val change: (() -> Unit)?,
)

/** What the parts of the overview share. */
internal class MissionView(
    val source: HomeSource,
    val sessions: MachineSessions,
    val desk: MissionDesk,
    val detail: MissionDetail,
    val row: EntityData.Mission,
    val doors: MissionDoors,
    val now: Long,
) {
    val id
        get() = desk.id

    val able
        get() = source.connected != null && !desk.busy

    fun session(id: String?) = id?.let { source.directory.session(it)?.data as? EntityData.Session }

    /** Opens the session [id], or null while the computer does not list it. */
    fun opens(id: String?): (() -> Unit)? =
        id?.takeIf { session(it) != null }?.let { { doors.session(it) } }
}

@Composable
internal fun MissionOverview(source: HomeSource, id: String, doors: MissionDoors) {
    val row = source.directory.mission(id)
    val sessions = source.sessions
    val desk = sessions?.missions?.desk(id)
    val detail = desk?.detail
    val now = clock(60_000)
    var tab by rememberSaveable { mutableStateOf(MissionTab.NOW) }
    if (sessions != null) DisposableEffect(sessions, id) { onDispose(sessions.missions.open(id)) }
    LaunchedEffect(tab, detail) { if (tab == MissionTab.DECISIONS) desk?.seen() }
    Page(
        row?.name ?: OF_PROJECT,
        doors.back,
        Modifier.testTag("overview"),
        menu =
            if (row == null || desk == null) emptyList()
            else missionMenu(row, desk, source.connected != null && !desk.busy, doors),
    ) {
        if (row == null || desk == null || detail == null) {
            Unread(source, desk)
            return@Page
        }
        val view = MissionView(source, sessions, desk, detail, row, doors, now)
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("overview-list"),
            contentPadding = PaddingValues(top = 12.dp, bottom = 24.dp),
        ) {
            item("goal") { Goal(view) }
            if (source.connected == null)
                item("connection") { Box(missionSide) { ConnectionStatus(source.state) } }
            desk.problem?.let { item("problem") { Problem(it, desk::dismissProblem) } }
            if (row.session == null && row.archivedAt == null)
                item("not-started") {
                    Box(missionSide) { QuietWords("The coordinator has not started yet.") }
                }
            item("tabs") { Tabs(row, tab) { tab = it } }
            when (tab) {
                MissionTab.NOW -> now(view)
                MissionTab.DECISIONS -> decisions(view)
                MissionTab.DONE -> done(view)
                MissionTab.RULES -> rules(view)
            }
        }
    }
}

private fun missionMenu(
    row: EntityData.Mission,
    desk: MissionDesk,
    able: Boolean,
    doors: MissionDoors,
): List<MenuEntry> {
    val archived = row.archivedAt != null
    val archive =
        MenuEntry(
            if (archived) "Bring back" else "Archive the project",
            LineIcons.archive,
            enabled = able,
            tag = "project-archive",
        ) {
            desk.act(Missions.archive(desk.id, !archived))
        }
    if (archived) return listOf(archive)
    return listOf(
        MenuEntry(
            "Change the project",
            LineIcons.pencil,
            enabled = able && desk.detail != null && doors.change != null,
            tag = "project-change",
            act = doors.change ?: {},
        ),
        archive,
    )
}

@Composable
private fun Unread(source: HomeSource, desk: MissionDesk?) =
    Column(missionSide.padding(vertical = 16.dp)) {
        val failure = desk?.failure
        when {
            source.sessions?.missions?.old == true -> Text(MISSIONS_UPDATE)
            source.connected == null -> ConnectionStatus(source.state)
            failure != null -> FailureLine(failure, "project-retry") { desk.retry() }
        }
    }

@Composable
internal fun Problem(message: String, dismiss: () -> Unit) =
    Row(missionSide.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).testTag("project-problem")) { MessageLine(message) }
        IconAction(LineIcons.x, "Dismiss", "dismiss-project-problem", onClick = dismiss)
    }

@Composable
private fun Goal(view: MissionView) {
    val row = view.row
    val plan = view.detail.mission.plan
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(missionSide.fillMaxWidth().padding(bottom = 8.dp), Arrangement.spacedBy(8.dp)) {
        if (row.archivedAt != null)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("This project is archived.", Modifier.weight(1f))
                Chip("Bring back", "project-bring-back", enabled = view.able) {
                    view.desk.act(Missions.archive(view.id, false))
                }
            }
        Column {
            Text("Goal", color = muted, style = MaterialTheme.typography.bodyMedium)
            Revealed(plan.goal)
        }
        val reached = view.detail.mission.reached
        if (reached != null) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PartDot(PartTone.DONE)
                Text("Goal reached", style = MaterialTheme.typography.bodyLarge)
            }
            Revealed(reached.how)
            val chat = view.doors.chat.takeIf { row.archivedAt == null }
            if (reached.next.isNotEmpty() && chat != null) {
                Text(
                    "What could come next",
                    color = muted,
                    style = MaterialTheme.typography.bodyMedium,
                )
                for ((index, next) in reached.next.withIndex()) Chip(
                    next,
                    "project-next-$index",
                    filled = true,
                ) {
                    chat("Go on with this: $next")
                }
            }
        } else {
            if (!plan.endless && row.total > 0) ProgressBar(row.done.toFloat() / row.total)
            Text(
                progressWords(row.done, row.total),
                Modifier.testTag("project-progress"),
                color = muted,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun ProgressBar(share: Float) {
    val done = LocalWhalesharkColors.current[ColorTokens.statusDone]
    Box(
        Modifier.fillMaxWidth()
            .height(4.dp)
            .clip(CircleShape)
            .background(fillColor())
            .clearAndSetSemantics {}
    ) {
        Box(
            Modifier.fillMaxWidth(share.coerceIn(0f, 1f)).height(4.dp).background(done, CircleShape)
        )
    }
}

@Composable
private fun Tabs(row: EntityData.Mission, current: MissionTab, choose: (MissionTab) -> Unit) {
    val colors = LocalWhalesharkColors.current
    Row(
        Modifier.fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .selectableGroup()
            .padding(horizontal = 12.dp)
    ) {
        for (tab in MissionTab.entries) {
            val (count, color) =
                when (tab) {
                    MissionTab.NOW -> row.needsYou to colors[ColorTokens.statusApprBadgeFg]
                    MissionTab.DECISIONS -> row.newDecisions to colors[ColorTokens.statusWorking]
                    else -> 0L to Color.Unspecified
                }
            Tab(tab, count.takeIf { row.archivedAt == null } ?: 0, color, tab == current) {
                choose(tab)
            }
        }
    }
}

@Composable
private fun Tab(
    tab: MissionTab,
    count: Long,
    countColor: Color,
    selected: Boolean,
    choose: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val about = if (tab == MissionTab.NOW) "for you" else "new"
    Surface(
        Modifier.heightIn(min = touchTarget)
            .clip(CircleShape)
            .selectable(selected, role = Role.Tab, onClick = choose)
            .testTag("overview-$tab")
            .semantics {
                contentDescription = if (count > 0) "${tab.label}, $count $about" else tab.label
            },
        CircleShape,
        if (selected) fillColor() else Color.Transparent,
        if (selected) colors.onSurface else colors.onSurfaceVariant,
    ) {
        Row(
            Modifier.padding(horizontal = 14.dp).clearAndSetSemantics {},
            Arrangement.spacedBy(6.dp),
            Alignment.CenterVertically,
        ) {
            Text(tab.label, maxLines = 1, style = MaterialTheme.typography.labelLarge)
            if (count > 0)
                Text(
                    "$count",
                    color = countColor,
                    maxLines = 1,
                    style = MaterialTheme.typography.labelLarge,
                )
        }
    }
}

@Composable
internal fun PartDot(tone: PartTone?) {
    val colors = LocalWhalesharkColors.current
    Dot(
        when (tone) {
            null -> colors[ColorTokens.statusApprBadgeFg]
            PartTone.WORKING -> colors[ColorTokens.statusWorking]
            PartTone.FAILED -> colors[ColorTokens.statusError]
            PartTone.DONE -> colors[ColorTokens.statusDone]
            PartTone.NEXT -> MaterialTheme.colorScheme.outline
        },
        Modifier,
    )
}

/** One thing with its [tone], where null is that it needs the person. */
@Composable
internal fun ItemRow(
    title: String,
    tag: String,
    tone: PartTone?,
    detail: String,
    open: (() -> Unit)? = null,
    under: @Composable () -> Unit = {},
) =
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (open == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = open)
            )
            .testTag(tag)
            .heightIn(min = touchTarget)
            .then(missionSide)
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.padding(top = 5.dp)) { PartDot(tone) }
        Column(Modifier.weight(1f)) {
            Revealed(title)
            if (detail.isNotEmpty()) QuietWords(detail)
            under()
        }
    }

@Composable
internal fun QuietWords(text: String, maxLines: Int = Int.MAX_VALUE) =
    Text(
        remembered(text),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable private fun remembered(text: String) = remember(text) { revealHidden(text) }

internal fun LazyListScope.heading(text: String) =
    item("heading-$text", "heading") { SectionHeading(text, side = 20.dp) }

internal fun LazyListScope.nothing(text: String) =
    item("nothing") {
        Box(
            missionSide.padding(vertical = 16.dp).semantics { liveRegion = LiveRegionMode.Polite }
        ) {
            QuietWords(text)
        }
    }
