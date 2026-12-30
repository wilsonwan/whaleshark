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
import androidx.compose.foundation.lazy.rememberLazyListState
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.MissionNotices
import io.github.wilsonwan.whaleshark.protocol.MissionReached
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal val missionSide = Modifier.padding(horizontal = 20.dp)

internal const val NOT_STARTED = "The coordinator has not started yet."

internal enum class MissionTab(val label: String) {
    THREADS("Threads"),
    FILES("Files"),
    SCHEDULED("Scheduled"),
    DECISIONS("Decisions"),
}

/** How much a project can notify, from the most to nothing. */
internal val noticeLevels =
    MissionNotices.entries.map {
        val (name, detail) =
            when (it) {
                MissionNotices.ALL -> "Everything" to "Also when a thread ends a turn"
                MissionNotices.COORDINATOR_AND_NEEDS_YOU ->
                    "Coordinator and what needs you" to
                        "Its messages, and when a thread waits for you"
                MissionNotices.COORDINATOR ->
                    "Coordinator only" to "Not when a thread waits for you"
                MissionNotices.NEEDS_YOU ->
                    "Only what needs you" to "Questions, permissions, failures and a reached goal"
                MissionNotices.NOTHING -> "Nothing" to "The marks in the app stay"
            }
        PickEntry(it.wire, name, detail)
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
    val automation: (String) -> Unit = {},
    /** Null where the overview is a page of its own. */
    val pane: OverviewPane? = null,
)

