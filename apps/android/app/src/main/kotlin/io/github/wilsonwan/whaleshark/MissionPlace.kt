package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.theme.projectsIcon

/** The page over the chat with a coordinator that changes its project. */
internal const val CHANGE_PROJECT = "change-project"

/** The same page straight from the chat, which begins with what can be added. */
internal const val ADD_TO_PROJECT = "add-to-project"

private const val IN_PROJECT = "mission/"
private const val NEW_PROJECT = "mission-form"

/** The page of a chat whose coordinator has not started yet. */
internal const val PROJECT_STARTING = "mission-starting/"

/** What the page of a chat says of a project that was just made, until the list has it. */
internal data class StartedProject(
    val title: String,
    val folder: String?,
    val looks: MissionLooks = MissionLooks(),
)

/** What is open in Projects. A project whose coordinator has a chat is open as that session. */
@Stable
internal class MissionPlace(
    waiting: String? = null,
    makes: Boolean = false,
    made: StartedProject? = null,
    overview: Boolean = false,
    private var asked: String? = null,
    private var left: Boolean = false,
) {
    /** The connection and the id of a project whose chat is not there yet. */
    var waiting by mutableStateOf(waiting)
        private set

    var makes by mutableStateOf(makes)
        private set

    /** Null unless the project that waits was just made here. */
    var made by mutableStateOf(made)
        private set

    /**
     * What the person chose to write while the chat of the project that was just made is on its
     * way.
     */
    var words by mutableStateOf(emptyList<String>())
        private set

    fun write(text: String) {
        if (text !in words) words = words + text
    }

    /** Whether the overview is open over the page of a project that was just made. */
    var overview by mutableStateOf(overview)
        private set

    val starts
        get() = made != null && waiting != null && !makes

    val showsOverview
        get() = waiting != null && !makes && (made == null || overview)

    /** The pages over the list. In a [wide] window it shows the others beside itself. */
    fun routes(wide: Boolean): List<String> {
        val pages =
            listOfNotNull(
                waiting?.takeIf { made != null }?.let { "$PROJECT_STARTING$it" },
                OVERVIEW.takeIf { waiting != null && (made == null || overview) },
                NEW_PROJECT.takeIf { makes },
            )
        return if (wide && !starts) emptyList() else pages
    }

    fun make() {
        if (made != null) forget()
        makes = true
    }

    /** Remembers that the form waits for the answer of a connection. */
    fun ask(connection: String) {
        asked = connection
        left = false
    }

    /**
     * Closes the form that asked for the project. Its page opens unless the person went elsewhere
     * in the meantime.
     */
    fun answered(connection: String, id: String, project: StartedProject) {
        if (asked != connection) return
        val stayed = !left
        closeForm()
        if (!stayed) return
        waiting = "$connection/$id"
        made = project
        words = emptyList()
        overview = false
    }

    /** Goes to a project of the list that has no chat. */
    fun open(key: String) {
        overview = false
        if (key == waiting) return
        waiting = key
        made = null
    }

    fun showOverview() {
        overview = true
    }

    /** Whether something was open that is closed now. */
    fun back(): Boolean {
        val open = makes || waiting != null
        if (makes) closeForm() else if (made != null && overview) overview = false else forget()
        return open
    }

    /** What the person left does not open anything by itself later. */
    fun leave() {
        left = asked != null
        if (made != null) forget()
    }

    fun forget() {
        waiting = null
        made = null
        words = emptyList()
        overview = false
    }

    fun close() {
        closeForm()
        forget()
    }

    private fun closeForm() {
        makes = false
        asked = null
        left = false
    }

    companion object {
        val saver =
            listSaver<MissionPlace, Any?>(
                save = {
                    listOf(
                        it.waiting,
                        it.makes,
                        it.made?.title,
                        it.made?.folder,
                        it.overview,
                        it.asked,
                        it.left,
                        it.made?.looks?.icon,
                        it.made?.looks?.color?.wire,
                    )
                },
                restore = { saved ->
                    fun flag(index: Int) = saved.getOrNull(index) as? Boolean == true
                    fun text(index: Int) = saved.getOrNull(index) as? String
                    MissionPlace(
                        text(0),
                        flag(1),
                        text(2)?.let {
                            val color = MissionColor.entries.find { one -> one.wire == text(8) }
                            StartedProject(it, text(3), MissionLooks(text(7).orEmpty(), color))
                        },
                        flag(4),
                        text(5),
                        flag(6),
                    )
                },
            )
    }
}

@Composable
internal fun rememberMissionPlace() =
    rememberSaveable(saver = MissionPlace.saver) { MissionPlace() }

