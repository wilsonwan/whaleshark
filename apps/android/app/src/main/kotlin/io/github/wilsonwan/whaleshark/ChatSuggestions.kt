package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.ThreadMention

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
    /** On which other computer it runs, such as "On Desk", or null for one that runs here. */
    val place: String? = null,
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

    fun read(row: ThreadFacts) {
        val about = row.line?.words.takeIf { row.state == ThreadState.SUGGESTED }
        read(ThreadMention(row.id, null, row.title, about))
    }

    fun close() {
        acts.reading.remove(place)
    }

    fun start(threads: List<String>, done: () -> Unit = {}) =
        acts.start(mission, threads, place, done)

    fun putAway(thread: String, away: Boolean) = acts.putAway(mission, thread, away, place)

    fun taskSaved(thread: String) = acts.say(place, listOf(thread), "Task saved")

    val outcomes
        get() = acts.outcomes(place)

    private val rests = mutableMapOf<String, CardRest>()
    private val project by derivedStateOf { acts.directory.mission(mission) }
    private val desk = machine.missions.desk(mission)
    private val plan by derivedStateOf { desk.detail?.parts?.associateBy { it.id } }

    val connected
        get() = acts.connected

    val starts by derivedStateOf { machine.missions.offersSuggestions }

    val archived by derivedStateOf { project?.archivedAt != null }

    val paused by derivedStateOf { !archived && project?.pausedAt != null }

    /** Whether anything can be done to a suggestion now. */
    val able by derivedStateOf { connected && starts && project != null && !archived && !paused }

    val canPutAway by derivedStateOf { able && putsAway }

    val putsAway by derivedStateOf {
        starts && MISSION_THREAD_EDITS in machine.missions.threads.features
    }

    fun rest(card: String) = rests.getOrPut(card) { CardRest() }

    /** How the [thread] stands, also on the [card] that was written at [since]. */
    fun face(
        thread: ThreadMention,
        card: String? = null,
        later: LaterCards = LaterCards(),
        since: Long = 0,
    ): SuggestionFace {
        val directory = acts.directory
        val now = directory.threadOf(mission, thread.id)
        val part = plan?.get(thread.id)
        val progress = acts.progress(thread.id)
        val stand =
            suggestionStand(
                now,
                progress?.starting == true,
                part,
                (desk.detail?.mission?.updatedAt ?: -1L) >= since,
                thread.id,
                card,
                later,
                progress?.answer,
            )
        val session = now?.session ?: part?.session
        val about =
            if (now?.suggestion?.failed == true && stand != SuggestionStand.FAILED) null
            else now?.about
        return SuggestionFace(
            now?.title ?: part?.title ?: thread.title,
            about?.ifBlank { null } ?: thread.about.orEmpty(),
            stand,
            progress?.act,
            session?.takeIf { directory.session(it) != null },
            (now?.on ?: part?.on)?.place,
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
    return remember(machine, mission, place) {
        ChatSuggestions(machine, mission, { open?.invoke(it) }, place)
    }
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
    for (notice in suggestions.outcomes) key(notice) {
        Box(
            Modifier.size(1.dp).testTag("suggestion-outcome").semantics {
                contentDescription = notice.words
                liveRegion = LiveRegionMode.Polite
            }
        )
    }
}