/** What the parts of the overview share. */
internal class MissionView(
    val source: HomeSource,
    val sessions: MachineSessions,
    val desk: MissionDesk,
    val detail: MissionDetail,
    val row: EntityData.Mission,
    val threads: ThreadsPlace,
    val doors: MissionDoors,
    val now: Long,
    val rows: ThreadRowActs,
    /** The sessions of each thread that are not archived. */
    val members: Map<String, List<EntityData.Session>>,
    val files: LibraryHost? = null,
    val suggestions: ChatSuggestions? = null,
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
    val settings = LocalSettingsPlace.current
    val desk = sessions?.missions?.desk(id)
    val detail = desk?.detail
    if (sessions != null) ReturnToTask(sessions, overviewPlace(id))
    val suggestions = sessions?.let {
        rememberSuggestions(it, id, overviewPlace(id), doors.session)
    }
    if (suggestions != null) SuggestionReader(suggestions)
    val now = clock(60_000)
    var chosen by
        rememberSaveable(stateSaver = nameSaver(MissionTab.THREADS)) {
            mutableStateOf(MissionTab.THREADS)
        }
    val wanted = desk?.wantedTab ?: chosen
    var choosing by rememberSaveable { mutableStateOf(false) }
    var showsUsage by rememberSaveable { mutableStateOf(false) }
    val files = rememberLibraryTab(source, id, row, doors, now)
    val tab = if (files == null && wanted == MissionTab.FILES) MissionTab.THREADS else wanted
    val inFiles = tab == MissionTab.FILES
    KeepLibrary(sessions, id, files != null && (inFiles || (row?.library?.files ?: 0) > 0))
    if (sessions != null) DisposableEffect(sessions, id) { onDispose(sessions.missions.open(id)) }
    val own = row?.let { ownChoices(source, id, it) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val visible = lifecycle.currentStateAsState().value == Lifecycle.State.RESUMED
    LaunchedEffect(tab, detail, visible) {
        if (tab == MissionTab.DECISIONS && visible) desk?.seen()
    }
    LaunchedEffect(desk, desk?.wantedTab) {
        chosen = desk?.wantedTab ?: return@LaunchedEffect
        desk.wantedTab = null
    }
    val threads = remember(desk) { desk?.threads }
    val search =
        threads?.search?.takeIf {
            tab == MissionTab.THREADS && detail?.parts.orEmpty().isNotEmpty()
        }
    val words = search?.words.orEmpty()
    val named = row?.takeIf { doors.pane == null }
    Page(
        if (doors.pane != null) OVERVIEW_TITLE else row?.title?.oneLine() ?: OF_PROJECT,
        if (files == null) doors.back else files.back(inFiles, doors.back),
        Modifier.testTag("overview"),
        mark = named?.let { headerMark(it) },
        menu =
            if (row == null || desk == null || own == null) emptyList()
            else
                missionMenu(
                    row,
                    source.connected != null && !desk.busy,
                    own,
                    MISSION_NOTICES in sessions.missions.features,
                    { showsUsage = true },
                ) {
                    choosing = true
                },
        actions =
            files?.actions(inFiles).orEmpty() +
                listOfNotNull(search?.let { searchThreadsAction(it::open) }),
        search = files?.search(inFiles) ?: search?.header(),
        trailing =
            doors.pane?.let {
                { RoundAction(LineIcons.x, "Close overview", "overview-close", onClick = it.close) }
            },
        press = named?.let { projectPress(source.id, id, it) },
    ) {
        if (row == null || desk == null || detail == null || threads == null) {
            Unread(source, desk)
            return@Page
        }
        val menu = rememberThreadMenu()
        val rows =
            rememberThreadRowActs(sessions, id, threads.list, menu, doors.session) {
                suggestions?.read(it)
            }
        val members = remember(source.directory, id) { source.directory.threadMembers(id) }
        val view =
            MissionView(
                source,
                sessions,
                desk,
                detail,
                row,
                threads,
                doors,
                now,
                rows,
                members,
                files?.host,
                suggestions,
            )
        val archived = row.archivedAt != null
        val ownList = if (inFiles) files?.trail?.list else threads.list
        val list =
            ownList.takeIf { inFiles || tab == MissionTab.THREADS } ?: rememberLazyListState()
        val sections =
            remember(detail, source.directory) {
                missionThreads(detail, source.directory).sections()
            }
        val found = remember(sections, words) { sections.named(words) }
        val open =
            found
                .filter { words.isNotEmpty() || threads.open(it, archived) }
                .mapTo(HashSet()) { it.group }
        val shown = remember(found, open) { found.shown(open) }
        if (tab == MissionTab.THREADS) KeepPlace(threads, shown)
        RestartNote(sessions.missions.changes.restarts, id)
        val scheduled = if (tab == MissionTab.SCHEDULED) rememberScheduled(view, list) else null
        val acts = sessions.missions.threads
        ThreadFailure(acts)
        LearnsTitleApi(sessions, source.connected) { acts.apiReady = it }
        ThreadMenu(sessions, id, menu, marksRead = true, doors.session)
        if (suggestions != null && suggestions.reading == null) SuggestionOutcome(suggestions)
        LazyColumn(
            Modifier.weight(1f)
                .fillMaxWidth()
                .endsAboveUndo()
                .closesSwipes(rows.swipes)
                .testTag("overview-list"),
            list,
            contentPadding = PaddingValues(top = 12.dp, bottom = 24.dp),
            verticalArrangement = scheduled?.arrangement ?: Arrangement.Top,
        ) {
            if (archived) item("archived") { ArchivedLine(view) }
            if (source.connected == null)
                item("connection") { Box(missionSide) { ConnectionStatus(source.state) } }
            desk.problem?.let { item("problem") { Problem(it, desk::dismissProblem) } }
            val changes = sessions.missions.changes
            changes.failure?.let { item("failed") { Problem(it.text, changes::dismissFailure) } }
            val pause = sessions.missions.pauses.of(id)
            pause.problem?.let { item("pause-failed") { Problem(it, pause::dismissProblem) } }
            if (row.session == null && !archived)
                item("not-started") { Box(missionSide) { QuietWords(NOT_STARTED) } }
            if (tab == MissionTab.THREADS && words.isEmpty()) {
                item("goal") { Goal(view) }
                detail.mission.reached?.let { item("reached") { Reached(view, it) } }
            }
            if (words.isEmpty())
                item("tabs") {
                    Tabs(row, tab) {
                        if (it != tab) {
                            files?.trail?.closeSearch()
                            search?.close()
                        }
                        chosen = it
                    }
                }
            when (tab) {
                MissionTab.THREADS ->
                    if (words.isNotEmpty() && shown.isEmpty()) noThreadNamed(words)
                    else threads(view, shown)
                MissionTab.FILES -> files?.let { library(it) }
                MissionTab.SCHEDULED -> scheduled?.let { scheduled(view, it) }
                MissionTab.DECISIONS -> decisions(view)
            }
        }
        if (inFiles && files != null)
            LibraryPlus(
                files,
                settings?.let { { it.openSettings(source.id, id, SettingsSection.FOLDERS) } },
            )
    }
    if (files != null) LibrarySheets(files.host)
    if (showsUsage && row != null && sessions != null)
        MissionUsageSheet(sessions, id, { showsUsage = false }, doors.session)
    if (choosing && row != null && desk != null)
        NoticesSheet(
            row.notify,
            source.connected != null && !desk.busy,
            { choosing = false },
        ) { notices ->
            desk.setNotices(row.notify, notices)
        }
}

/**
 * Chooses how much a project notifies, which is [notify] now. The levels also count for the other
 * apps of the person, so they can be chosen while this phone shows nothing.
 */
@Composable
internal fun NoticesSheet(
    notify: String?,
    able: Boolean,
    close: () -> Unit,
    choose: (MissionNotices) -> Unit,
) {
    val phone = LocalStartNotices.current
    PickSheet(
        "Notifications",
        "notices",
        noticeLevels.map { it.copy(enabled = able) },
        notify,
        close,
        top = if (phone?.allowed != false) null else ({ OffOnThisPhone(phone) }),
    ) { chosen ->
        MissionNotices.entries.find { it.wire == chosen }?.let(choose)
    }
}

@Composable
private fun OffOnThisPhone(phone: StartNotices) =
    Column(missionSide.fillMaxWidth().padding(bottom = 8.dp).testTag("notices-off")) {
        Text(
            "Notifications are off on this phone, so nothing of this arrives here.",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyMedium,
        )
        Action("Allow", "notices-allow", look = Look.TONAL) {
            if (phone.askable) phone.ask() else phone.openSettings()
        }
    }

internal fun noticesEntry(notify: String?, able: Boolean, tag: String, act: () -> Unit) =
    MenuEntry(
        "Notifications",
        LineIcons.bell,
        enabled = able,
        tag = tag,
        detail = noticeLevels.find { it.id == notify }?.name,
        act = act,
    )

private fun missionMenu(
    row: EntityData.Mission,
    able: Boolean,
    own: OwnChoices,
    levels: Boolean,
    usage: () -> Unit,
    notices: () -> Unit,
): List<MenuEntry> {
    val level =
        row.notify?.takeIf { levels }?.let { noticesEntry(it, able, "project-notices", notices) }
    val used = MenuEntry(USAGE_LABEL, LineIcons.chartColumn, tag = "project-usage", act = usage)
    if (row.archivedAt != null)
        return listOfNotNull(own.settings, level, used, own.restart, own.archive)
    return own.entries + listOfNotNull(level, used, own.restart, own.archive)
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
private fun ArchivedLine(view: MissionView) =
    Row(missionSide.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("This project is archived.", Modifier.weight(1f))
        Chip("Bring back", "project-bring-back", enabled = view.able) {
            view.desk.act(Missions.archive(view.id, false))
        }
    }

@Composable
private fun Reached(view: MissionView, reached: MissionReached) =
    Column(missionSide.fillMaxWidth().padding(top = 12.dp), Arrangement.spacedBy(8.dp)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Dot(LocalWhalesharkColors.current[ColorTokens.statusDone], Modifier)
            Text("Goal reached", style = MaterialTheme.typography.bodyLarge)
        }
        Revealed(reached.how)
        val chat = view.doors.chat.takeIf { view.row.archivedAt == null }
        if (reached.next.isEmpty() || chat == null) return@Column
        QuietWords("What could come next")
        for ((index, next) in reached.next.withIndex()) Chip(
            next,
            "project-next-$index",
            filled = true,
        ) {
            chat("Go on with this: $next")
        }
    }

@Composable
private fun Goal(view: MissionView) {
    val row = view.row
    val plan = view.detail.mission.plan
    val settings = LocalSettingsPlace.current
    val goal = view.detail.mission.ownGoal
    Column(
        missionSide.fillMaxWidth().padding(bottom = 12.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        fun open() {
            settings?.openSettings(view.source.id, view.id, SettingsSection.GENERAL, GOAL_PAGE)
        }
        Column(
            Modifier.fillMaxWidth()
                .clip(MaterialTheme.shapes.small)
                .clickable(
                    enabled = settings != null,
                    onClickLabel = if (goal.isBlank()) "open General" else "open the goal",
                    role = Role.Button,
                    onClick = {
                        if (goal.isBlank())
                            settings?.openSettings(view.source.id, view.id, SettingsSection.GENERAL)
                        else open()
                    },
                )
                .testTag("overview-goal")
                .heightIn(min = touchTarget),
            Arrangement.Center,
        ) {
            QuietWords("Goal")
            if (goal.isNotBlank()) Revealed(goal, maxLines = 2)
            else {
                Text("No goal yet")
                if (settings != null && row.archivedAt == null)
                    Chip(
                        "Add a goal",
                        "project-goal-add",
                        enabled = view.able,
                        filled = true,
                        onClick = ::open,
                    )
            }
        }
        if (view.detail.mission.reached != null) return@Column
        if (!plan.endless && row.total > 0) ProgressBar(row.done.toFloat() / row.total)
        Text(
            progressWords(row.done, row.total),
            Modifier.testTag("project-progress"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
internal fun ProgressBar(share: Float) {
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
    val scroll = rememberScrollState()
    Row(
        Modifier.fillMaxWidth()
            .horizontalScroll(scroll)
            .selectableGroup()
            .padding(horizontal = 12.dp)
    ) {
        for (tab in MissionTab.entries) {
            if (tab == MissionTab.FILES && row.library == null) continue
            val (count, color) =
                when (tab) {
                    MissionTab.THREADS -> row.needsYou to colors[ColorTokens.statusApprBadgeFg]
                    MissionTab.DECISIONS -> row.newDecisions to colors[ColorTokens.statusWorking]
                    else -> 0L to Color.Unspecified
                }
            Box(Modifier.staysInView(tab == current, scroll)) {
                Tab(tab, count.takeIf { row.archivedAt == null } ?: 0, color, tab == current) {
                    choose(tab)
                }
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
    val about = if (tab == MissionTab.THREADS) "for you" else "new"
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