internal class MissionActions(
    val list: MissionListState,
    val draft: MissionDraft,
    val refresh: Refresh?,
    val back: () -> Unit,
    val create: () -> Unit,
    /** Opens the chat with the coordinator of a project on a connection. */
    val open: (connection: String, id: String) -> Unit,
    val openSession: (connection: String, id: String) -> Unit,
    /** The state of the overviews of projects, by their connection and id. */
    val overviews: SaveableStateHolder,
    /** The pages of an automation over the overview that is on the screen. */
    val automations: List<String>,
    val openAutomation: (project: String, id: String) -> Unit,
    val automation: @Composable (route: String) -> Unit,
)

internal fun sourceOf(sources: List<HomeSource>, key: String) = sources.find {
    it.id == key.substringBeforeLast('/')
}

@Composable
internal fun MissionsPlace(
    frame: Frame,
    place: MissionPlace,
    sources: List<HomeSource>,
    actions: MissionActions,
    side: (@Composable () -> Unit)?,
) {
    val waiting = place.waiting.takeIf { place.made == null }
    val open =
        if (!frame.wide) null
        else if (place.makes) NEW_PROJECT
        else waiting?.let { actions.automations.lastOrNull() ?: "$IN_PROJECT$it" }
    Panes(
        frame.listWidth,
        {
            MissionsScreen(
                frame,
                sources,
                place.waiting.takeIf { frame.wide },
                actions.list,
                actions.refresh,
                { row ->
                    place.close()
                    actions.open(row.connection, row.id)
                },
                actions.create,
            )
        },
        side ?: open?.let { { MissionRoute(it, true, place, sources, actions) } },
    ) {
        Page(null, null) { Quiet(projectsIcon, "Choose a project", Modifier.fillMaxHeight()) }
    }
}

internal fun isMissionRoute(route: String) =
    route == NEW_PROJECT || route.startsWith(IN_PROJECT) || isAutomationInProject(route)

private fun isAutomationInProject(route: String) =
    route.startsWith(PAGE_IN_PROJECT) || route.startsWith(FORM_IN_PROJECT)

@Composable
internal fun MissionRoute(
    route: String,
    wide: Boolean,
    place: MissionPlace,
    sources: List<HomeSource>,
    actions: MissionActions,
) {
    if (route == NEW_PROJECT) {
        val shown = remember { LastDraft(actions.draft) }
        if (place.makes) shown.draft = actions.draft
        return NewMission(sources, shown.draft, actions.back, !place.makes) { connection, plan ->
            place.ask(connection)
            val book = sources.find { it.id == connection }?.sessions?.missions
            book?.start(plan, shown.draft.files.picks)
        }
    }
    if (isAutomationInProject(route)) return actions.automation(route)
    val key = remember(route) { route.removePrefix(IN_PROJECT) }
    val source = sourceOf(sources, key) ?: return
    OverChat(
        OVERVIEW,
        source,
        null,
        actions.back.takeIf { !wide },
        { actions.openSession(source.id, it) },
        {},
        key.substringAfterLast('/'),
        actions.overviews,
        actions.openAutomation,
    )
}

/** The draft of the form, which stays on the page while the page goes. */
private class LastDraft(var draft: MissionDraft)

/** Leads from the form to the chat of the project it made, and from a page that waits for one. */
@Composable
internal fun OpenWhenStarted(
    place: MissionPlace,
    sources: List<HomeSource>,
    here: Boolean,
    uncovered: Boolean,
    open: (connection: String, id: String, page: String?) -> Unit,
) {
    val latest by rememberUpdatedState(sources)
    fun follow() {
        val key = place.waiting?.takeUnless { place.makes } ?: return
        val source = sourceOf(latest, key) ?: return place.forget()
        val id = key.substringAfterLast('/')
        if (here && uncovered && source.directory.hasChatOf(id)) {
            val book = source.sessions?.missions?.takeIf { place.made != null && !place.overview }
            if (book?.desk(id)?.mission?.opening != null)
                book.chatStart = ChatStart(id, place.words)
            open(source.id, id, OVERVIEW.takeIf { place.made != null && place.overview })
        }
    }
    LaunchedEffect(place, here) { if (!here) place.leave() }
    for (source in sources) key(source.id) {
        val book = source.sessions?.missions
        val made = book?.made
        LaunchedEffect(book, made) {
            if (made == null) return@LaunchedEffect
            book.taken()
            val looks = MissionLooks(made.plan.icon, made.plan.color)
            val folder = source.directory.folderOf(made)
            place.answered(source.id, made.id, StartedProject(made.plan.title, folder, looks))
            follow()
        }
    }
    val key = place.waiting
    val source = key?.let { sourceOf(sources, it) }
    val ready = source?.directory?.hasChatOf(key.substringAfterLast('/'))
    LaunchedEffect(key, ready, here, uncovered, place.makes) { follow() }
}

private fun DirectorySnapshot.hasChatOf(mission: String) =
    chatOf(mission)?.let(::missionOf)?.mission == mission

