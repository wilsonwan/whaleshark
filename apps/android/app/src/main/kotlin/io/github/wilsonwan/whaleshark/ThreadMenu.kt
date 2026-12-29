package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.sessionTitle
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal const val RENAME_THREAD = "Rename the thread"
internal const val OPEN_THREAD_MENU = "Open the menu"
private const val EARLIER = "Earlier sessions"

internal enum class ThreadMenuStep {
    MAIN,
    RENAME,
    EARLIER,
}

/** The thread whose menu is open, and what of it. It stays when the phone turns. */
@Stable
internal class ThreadMenuPlace(
    thread: String? = null,
    step: ThreadMenuStep = ThreadMenuStep.MAIN,
    direct: Boolean = false,
) {
    var thread by mutableStateOf(thread)
        private set

    var step by mutableStateOf(step)

    /** Whether it was opened at [step], so that going back closes it. */
    var direct = direct
        private set

    fun open(id: String, at: ThreadMenuStep = ThreadMenuStep.MAIN) {
        step = at
        direct = at != ThreadMenuStep.MAIN
        thread = id
    }

    fun close() {
        thread = null
    }

    companion object {
        val saver =
            listSaver<ThreadMenuPlace, Any?>(
                { listOf(it.thread, it.step.name, it.direct) },
                { (thread, step, direct) ->
                    ThreadMenuPlace(
                        thread as String?,
                        ThreadMenuStep.valueOf(step as String),
                        direct as Boolean,
                    )
                },
            )
    }
}

@Composable
internal fun rememberThreadMenu() =
    rememberSaveable(saver = ThreadMenuPlace.saver) { ThreadMenuPlace() }

/** The sessions that worked on the [thread] before its own one, the newest first. */
internal fun DirectorySnapshot.earlierSessions(
    mission: String,
    thread: String,
    own: String?,
): List<ThreadSession> =
    entities.values
        .mapNotNull { entity ->
            (entity.data as? EntityData.Session)
                ?.takeIf { entity.id != own && it.parent == null }
                ?.takeIf { it.mission?.id == mission && it.mission?.part == thread }
                ?.let { ThreadSession(entity.id, it) }
        }
        .sortedWith(compareByDescending<ThreadSession> { it.session.created }.thenBy { it.id })

/**
 * Whether [now] has a menu. One that nothing can be done to has it only for its earlier sessions.
 */
internal fun MachineSessions.hasThreadMenu(now: ThreadNow) =
    now.own != null &&
        (missions.threads.offers(now).isNotEmpty() ||
            now.session != null &&
                shownDirectory().earlierSessions(now.mission, now.id, now.own).isNotEmpty())

/**
 * The menu of the thread that [place] names, in the project [mission]. [marksRead] says whether it
 * can mark the thread as read.
 */
@Composable
internal fun ThreadMenu(
    machine: MachineSessions,
    mission: String,
    place: ThreadMenuPlace,
    marksRead: Boolean,
    open: (session: String) -> Unit,
) {
    val id = place.thread ?: return
    val acts = machine.missions.threads
    val thread = rememberThread(machine, mission, id)
    val directory = machine.shownDirectory()
    val own = thread?.now?.own
    val earlier = remember(directory, own) { directory.earlierSessions(mission, id, own) }
    if (thread == null || thread.offers.isEmpty() && earlier.isEmpty()) {
        LaunchedEffect(place, id) { place.close() }
        return
    }
    val state = machine.link.state.collectAsState().value
    val offline = offline(machine.name, state)
    LearnsTitleApi(machine, state as? MachineState.Connected) { acts.apiReady = it }
    val now = thread.now
    val title =
        when (place.step) {
            ThreadMenuStep.MAIN -> null
            ThreadMenuStep.RENAME -> RENAME_THREAD
            ThreadMenuStep.EARLIER -> EARLIER
        }
    fun back() = if (place.direct) place.close() else place.step = ThreadMenuStep.MAIN
    Sheet(title ?: now.title, place::close, heading = false) {
        BackHandler(place.step != ThreadMenuStep.MAIN, ::back)
        title?.let { SheetHeader(it, LineIcons.arrowLeft, "Back", "menu-back", ::back) }
        when (place.step) {
            ThreadMenuStep.MAIN ->
                Main(
                    thread,
                    offline,
                    marksRead,
                    earlier.size,
                    { place.step = ThreadMenuStep.EARLIER },
                ) { act ->
                    if (act == ThreadAct.RENAME) place.step = ThreadMenuStep.RENAME
                    else {
                        place.close()
                        acts.act(act, mission, id)
                    }
                }
            ThreadMenuStep.RENAME -> ThreadName(acts, thread, place::close)
            ThreadMenuStep.EARLIER ->
                Earlier(earlier) { session ->
                    place.close()
                    open(session)
                }
        }
    }
}

private val ThreadShown.tiles
    get() =
        listOf(endsThread, setOf(ThreadAct.RENAME), pinsThread).mapNotNull { kind ->
            offers.find { it in kind && (it !in endsThread || ThreadAct.TAKE_OUT !in offers) }
        }

