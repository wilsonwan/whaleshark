package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import kotlinx.coroutines.flow.combine

/** One suggested thread as a row or a sheet shows it. */
@Immutable
internal data class SuggestionFace(
    val title: String,
    /** One line about it, or why it could not start. */
    val about: String,
    val stand: SuggestionStand,
    /** What the person did to it a moment ago, while that is on its way. */
    val act: SuggestionAct?,
    /** The session to open, or null when the computer lists none. */
    val session: String?,
)

/** The suggested threads of the project [mission], for its chat and its overview. */
@Stable
internal class ChatSuggestions(
    val machine: MachineSessions,
    val mission: String,
    val open: (String) -> Unit,
    /** The page that shows them. Each has a sheet of its own. */
    private val place: String,
) {
    val acts = machine.suggestions

    /** The task that is open in a sheet. */
    val reading
        get() = acts.reading[place]

    fun read(thread: ThreadMention) {
        acts.reading[place] = OpenTask(thread)
    }

    fun close() {
        acts.reading.remove(place)
    }

    private var directory by mutableStateOf(machine.shownDirectory())
    private val rests = mutableMapOf<String, CardRest>()
    private val project by derivedStateOf { directory.mission(mission) }

    var connected by mutableStateOf(machine.connection != null)
        private set

    /** Whether the server can start suggestions, as far as it said. */
    var starts by mutableStateOf(true)
        private set

    private var edits by mutableStateOf(true)

    val archived by derivedStateOf { project?.archivedAt != null }

    val paused by derivedStateOf { !archived && project?.pausedAt != null }

    /** Whether anything can be done to a suggestion now. */
    val able by derivedStateOf { connected && starts && project != null && !archived && !paused }

    val canPutAway by derivedStateOf { able && edits }

    val putsAway by derivedStateOf { starts && edits }

    fun rest(card: String) = rests.getOrPut(card) { CardRest() }

    fun observe() {
        directory = machine.shownDirectory()
        val connection = machine.connection
        connected = connection != null
        if (connection == null) return
        starts = MISSION_SUGGESTIONS in connection.features
        edits = MISSION_THREAD_EDITS in connection.features
    }

    /** How the [thread] stands, also on the [card] that was written at [since]. */
    fun face(
        thread: ThreadMention,
        card: String? = null,
        later: LaterCards = LaterCards(),
        since: Long = 0,
    ): SuggestionFace {
        val entity = directory.threadEntity(thread.id)
        val now = (entity?.data as? EntityData.MissionThread)?.takeIf { it.mission == mission }
        val detail = machine.missions.desk(mission).detail.takeIf { now == null }
        val part = detail?.parts?.find { it.id == thread.id }
        val act = acts.onItsWay(thread.id, entity)
        val stand =
            suggestionStand(
                now,
                act == SuggestionAct.START,
                part,
                detail != null && detail.mission.updatedAt >= since,
                thread.id,
                card,
                later,
            )
        val session = if (now != null) now.session else part?.session
        return SuggestionFace(
            now?.title ?: part?.title ?: thread.title,
            now?.about?.ifBlank { null } ?: thread.about.orEmpty(),
            stand,
            act,
            session?.takeIf { directory.session(it) != null },
        )
    }
}

/** The suggestions of the chat with a coordinator, or null in every other conversation. */
internal val LocalSuggestions = staticCompositionLocalOf<ChatSuggestions?> { null }

/** Follows the suggestions of the project [mission] while the page [place] is open. */
@Composable
internal fun rememberSuggestions(
    machine: MachineSessions,
    mission: String?,
    place: String,
    openSession: ((String) -> Unit)?,
): ChatSuggestions? {
    if (mission == null) return null
    val open by rememberUpdatedState(openSession)
    val suggestions =
        remember(machine, mission, place) {
            ChatSuggestions(machine, mission, { open?.invoke(it) }, place).also { it.observe() }
        }
    LaunchedEffect(suggestions) {
        combine(machine.link.directory.snapshot, machine.link.state) { _, _ -> }
            .collect { suggestions.observe() }
    }
    return suggestions
}

internal fun chatPlace(session: String) = "chat/$session"

internal fun overviewPlace(mission: String) = "overview/$mission"

/**
 * Opens the task again that was open on the page [place] when Android ended the app, with what the
 * person wrote.
 */
@Composable
internal fun ReturnToTask(machine: MachineSessions, place: String) {
    val reading = machine.suggestions.reading
    val before = rememberLeftOff { reading[place]?.saved() }
    DisposableEffect(machine, before) {
        (before as List<*>?)?.let { reading.putIfAbsent(place, OpenTask.of(it)) }
        onDispose {}
    }
}

/** Lets a screen reader say once what came of a press. */
@Composable
internal fun SuggestionOutcome(suggestions: ChatSuggestions) {
    val words = suggestions.acts.outcome ?: return
    Box(
        Modifier.size(1.dp).testTag("suggestion-outcome").semantics {
            contentDescription = words
            liveRegion = LiveRegionMode.Polite
        }
    )
}
