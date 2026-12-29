package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import io.github.wilsonwan.whaleshark.protocol.ThreadMention

/** What the row of a thread shows and offers. A row is drawn again only when this changes. */
@Immutable
internal data class ThreadFacts(
    val id: String,
    /** Its session to open, or null when the computer lists none. */
    val opens: String?,
    /** Whether its conversation is open beside the list. */
    val isOpen: Boolean,
    /** The thread while it has not started, for its task that a press opens. */
    val planned: ThreadMention?,
    val title: String,
    val state: ThreadState,
    val unread: Boolean,
    val line: Status?,
    val linked: Linked?,
    /** Since when it is so, or null for one that has not started. */
    val age: String?,
    /** What a screen reader says for the row. */
    val label: String,
    val offers: List<ThreadAct>,
    /** Whether it cannot be resolved just now. */
    val held: Boolean,
    val hasMenu: Boolean,
    val connected: Boolean,
) {
    /** What a swipe to the left opens. No swipe does anything by itself. */
    val sides
        get() =
            SwipeSides(
                null,
                if (!connected) emptyList()
                else
                    listOf(pinsThread, setOf(ThreadAct.RENAME), endsThread).mapNotNull { kind ->
                        offers.find { it in kind }
                    },
                null,
                if (held) setOf(ThreadAct.RESOLVE) else emptySet(),
            )
}

internal fun MissionView.facts(thread: MissionThread): ThreadFacts {
    val stands = thread.now(id, members)
    return ThreadFacts(
        thread.id,
        thread.own?.takeIf { session(it) != null },
        thread.own != null && thread.own == doors.pane?.session,
        ThreadMention(thread.id, null, thread.title, thread.about).takeIf {
            suggestions?.starts == true && thread.isNotStarted
        },
        thread.title,
        thread.state,
        thread.unread,
        thread.line(),
        thread.linked,
        ago(thread.since, now).takeIf { thread.state != ThreadState.SUGGESTED },
        thread.label(now),
        sessions.missions.threads.offers(stands).filter {
            it != ThreadAct.TAKE_OUT || stands.movedIn == true
        },
        stands.hold != null,
        sessions.hasThreadMenu(stands),
        source.connected != null,
    )
}

/** What the rows of threads do, which is the same object for as long as the list is there. */
@Stable
internal class ThreadRowActs(
    val swipes: Swipes,
    val open: (session: String) -> Unit,
    val read: (ThreadMention) -> Unit,
    val choose: (thread: String, ThreadAct) -> Unit,
    val showMenu: (thread: String) -> Unit,
)

@Composable
internal fun rememberThreadRowActs(
    machine: MachineSessions,
    mission: String,
    list: LazyListState,
    menu: ThreadMenuPlace,
    open: (session: String) -> Unit,
    read: (ThreadMention) -> Unit,
): ThreadRowActs {
    val swipes = rememberSwipes(list)
    val opens by rememberUpdatedState(open)
    val reads by rememberUpdatedState(read)
    return remember(machine, mission, swipes, menu) {
        ThreadRowActs(
            swipes,
            { opens(it) },
            { reads(it) },
            { thread, act ->
                if (act == ThreadAct.RENAME) menu.open(thread, ThreadMenuStep.RENAME)
                else machine.missions.threads.act(act, mission, thread)
            },
            { menu.open(it) },
        )
    }
}

/** Closes the row that stands open when anything else is pressed, which then does nothing. */
internal fun Modifier.closesSwipes(swipes: Swipes) =
    pointerInput(swipes) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, PointerEventPass.Initial)
            swipes.touched = null
            // The rows note in the main pass that they were touched, before the list has its turn.
            awaitPointerEvent()
            val open = swipes.open
            if (open == null || swipes.touched == open) return@awaitEachGesture
            swipes.open = null
            while (true) {
                val change =
                    awaitPointerEvent(PointerEventPass.Initial).changes.find { it.id == down.id }
                if (change == null) return@awaitEachGesture
                val moved = (change.position - down.position).getDistance()
                if (moved > viewConfiguration.touchSlop) return@awaitEachGesture
                if (!change.pressed) {
                    change.consume()
                    return@awaitEachGesture
                }
            }
        }
    }

/** The [row] of a thread, with what a swipe, a press and holding it do. */
@Composable
internal fun ThreadSwipe(
    facts: ThreadFacts,
    acts: ThreadRowActs,
    row: @Composable (Modifier) -> Unit,
) {
    val id = facts.id
    val sides = remember(facts) { facts.sides }
    SwipeRow(
        acts.swipes,
        id,
        sides,
        { act, done ->
            acts.choose(id, act)
            done(false)
        },
    ) { openedOr ->
        val session = facts.opens
        val planned = facts.planned
        val presses =
            if (session == null && planned == null && !facts.hasMenu) Modifier
            else
                Modifier.combinedClickable(
                    role = Role.Button,
                    onClickLabel = "Read the task".takeIf { planned != null },
                    onLongClickLabel = OPEN_THREAD_MENU.takeIf { facts.hasMenu },
                    // Without an action, a hold would open the thread like a press.
                    onLongClick = { if (facts.hasMenu) acts.showMenu(id) },
                    hapticFeedbackEnabled = facts.hasMenu,
                    onClick = {
                        openedOr {
                            when {
                                planned != null -> acts.read(planned)
                                session != null -> acts.open(session)
                                else -> acts.showMenu(id)
                            }
                        }
                    },
                )
        row(
            presses.testTag("thread-$id").clearAndSetSemantics {
                contentDescription = facts.label
                if (facts.isOpen) selected = true
                val able = facts.offers.takeIf { facts.connected }.orEmpty()
                customActions = able.map { act ->
                    CustomAccessibilityAction(act.label) {
                        acts.choose(id, act)
                        true
                    }
                }
            }
        )
    }
}