/** The page of the chat with a coordinator that has not started yet. */
@Composable
internal fun StartingProject(
    route: String,
    place: MissionPlace,
    sources: List<HomeSource>,
    back: (() -> Unit)?,
    leading: (@Composable () -> Unit)?,
) {
    val key = remember(route) { route.removePrefix(PROJECT_STARTING) }
    val source = sourceOf(sources, key) ?: return
    val made = remember(route) { place.made } ?: return
    val id = key.substringAfterLast('/')
    val row = source.directory.mission(id)
    val archived = row?.archivedAt != null
    val own = row?.let { ownChoices(source, id, it) }
    Page(
        (row?.title ?: made.title).oneLine(),
        back,
        Modifier.testTag("project-starting"),
        menu =
            listOf(own?.archive ?: MissionChoice.ARCHIVE.entry(emptyList(), "project-archive") {}),
        actions = listOf(overviewAction(row, place::showOverview)),
        leading = leading,
        detail = {
            val computer = source.name.takeIf { sources.size > 1 }
            PlaceLine(listOfNotNull(row.line, computer).joinToString(" · "), made.folder)
        },
        mark = row?.let(::headerMark) ?: headerMark(made.looks),
    ) {
        val sessions = source.sessions
        val beginning =
            if (sessions == null) null
            else
                rememberBeginning(
                    sessions,
                    id,
                    row,
                    source.connected,
                    GreetingDoors(place::write, addFolder = null),
                )
        val greeting = beginning?.shown?.takeIf { !archived }
        if (greeting != null) {
            if (source.connected == null)
                Box(missionSide.padding(top = 12.dp)) { ConnectionStatus(source.state) }
            FreshGreeting(greeting)
        } else if (beginning?.known != false)
            Column(
                missionSide.padding(vertical = 16.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                if (source.connected == null) ConnectionStatus(source.state)
                Box(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
                    QuietWords(if (archived) "This project is archived." else NOT_STARTED)
                }
            }
        source.sessions?.missions?.changes?.let { changes ->
            changes.failure?.let { Problem(it.text, changes::dismissFailure) }
        }
    }
}

/** The project of the chat [session], or the one that is still [waiting] for its chat. */
internal data class ProjectAt(val connection: String, val session: String?, val waiting: String?)

private class LastProject(var at: ProjectAt?)

/** Keeps the project it had while [at] is null, which is when the page goes. */
@Composable
internal fun ShownProject(
    route: String,
    at: ProjectAt?,
    sources: List<HomeSource>,
    actions: MissionActions,
    show: (String?) -> Unit,
) {
    val last = remember { LastProject(at) }
    if (at != null) last.at = at
    val shown = last.at ?: return
    val source = sources.find { it.id == shown.connection } ?: return
    key(source.id, source.sessions?.made) {
        OverChat(
            route,
            source,
            shown.session,
            actions.back,
            { actions.openSession(source.id, it) },
            show,
            shown.waiting,
            actions.overviews,
            actions.openAutomation,
        )
    }
}

/** The session of the coordinator, as far as the directory lists it. */
internal fun DirectorySnapshot.chatOf(mission: String) =
    mission(mission)?.session?.takeIf { session(it) != null }

/** The message box of the coordinator, also while another session is open. */
private fun HomeSource.composerOfChat(mission: String): ComposerState? {
    val sessions = sessions ?: return null
    val now = sessions.link.directory.snapshot.value
    return directory.chatOf(mission)?.let { sessions.composerFor(it, now.cursor?.epoch) }
}

private fun ComposerState.askFor(words: String) {
    suggest(words)
    wantsFocus = true
}

/**
 * The overview, or the form that changes the project, over the chat [session]. Without a chat it is
 * the overview of the project [waiting].
 */
@Composable
internal fun OverChat(
    route: String,
    source: HomeSource,
    session: String?,
    back: (() -> Unit)?,
    openSession: (String) -> Unit,
    show: (String?) -> Unit,
    waiting: String? = null,
    overviews: SaveableStateHolder = rememberSaveableStateHolder(),
    openAutomation: (project: String, id: String) -> Unit = { _, _ -> },
    pane: OverviewPane? = null,
) {
    val mission = waiting ?: session?.let(source.directory::missionOf)?.mission
    if (mission == null) {
        Page("Project", back) {
            if (source.connected == null) ConnectionStatus(source.state)
            else Quiet(projectsIcon, "Loading project…")
        }
        return
    }
    if (route == CHANGE_PROJECT || route == ADD_TO_PROJECT)
        return ChangeMission(source, mission, route == ADD_TO_PROJECT, back ?: {})
    val project = "${source.id}/$mission"
    val automation = { id: String -> openAutomation(project, id) }
    val doors =
        if (session == null) MissionDoors(back, openSession, chat = null, change = null, automation)
        else
            MissionDoors(
                back,
                openSession,
                chat = { words ->
                    show(null)
                    if (words != null) source.composerOfChat(mission)?.askFor(words)
                },
                change = { show(CHANGE_PROJECT) },
                automation,
                pane,
            )
    overviews.SaveableStateProvider(project) {
        MissionOverview(source, mission, doors)
    }
}
