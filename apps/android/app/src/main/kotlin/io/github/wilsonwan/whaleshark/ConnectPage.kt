package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.computers.ConnectState
import io.github.wilsonwan.whaleshark.computers.ConnectStep
import io.github.wilsonwan.whaleshark.computers.Connecting
import io.github.wilsonwan.whaleshark.computers.Ending
import io.github.wilsonwan.whaleshark.computers.Problem
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.theme.pageTitle

private val buttonWidth = 240.dp

/** Connects to computers of the list, and asks for access where this phone has none. */
@Composable
internal fun ConnectPage(
    attempt: Connecting,
    again: (List<ListedComputer>) -> Unit,
    byHand: (ListedComputer) -> Unit,
    stop: () -> Unit,
) {
    val state by attempt.state.collectAsState()
    val step = state.step
    val connected = step == ConnectStep.Ended(Ending.CONNECTED)
    val ended = step is ConnectStep.Ended && !connected
    val only = attempt.computers.singleOrNull()
    val latestStop by rememberUpdatedState(stop)
    BackHandler(onBack = stop)
    RetainedEffect(Unit) { onRetire { latestStop() } }
    LaunchedEffect(attempt, connected) { if (connected) latestStop() }
    if (!ended) KeepAwake()
    Page(if (only != null) "Connect to ${only.name}" else "Connect to your other computers", stop) {
        Column(
            Modifier.fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(24.dp)
                .testTag("connect-listed"),
            Arrangement.spacedBy(20.dp, Alignment.CenterVertically),
            Alignment.CenterHorizontally,
        ) {
            if (step == ConnectStep.Connecting)
                Action(
                    "Cancel",
                    "connect-stop",
                    Modifier.widthIn(min = buttonWidth),
                    onClick = stop,
                )
            if (!ended && step !is ConnectStep.Comparing)
                CircularProgressIndicator(Modifier.size(32.dp))
            StepText(state)
            for (problem in state.problems) MessageLine(problemText(problem), TextAlign.Center)
            if (step is ConnectStep.Comparing) SameNumber(attempt)
            else if (step != ConnectStep.Connecting && !connected)
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    if (ended)
                        Action(
                            if (attempt.hasAsked) "Ask again" else "Try again",
                            "connect-again",
                            Modifier.widthIn(min = buttonWidth),
                            look = Look.FILLED,
                        ) {
                            again(attempt.computers.filter { it !in state.connected })
                        }
                    if (state.mayUsePassword() && only != null)
                        Action(
                            "Use the password instead",
                            "connect-by-hand",
                            Modifier.widthIn(min = buttonWidth),
                        ) {
                            byHand(only)
                        }
                    Action(
                        if (ended) "Close" else "Cancel",
                        "connect-stop",
                        Modifier.widthIn(min = buttonWidth),
                        onClick = stop,
                    )
                }
        }
    }
}

private fun ConnectState.mayUsePassword(): Boolean {
    val now = step
    val waits = now is ConnectStep.Asking || now is ConnectStep.Ended && now.end != Ending.CONNECTED
    return waits && problems.none { it.problem == Problem.OtherKey }
}

@Composable
private fun StepText(state: ConnectState) {
    val waiting = namesText(state.waiting)
    val connected =
        state.connected
            .takeIf { it.isNotEmpty() }
            ?.let {
                "${namesText(it.map(ListedComputer::name))} ${if (it.size > 1) "are" else "is"} connected."
            }
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        when (val step = state.step) {
            ConnectStep.Trying,
            ConnectStep.Connecting -> Headline("Connecting to $waiting…")
            is ConnectStep.Asking -> {
                connected?.let { Line(it) }
                Headline("Open Whaleshark on a device that is connected to $waiting")
                val number = step.number
                if (number == null) Line("A number shows here once that device is there.")
                else {
                    PairNumber(number)
                    Line("Press “Let in” there if it shows the same number.")
                }
            }
            is ConnectStep.Comparing -> {
                PairNumber(step.number)
                Headline("Does the other device show ${grouped(step.number)} too?")
                Line("If it does, this phone connects to $waiting.")
            }
            is ConnectStep.Ended -> {
                connected?.let { Line(it) }
                endingText(step.end, state.waiting)?.let { Line(it) }
            }
        }
    }
}

@Composable
private fun Headline(text: String) =
    Text(
        text,
        Modifier.semantics {
                heading()
                liveRegion = LiveRegionMode.Polite
            }
            .testTag("connect-title"),
        style = pageTitle.copy(fontSize = 24.sp, lineHeight = 30.sp),
        textAlign = TextAlign.Center,
    )

@Composable
private fun Line(text: String) =
    Text(
        text,
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyLarge,
        textAlign = TextAlign.Center,
    )

@Composable
private fun SameNumber(attempt: Connecting) {
    val guard = rememberAnswerGuard(attempt)
    Column(Modifier.guarded(guard), horizontalAlignment = Alignment.CenterHorizontally) {
        if (guard.covered) MessageLine(COVERED, TextAlign.Center)
        Action(
            "Yes, connect",
            "same-number",
            Modifier.widthIn(min = buttonWidth),
            look = Look.FILLED,
        ) {
            attempt.compared(true)
        }
        Action("No, stop", "other-number", Modifier.widthIn(min = buttonWidth)) {
            attempt.compared(false)
        }
    }
}
