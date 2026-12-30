package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val HomeSource.takesMissions
    get() = connected != null && sessions?.missions?.old == false

/** The projects of all connections, each directory being read once. */
@Composable
private fun missionRows(sources: List<HomeSource>): Map<String, MissionRow> {
    val several = sources.size > 1
    val rows = sources.flatMap { source ->
        key(source.id) {
            val directory = source.directory
            val facts = remember(directory) { directory.missionFacts() }
            val reachable = source.connected != null
            remember(directory, source.name, reachable, source.trouble, several) {
                source.missionRows(facts, several)
            }
        }
    }
    return remember(rows) { rows.associateBy { it.key } }
}

/** What stands in the list, each with a key of its own. */
private sealed interface MissionItem {
    val key: Any

    data class Heading(val group: MissionGroup) : MissionItem {
        override val key = "group-$group"
    }

    data object NonePinned : MissionItem {
        override val key = "none-pinned"
    }

    data class Project(override val key: String) : MissionItem

    data class Nothing(val filter: MissionFilter, val search: String) : MissionItem {
        override val key = "nothing"
    }

    data class ArchivedMatches(val count: Int) : MissionItem {
        override val key = "archived-matches"
    }
}

private fun List<MissionSection>.items(filter: MissionFilter, search: String, archived: Int) =
    buildList {
        val sections = this@items
        if (sections.isEmpty()) add(MissionItem.Nothing(filter, search))
        else if (
            filter == MissionFilter.ALL &&
                search.isEmpty() &&
                sections.none { it.group == MissionGroup.PINNED }
        ) {
            add(MissionItem.Heading(MissionGroup.PINNED))
            add(MissionItem.NonePinned)
        }
        for (section in sections) {
            section.group?.let { add(MissionItem.Heading(it)) }
            section.keys.mapTo(this) { MissionItem.Project(it) }
        }
        if (archived > 0) add(MissionItem.ArchivedMatches(archived))
    }

@Composable
internal fun MissionsScreen(
    frame: Frame,
    sources: List<HomeSource>,
    selected: String?,
    view: MissionListState,
    refresh: Refresh?,
    open: (MissionRow) -> Unit,
    create: () -> Unit,
) {
    val rows = missionRows(sources)
    val filter = view.filter
    val search = view.search?.trim().orEmpty()
    val found = remember(rows, search) { rows.values.toList().named(search) }
    val next = remember(found, filter) { found.sections(filter) }
    val able = sources.any { it.takesMissions }
    val rest = view.rememberRest(rows.isNotEmpty())
    val choice = filter to search
    val swipes = rememberSwipes(rest.list)
    val listed = remember(next) { next.flatMapTo(HashSet()) { it.keys } }
    val chosen = view.selected.filter { it in listed }.mapNotNull(rows::get)
    val selecting = chosen.isNotEmpty()
    LeaveSelection(view, listed, sources)
    val swiped = swipes.open in listed
    LaunchedEffect(swipes, choice) { swipes.open = null }
    LaunchedEffect(swipes, swiped) { if (!swiped) swipes.open = null }
    val sections =
        next.after(
            rest.shownFor(choice),
            when {
                rest.busy -> Hold.ALL
                selecting || swiped || view.question != null -> Hold.PLACES
                else -> Hold.NONE
            },
            rows::containsKey,
        )
    val archived =
        if (search.isEmpty() || filter == MissionFilter.ARCHIVED) 0 else found.count { it.archived }
    val items = remember(sections, choice, archived) { sections.items(filter, search, archived) }
    Follow(rest, choice, sections, remember(items) { items.map { it.key } })
    val now = clock(60_000)
    val opens by rememberUpdatedState(open)
    fun changes(connection: String) =
        sources.find { it.id == connection }?.sessions?.missions?.changes
    fun act(choice: MissionChoice, on: List<MissionRow>) {
        for ((connection, own) in on.groupBy { it.connection }) changes(connection)
            ?.act(choice, own)
    }

    val settings = LocalSettingsPlace.current
    fun choose(choice: MissionChoice, on: List<MissionRow>) {
        if (choice == MissionChoice.SETTINGS) {
            on.singleOrNull()?.let { settings?.openSettings(it.connection, it.id) }
            return
        }
        view.question = choice.question(on)
        if (view.question == null) act(choice, on)
    }
    val chooses by rememberUpdatedState(::choose)
    val acts =
        remember(rest, swipes) {
            MissionRowActs(
                swipes,
                open = { row -> rest.press { opens(row) } },
                select = { row ->
                    rest.press {
                        swipes.open = null
                        view.toggle(row.key)
                    }
                },
                choose = { row, choice ->
                    rest.press {
                        swipes.open = null
                        chooses(choice, listOf(row))
                    }
                },
            )
        }
    val failures =
        steady(
            rest,
            sources.mapNotNull { source ->
                source.sessions?.missions?.changes?.let { changes ->
                    changes.failure?.let { changes to it }
                }
            },
        )
    val endSelection = { view.selected = emptyList() }
    if (selecting) BackBeforePages(endSelection)
    val selection =
        if (!selecting) null
        else
            selectionHeader(chosen, endSelection) {
                choose(it, chosen)
                if (it != MissionChoice.SETTINGS && view.question == null) endSelection()
            }
    val bare = sections.isEmpty() && filter == MissionFilter.ALL && view.search == null
    val asked =
        view.question?.takeIf { question ->
            question.keys.any(rows::containsKey) || sources.all { it.directory.cursor != null }
        }
    if (asked != null)
        AskMissions(
            asked,
            asked.keys.mapNotNull(rows::get).filter { !it.archived },
            { changes(it.connection) },
            ::act,
        ) { done ->
            view.question = null
            if (done) endSelection()
        }
    TabPage(
        frame,
        title = selection?.title ?: frame.place.label,
        menu = selection?.menu.orEmpty(),
        leading = selection?.leading,
        actions =
            selection?.actions
                ?: buildList {
                    if (!bare)
                        add(
                            HeaderAction(
                                LineIcons.search,
                                "Search projects",
                                "projects-search-open",
                            ) {
                                view.openSearch()
                            }
                        )
                    if (rows.isNotEmpty())
                        add(HeaderAction("projects-filter") { FilterButton(view, it) })
                },
        search = view.search?.takeIf { !selecting }?.let { missionSearch(view, it) },
        refresh = refresh,
    ) {
        for ((changes, failure) in failures) Problem(failure.text, changes::dismissFailure)
        if (bare && sources.none { it.directory.cursor != null }) {
            LazyColumn(
                Modifier.weight(1f).fillMaxWidth().testTag("projects").refreshes(refresh),
                contentPadding = PaddingValues(top = 8.dp),
            ) {
                if (sources.isEmpty()) nothing("No connections yet.") else connections(sources)
            }
            return@TabPage
        }
        if (bare) {
            val show = { view.filter = MissionFilter.ARCHIVED }
            NoMissions(
                able,
                create,
                show.takeIf { rows.isNotEmpty() },
                alone = sources.none { it.needsWords },
                modifier = Modifier.refreshes(refresh),
            ) {
                connections(sources)
            }
            return@TabPage
        }
        ListWithAction(
            if (view.search != null || selecting) null
            else
                ({
                    FloatingAction(
                        "New project",
                        "project-new",
                        LineIcons.plus,
                        able,
                        onClick = create,
                    )
                })
        ) { below ->
            LazyColumn(
                Modifier.fillMaxSize().testTag("projects").refreshes(refresh).follows(rest),
                rest.list,
                contentPadding = PaddingValues(top = 8.dp, bottom = below),
            ) {
                for (item in items) item(item.key, item::class) {
                    val moves = Modifier.animateItem(null, fadeOutSpec = null)
                    when (item) {
                        is MissionItem.Heading -> SectionHeading(item.group.title, moves)
                        MissionItem.NonePinned -> NonePinned()
                        is MissionItem.Project ->
                            rows[item.key]?.let { row ->
                                MissionLine(
                                    row,
                                    ago(row.active, now),
                                    row.label(now),
                                    selected == row.key,
                                    if (selecting) row in chosen else null,
                                    acts,
                                    moves,
                                )
                            }
                        is MissionItem.Nothing ->
                            NothingHere(item.filter, item.search) {
                                view.filter = MissionFilter.ALL
                            }
                        is MissionItem.ArchivedMatches ->
                            ArchivedMatches(item.count) { view.filter = MissionFilter.ARCHIVED }
                    }
                }
                connections(sources)
            }
        }
    }
}

