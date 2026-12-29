package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput

/** Longer than rows take to move, so that a tap for what stood there before is over. */
private const val REST_MS = 400L

/** Keeps a list whose rows move by themselves from doing so under the finger. */
@Stable
internal class ListRest(val list: LazyListState) {
    /** Whether a finger is on the list. */
    var touched by mutableStateOf(false)
        private set

    val busy
        get() = touched || list.isScrollInProgress

    /** What the list showed last, for the same [choice] of the person. */
    var shown = emptyList<MissionSection>()
        private set

    private var choice: Any? = null
    private var places = emptyMap<Any, Int>()
    private var moving = false
    private var early = false

    fun shownFor(choice: Any?) = if (choice == this.choice) shown else emptyList()

    /** Does what a press asks for, unless the rows had just moved when the finger came down. */
    fun press(act: () -> Unit) {
        if (!early) act()
    }

    /** Says that something else moved the rows. */
    fun moved() {
        moving = true
        moves++
    }

    /** Counts the times at which the rows moved by themselves. */
    var moves by mutableIntStateOf(0)
        private set

    fun touch(pressed: Boolean) {
        if (pressed && !touched) early = moving
        touched = pressed
    }

    fun lifted() {
        if (!touched) early = false
    }

    fun settled() {
        moving = false
    }

    /** Takes in what the list shows now, and keeps the page in place when rows moved. */
    fun show(choice: Any?, sections: List<MissionSection>, keys: List<Any>) {
        val same = choice == this.choice
        if (!same && this.choice != null) list.requestScrollToItem(0)
        val before = places
        shown = sections
        this.choice = choice
        places = keys.withIndex().associate { it.value to it.index }
        if (!same || before.isEmpty() || before == places) return
        moved()
        keepPlace(before)
    }

    private fun keepPlace(before: Map<Any, Int>) {
        if (list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset == 0)
            return list.requestScrollToItem(0)
        val visible =
            list.layoutInfo.visibleItemsInfo.filter { it.index >= list.firstVisibleItemIndex }
        val key = resting(visible.map { it.key }, before, places) ?: return
        if (key != visible.first().key)
            list.requestScrollToItem(
                places.getValue(key),
                -visible.first { it.key == key }.offset,
            )
    }
}

/** Tells [rest] what the list shows, as the [keys] of its items. */
@Composable
internal fun Follow(
    rest: ListRest,
    choice: Any?,
    sections: List<MissionSection>,
    keys: List<Any>,
) {
    SideEffect(rest, choice, keys, sections) {
        Snapshot.withoutReadObservation { rest.show(choice, sections, keys) }
    }
    LaunchedEffect(rest, rest.moves) {
        val from = withFrameMillis { it }
        do {
            val passed = withFrameMillis { it } - from
        } while (passed < REST_MS)
        rest.settled()
    }
}

/** The last [value] from before a finger came down on the list of [rest], for what is above it. */
@Composable
internal fun <T> steady(rest: ListRest, value: T): T {
    val kept = remember(rest) { mutableStateOf(value) }
    val now = if (rest.touched) kept.value else value
    SideEffect(rest, now) {
        if (kept.value != now) {
            kept.value = now
            rest.moved()
        }
    }
    return now
}

/** Follows the finger on the list of [rest] without taking anything from it. */
internal fun Modifier.follows(rest: ListRest) =
    pointerInput(rest) {
        try {
            awaitPointerEventScope {
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    rest.touch(event.changes.any { it.pressed })
                    awaitPointerEvent(PointerEventPass.Final)
                    rest.lifted()
                }
            }
        } finally {
            rest.touch(false)
        }
    }