@Composable
private fun ColumnScope.Main(
    thread: ThreadShown,
    offline: Offline?,
    marksRead: Boolean,
    earlier: Int,
    showEarlier: () -> Unit,
    act: (ThreadAct) -> Unit,
) {
    val now = thread.now
    Row(
        Modifier.padding(horizontal = 24.dp).semantics(mergeDescendants = true) { heading() },
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        ThreadSign(now.state, still = true)
        Text(
            remember(now.title) { revealHidden(now.title.oneLine()) },
            inlineContent = marks,
            fontWeight = FontWeight.Medium,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.titleMedium,
        )
    }
    Rows {
        if (offline != null) Column(Modifier.padding(horizontal = 10.dp)) { OfflineLine(offline) }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Tiles(thread.tiles) { one, modifier ->
                Tile(
                    one.label,
                    one.icon,
                    "thread-${one.name}",
                    modifier,
                    thread.able(one),
                    lines = 2,
                ) {
                    act(one)
                }
            }
            if (ThreadAct.RESOLVE in thread.tiles) now.hold?.let { HoldWords(it) }
        }
        SheetGroup {
            if (ThreadAct.TAKE_OUT in thread.offers) ThreadRows(thread, act, pins = false)
            for (one in thread.offers) {
                if (one != ThreadAct.SUGGEST && !(marksRead && one in marksThread)) continue
                MenuRow(one.label, one.icon, "thread-${one.name}", thread.able(one)) { act(one) }
            }
            if (earlier > 0)
                MenuRow(
                    EARLIER,
                    LineIcons.history,
                    "thread-earlier",
                    aside = { Aside("$earlier") },
                    choose = showEarlier,
                )
        }
    }
}

@Composable
private fun HoldWords(hold: ThreadHold, modifier: Modifier = Modifier) =
    Text(
        hold.words,
        modifier.fillMaxWidth().padding(horizontal = 10.dp).testTag("thread-hold"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun ColumnScope.Earlier(sessions: List<ThreadSession>, open: (String) -> Unit) {
    val now = clock(60_000)
    Rows {
        SheetGroup {
            for (one in sessions) SheetRow(
                one.session.title.oneLine().ifBlank { "Session" },
                "earlier-${one.id}",
                opens { open(one.id) },
                detail = ago(one.session.lastActivity, now),
            )
        }
    }
}

/** The step that gives a thread another name. */
@Composable
internal fun ColumnScope.ThreadName(acts: ThreadActs, thread: ThreadShown, dismiss: () -> Unit) {
    val now = thread.now
    val before by rememberSaveable { mutableStateOf(now.title) }
    val naming = acts.naming?.takeIf { it.thread == now.id }
    fun leave() {
        acts.forgetNaming()
        dismiss()
    }
    RetainedEffect(acts) { onRetire { acts.forgetNaming() } }
    LaunchedEffect(naming?.done) { if (naming?.done == true) leave() }
    val changed = now.title != before && naming?.done != true && now.title != naming?.title
    Rename(
        before,
        thread.able(ThreadAct.RENAME) && ThreadAct.RENAME in thread.offers,
        selected = true,
        differs = { sessionTitle(it) != now.title },
        below = {
            if (changed)
                MessageLine(
                    "It is now called \u201c${revealHidden(now.title.oneLine()).text}\u201d.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            naming?.problem?.let { MessageLine(it) }
        },
    ) { typed ->
        val name = sessionTitle(typed)
        if (name != null) acts.rename(now.mission, now.id, name, now.title)
    }
}

/** Whether the menu of the thread's own session keeps the [action] of a session. */
internal fun ThreadShown.keeps(action: RowAction) =
    action != RowAction.RENAME && action != RowAction.SUGGEST || ThreadAct.RENAME in offers

@Composable
private fun TakeOutRow(thread: ThreadShown, act: (ThreadAct) -> Unit) {
    val one = ThreadAct.TAKE_OUT
    MenuRow(
        one.label,
        one.icon,
        "thread-${one.name}",
        thread.able(one),
        detail = STAYS_IN_PROJECT.takeIf { thread.now.movedIn == false },
    ) {
        act(one)
    }
}

/** What the menu of the thread's own session has at its top. */
@Composable
internal fun ThreadRows(thread: ThreadShown, act: (ThreadAct) -> Unit, pins: Boolean = true) {
    if (pins)
        for (one in thread.offers.filter { it in pinsThread }) MenuRow(
            one.label,
            one.icon,
            "thread-${one.name}",
            thread.able(one),
        ) {
            act(one)
        }
    if (ThreadAct.TAKE_OUT in thread.offers) TakeOutRow(thread, act)
    for (one in thread.offers.filter { it in endsThread }) {
        MenuRow(one.label, one.icon, "thread-${one.name}", thread.able(one)) { act(one) }
        if (one == ThreadAct.RESOLVE)
            thread.now.hold?.let {
                HoldWords(it, Modifier.rowFill().padding(start = 10.dp, bottom = 12.dp))
            }
    }
}