/**
 * Takes the projects that left the list out of the selection, once their computer lists its own.
 */
@Composable
private fun LeaveSelection(
    view: MissionListState,
    listed: Set<String>,
    sources: List<HomeSource>,
) {
    val read = sources.filter { it.directory.cursor != null }.map { it.id }
    val left = view.selected.filter { it !in listed && it.substringBeforeLast('/') in read }
    SideEffect(left) { if (left.isNotEmpty()) view.selected -= left }
}

/**
 * A list with a button that floats over its lower end. The list is given the room it needs [below]
 * its last row to scroll that free of the button, and the lines that come up from below stay above
 * the button.
 */
@Composable
private fun ColumnScope.ListWithAction(
    action: (@Composable () -> Unit)?,
    list: @Composable (below: Dp) -> Unit,
) {
    val density = LocalDensity.current
    var foot by remember(action == null) { mutableStateOf(if (action == null) 16.dp else 88.dp) }
    Box(Modifier.weight(1f).fillMaxWidth()) {
        Box(Modifier.fillMaxSize().endsAboveUndo()) { list(foot) }
        if (action != null)
            Box(
                Modifier.align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .keepsLinesAbove()
                    .onSizeChanged { foot = with(density) { it.height.toDp() } }
                    .padding(16.dp),
                Alignment.BottomEnd,
            ) {
                action()
            }
    }
}

private val HomeSource.tooOld
    get() = sessions?.missions?.old == true

/** Whether it says which projects there are, now or from the last time. */
private val HomeSource.listsMissions
    get() =
        directory.cursor != null || directory.entities.values.any { it.data is EntityData.Mission }

private val HomeSource.needsWords
    get() = connected == null || tooOld

/** What a connection that shows no projects, or old ones, needs. */
private fun LazyListScope.connections(sources: List<HomeSource>) {
    for (source in sources.filter { it.needsWords }) {
        val old = source.tooOld
        item("connection-${source.id}", "connection") {
            Column(
                Modifier.fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 8.dp)
                    .testTag("projects-of-${source.id}")
                    .semantics(mergeDescendants = true) {}
            ) {
                if (sources.size > 1) Caption(source.name)
                if (source.connected == null)
                    ConnectionStatus(source.state, stale = source.listsMissions)
                if (old) {
                    Text(
                        MISSIONS_UPDATE,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Spacer(Modifier.size(4.dp))
                    UpdateHere({ it.entry.id == source.id })
                }
            }
        }
    }
}
