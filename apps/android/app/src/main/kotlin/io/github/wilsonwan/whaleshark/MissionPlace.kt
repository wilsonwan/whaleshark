package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.theme.projectsIcon

/** The page over the chat with a coordinator that changes its project. */
internal const val CHANGE_PROJECT = "change-project"

private const val IN_PROJECT = "mission/"
private const val NEW_PROJECT = "mission-form"

/** What is open in Projects. A project whose coordinator has a chat is open as that session. */
@Stable
internal class MissionPlace(waiting: String? = null, makes: Boolean = false) {
    /** The connection and the id of a project whose chat is not there yet. */
    var waiting by mutableStateOf(waiting)

    var makes by mutableStateOf(makes)

    val routes
        get() = listOfNotNull(waiting?.let { "$IN_PROJECT$it" }, NEW_PROJECT.takeIf { makes })

    /** Whether something was open that is closed now. */
    fun back(): Boolean {
        val open = makes || waiting != null
        if (makes) makes = false else waiting = null
        return open
    }

    fun close() {
        makes = false
        waiting = null
    }
}

@Composable
internal fun rememberMissionPlace() =
    rememberSaveable(
        saver =
            listSaver(
                save = { listOf(it.waiting, it.makes) },
                restore = { (waiting, makes) ->
                    MissionPlace(waiting as String?, makes as Boolean)
                },
            )
    ) {
        MissionPlace()
    }

internal class MissionActions(
    val draft: MissionDraft,
    val refresh: Refresh?,
    val back: () -> Unit,
    val create: () -> Unit,
    /** Opens the chat with the coordinator of a project on a connection. */
    val open: (connection: String, id: String) -> Unit,
    val openSession: (connection: String, id: String) -> Unit,
)

private fun sourceOf(sources: List<HomeSource>, key: String) = sources.find {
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
    val open = place.routes.lastOrNull()?.takeIf { frame.wide }
    Panes(
        frame.listWidth,
        {
            MissionsScreen(
                frame,
                sources,
                place.waiting.takeIf { frame.wide },
                actions.refresh,
                { row ->
                    place.close()
                    actions.open(row.source.id, row.id)
                },
                actions.create,
            )
        },
        side ?: open?.let { { MissionRoute(it, true, place, sources, actions) } },
    ) {
        Page(null, null) { Quiet(projectsIcon, "Choose a project", Modifier.fillMaxHeight()) }
    }
}

internal fun isMissionRoute(route: String) = route == NEW_PROJECT || route.startsWith(IN_PROJECT)

@Composable
internal fun MissionRoute(
    route: String,
    wide: Boolean,
    place: MissionPlace,
    sources: List<HomeSource>,
    actions: MissionActions,
) {
    if (route == NEW_PROJECT)
        return NewMission(sources, actions.draft, actions.back) { connection, id ->
            place.makes = false
            place.waiting = "$connection/$id"
        }
    val key = remember(route) { route.removePrefix(IN_PROJECT) }
    val source = sourceOf(sources, key) ?: return
    val id = key.substringAfterLast('/')
    MissionOverview(
        source,
        id,
        MissionDoors(
            actions.back.takeIf { !wide },
            { actions.openSession(source.id, it) },
            chat = null,
            change = null,
        ),
    )
}

/** Goes to the chat of a project as soon as it has one. */
@Composable
internal fun OpenWhenStarted(
    place: MissionPlace,
    sources: List<HomeSource>,
    shown: Boolean,
    open: (connection: String, id: String) -> Unit,
) {
    val key = place.waiting ?: return
    val source = sourceOf(sources, key) ?: return
    val id = key.substringAfterLast('/')
    val ready = source.directory.chatOf(id) != null
    LaunchedEffect(key, ready, shown) {
        if (!ready || !shown) return@LaunchedEffect
        place.close()
        open(source.id, id)
    }
}

/** The session of the coordinator, as far as the directory lists it. */
internal fun DirectorySnapshot.chatOf(mission: String) =
    mission(mission)?.session?.takeIf { session(it) != null }

/** The overview, or the form that changes the project, over the chat [session]. */
@Composable
internal fun OverChat(
    route: String,
    source: HomeSource,
    session: String,
    back: () -> Unit,
    openSession: (String) -> Unit,
    show: (String?) -> Unit,
) {
    val mission = source.directory.missionOf(session)?.mission
    if (mission == null) {
        Page("Project", back) {
            if (source.connected == null) ConnectionStatus(source.state)
            else Quiet(projectsIcon, "Loading project…")
        }
        return
    }
    if (route == CHANGE_PROJECT) return ChangeMission(source, mission, back)
    MissionOverview(
        source,
        mission,
        MissionDoors(
            back,
            openSession,
            chat = { words ->
                show(null)
                val composer = source.sessions?.composer?.takeIf { it.id == session }
                if (words != null && composer != null) {
                    composer.suggest(words)
                    composer.wantsFocus = true
                }
            },
            change = { show(CHANGE_PROJECT) },
        ),
    )
}
