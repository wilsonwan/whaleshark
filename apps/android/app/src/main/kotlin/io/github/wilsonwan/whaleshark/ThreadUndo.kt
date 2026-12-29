package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay

/** Offers to take back what was done last on any of the [machines]. There is only one such line. */
@Composable
internal fun UndoLines(machines: List<MachineSessions>, home: HomeView) {
    val last = home.selection.result
    val newest =
        maxOf(
            last?.order ?: 0,
            machines.maxOfOrNull {
                maxOf(
                    it.rowActions.done?.order ?: 0,
                    it.missions.threads.done?.order ?: 0,
                    it.library.gone?.order ?: 0,
                )
            } ?: 0,
        )
    if (last != null) {
        if (last.order == newest) ListResultLine(home.selection, last, home.scope)
        else LaunchedEffect(last) { home.selection.dismiss(last) }
    }
    for (machine in machines) key(machine) {
        val session = machine.rowActions
        if (session.done?.order == newest) UndoLine(machine)
        else LaunchedEffect(session.done) { session.dismissDone() }
        val threads = machine.missions.threads
        if (threads.done?.order == newest) ThreadUndoLine(machine)
        else LaunchedEffect(threads.done) { threads.dismissDone() }
        val library = machine.library
        if (library.gone?.order == newest) LibraryUndoLine(machine)
        else LaunchedEffect(library.gone) { library.gone = null }
    }
}

/** Says what could not be done to a thread, on every page where that can be tried. */
@Composable
internal fun ThreadFailure(acts: ThreadActs?) {
    acts?.failure?.let { Problem(it, acts::dismissFailure) }
}

@Composable
private fun ThreadUndoLine(machine: MachineSessions) {
    val acts = machine.missions.threads
    val done = acts.done ?: return
    val shown = undoTime(LINE_MS)
    LaunchedEffect(done, shown) {
        delay(shown)
        if (acts.done === done) acts.dismissDone()
    }
    val isResolved = done is ThreadDone.Resolved
    if (isResolved && acts.isShown(done.thread)) return
    FloatingLine(Modifier.testTag("undo-line")) {
        if (done is ThreadDone.Left) {
            LeftLine(machine, done)
            return@FloatingLine
        }
        SlimLine(
            done.text,
            "Undo",
            "undo",
            (if (isResolved) ThreadAct.RESOLVE else ThreadAct.RENAME).icon,
            dismiss = acts::dismissDone,
            announced = true,
            enabled = machine.connection != null,
            above = 0.dp,
            under =
                "Its question was closed."
                    .takeIf {
                        done is ThreadDone.Resolved && done.closedQuestion
                    },
            onClick = acts::undo,
        )
    }
}

@Composable
private fun LeftLine(machine: MachineSessions, done: ThreadDone.Left) {
    val acts = machine.missions.threads
    val doors = LocalProjectDoors.current
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 10.dp)) {
        Text(
            done.text,
            Modifier.padding(end = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyMedium,
        )
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            Chip("Undo", "undo", enabled = machine.connection != null, onClick = acts::undo)
            if (doors != null)
                Chip("Open", "open-taken-out") {
                    acts.dismissDone()
                    doors.session(machine.machineId, done.session)
                }
            IconAction(LineIcons.x, "Dismiss", "dismiss-undo", onClick = acts::dismissDone)
        }
    }
}
