package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.Intent
import android.view.View
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.core.net.toUri
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.protocol.SetupAction.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

@Composable
internal fun SetupFailure(setups: AgentSetups) {
    setups.failure?.let {
        MessageLine(it + LocalSetupComputer.current)
        Action("Try again" + LocalSetupComputer.current, "setup-retry") { setups.refresh() }
    }
}

private val Agent.installLabel
    get() = if (state == AgentState.OUTDATED) "Update" else "Install"
private val SetupAction.progress
    get() = if (this == INSTALL) "Installing…" else "Signing in…"

@Composable
private fun SetupLink(
    address: String,
    label: String,
    tag: String,
    current: () -> Boolean = { true },
) {
    Revealed(address)
    Text("Opening hands this address to your browser, which may remember it.")
    OpenPage(address, label, tag, current = current)
}

@Composable
internal fun OpenPage(
    address: String,
    label: String,
    tag: String,
    look: Look = Look.OUTLINED,
    current: () -> Boolean,
) {
    val context = LocalContext.current
    var failed by remember(address) { mutableStateOf(false) }
    Action(label, tag, look = look) {
        if (current() && validSetupAddress(address)) {
            try {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, address.toUri())
                        .addCategory(Intent.CATEGORY_BROWSABLE)
                )
            } catch (_: ActivityNotFoundException) {
                failed = true
            } catch (_: SecurityException) {
                failed = true
            }
        }
    }
    if (failed) Text("No browser is available.")
}

@Composable
internal fun ProtectPrivateInput() {
    val window = checkNotNull(LocalActivity.current).window
    val view = LocalView.current
    DisposableEffect(view, window) {
        val previous = window.attributes.flags and FLAG_SECURE
        val autofill = view.importantForAutofill
        val capture = view.importantForContentCapture
        window.addFlags(FLAG_SECURE)
        view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        view.importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        onDispose {
            if (previous == 0) window.clearFlags(FLAG_SECURE)
            view.importantForAutofill = autofill
            view.importantForContentCapture = capture
        }
    }
}

@Composable
private fun ProtectSetup(running: Boolean) {
    ProtectPrivateInput()
    val view = LocalView.current
    if (running)
        DisposableEffect(view) {
            val previous = view.keepScreenOn
            view.keepScreenOn = true
            onDispose { view.keepScreenOn = previous }
        }
}

internal val LocalSetupComputer = compositionLocalOf { "" }

@Composable
internal fun AgentSetupScreen(
    machine: MachineSessions,
    target: SetupView,
    connection: Connected?,
    name: String,
    several: Boolean = false,
) {
    val on = if (several) " on $name" else ""
    val setups = machine.setups
    val agent = machine.agents.name(target.agent).marked()
    val run = target.run
    val review = target.review
    val title =
        if (target.action == SIGN_IN) "Sign in to $agent"
        else "${review?.agent?.installLabel ?: "Install"} $agent"
    ProtectSetup(
        run?.running == true && connection != null && setups.running(target.agent)?.id == run.id
    )
    BackHandler { setups.back() }
    CompositionLocalProvider(
        LocalSaveableStateRegistry provides null,
        LocalSetupComputer provides on,
    ) {
        Page(title + on, setups::back, Modifier.testTag("agent-setup")) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (review?.guided != true)
                    Text(title + on, style = MaterialTheme.typography.titleMedium)
                if (target.interrupted)
                    Text(
                        if (target.action == SIGN_IN)
                            "The connection was interrupted. A sign-in stops when its connection closes."
                        else "The connection was interrupted. Installations continue on $name."
                    )
                target.error?.let { MessageLine(if (several) "$name · $it" else it) }
                SetupFailure(setups)
                when {
                    target.unavailable -> Text("The setup result is unavailable.")
                    run != null -> RunDetails(machine, target, run, connection, agent, name)
                    target.starting -> Text("Starting…")
                    target.action == INSTALL -> Unit
                    review?.acpMethod != null -> {
                        if (connection != null) {
                            val current = machine.agents.agent(connection, target.agent)
                            if (current != null)
                                Action("Try again", "setup-retry-acp") {
                                    setups.signIn(connection, current, review.acpMethod)
                                }
                        }
                    }
                    review != null &&
                        review.valid &&
                        review.guided &&
                        connection === review.connection -> {
                        SignInStart(setups, target, review)
                        return@Column
                    }
                    review != null && review.valid && connection === review.connection -> {
                        ReviewCommand(setups, target, review, agent, name)
                        return@Column
                    }
                    else -> Text("Setup changed. Review the action again.")
                }
                if (!target.starting && run?.running != true)
                    Action(
                        if (review?.guided == true) "Close" else "Done",
                        "setup-done",
                        look = if (review?.guided == true) Look.OUTLINED else Look.FILLED,
                        onClick = setups::back,
                    )
            }
        }
    }
}

@Composable
private fun RunDetails(
    machine: MachineSessions,
    target: SetupView,
    run: SetupRun,
    connection: Connected?,
    agent: String,
    name: String,
) {
    val setups = machine.setups
    val owned = setups.owns(run.id)
    val tail = setups.tail(run.id)
    val guided = target.review?.guided == true
    when {
        !run.running && guided -> {
            SignInFailed(target, run, agent)
            SetupResult(machine, run, connection, guided = true)
        }
        !run.running -> {
            if (run.action == INSTALL && tail != null) SetupOutput(tail.text)
            SetupResult(machine, run, connection)
        }
        connection == null -> Text("Disconnected. Waiting to reconnect.")
        setups.running(run.agent)?.id != run.id -> Text("Checking setup status…")
        !owned && run.action == SIGN_IN -> Text("Signing in on another device.")
        guided -> SignInSteps(setups, target, run.id, agent)
        else -> {
            Text(run.action.progress)
            if (tail != null) SetupOutput(tail.text)
            if (!owned) return
            if (run.action == SIGN_IN)
                tail?.link?.let { link ->
                    SetupLink(link, "Open the sign-in page", "setup-link") {
                        setups.view === target &&
                            setups.owns(run.id) &&
                            setups.tail(run.id)?.link == link
                    }
                }
            if (run.action == INSTALL)
                Text(
                    "Every device connected to $name sees the output, including anything the installer echoes back. Never enter a secret here."
                )
            if (target.review?.acpMethod?.kind != "agent") SetupInput(setups, target, run.id, agent)
            Action(
                if (setups.stopping(run.id)) "Stopping…" else "Stop" + LocalSetupComputer.current,
                "setup-stop",
                enabled = !setups.stopping(run.id),
            ) {
                setups.stop(target, run.id)
            }
            ConfirmStop(setups, target, run.id)
        }
    }
}

@Composable
internal fun ConfirmStop(setups: AgentSetups, target: SetupView, id: String) {
    if (!target.confirmStop) return
    AlertDialog(
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn),
        onDismissRequest = { target.confirmStop = false },
        title = { Text("Stop signing in${LocalSetupComputer.current}?") },
        confirmButton = {
            Action("Stop" + LocalSetupComputer.current, "setup-confirm", look = Look.DANGER) {
                setups.stop(target, id)
            }
        },
        dismissButton = {
            Action("Cancel", "setup-dismiss") { target.confirmStop = false }
        },
    )
}

@Composable
private fun ReviewCommand(
    setups: AgentSetups,
    target: SetupView,
    review: SetupReview,
    agent: String,
    name: String,
) {
    val input = remember { TextFieldState() }
    val provider = input.text.toString()
    if (review.provider) {
        var refused by remember { mutableStateOf(false) }
        OutlinedTextField(
            state = input,
            label = { Text("Provider") },
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("setup-provider"),
            keyboardOptions =
                KeyboardOptions(keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false),
            lineLimits = TextFieldLineLimits.SingleLine,
            inputTransformation = keeping(::validProvider) { refused = it },
            isError = refused,
        )
        if (refused) Text(INVALID_ENTRY)
        Text(
            "Use 1 to 64 letters (A–Z, a–z), digits, dots, underscores or hyphens. Start with a letter or digit."
        )
    }
    Text("Whaleshark will run $agent’s own sign-in on $name, as you:")
    val command = review.command(provider).orEmpty()
    Text(
        revealHidden(command),
        inlineContent = marks,
        fontFamily = FontFamily.Monospace,
        modifier = Modifier.testTag("setup-command"),
    )
    if (!validSetupCommand(command))
        Text("The command must fit on one line of at most 500 characters.")
    review.docs?.let {
        SetupLink(it, "Open documentation", "setup-docs") { setups.view === target && review.valid }
    }
    Action(
        "Start" + LocalSetupComputer.current,
        "setup-start",
        enabled = review.accepts(provider),
        look = Look.FILLED,
    ) {
        setups.start(target, provider) { input.text.toString() == provider }
    }
    Action("Cancel", "setup-cancel", onClick = setups::back)
}

/** Those that a server takes which does not say the steps of a sign-in. */
private val oldKeys = listOf(SetupKey.UP, SetupKey.DOWN, SetupKey.ENTER)

internal const val INVALID_ENTRY = "Invalid entry. The change was rejected."

internal fun keeping(valid: (String) -> Boolean, refused: (Boolean) -> Unit) = InputTransformation {
    val refuse = length > 0 && !valid(asCharSequence().toString())
    refused(refuse)
    if (refuse) revertAllChanges()
}

@Composable
internal fun SetupInput(
    setups: AgentSetups,
    target: SetupView,
    id: String,
    agent: String,
    guided: Boolean = false,
) {
    var input by remember { mutableStateOf(TextFieldState()) }
    var visible by remember { mutableStateOf(false) }
    var refused by remember(input) { mutableStateOf(false) }
    var enter by remember { mutableStateOf(true) }
    PasswordField(
        input,
        "Type into $agent",
        Modifier.heightIn(min = 48.dp).testTag("setup-input"),
        visible = visible,
        isError = refused,
        inputTransformation = keeping(::validSetupInput) { refused = it },
    )
    if (refused) Text(INVALID_ENTRY)
    if (guided || target.review?.acpMethod != null)
        SwitchRow("Press Enter after it", "setup-with-enter", enter, side = 0.dp) { enter = it }
    Action(if (visible) "Hide" else "Show", "setup-show") { visible = !visible }
    Action(
        "Send" + LocalSetupComputer.current,
        "setup-send",
        enabled = !setups.sending(id) && validSetupInput(input.text.toString()),
        look = Look.FILLED,
    ) {
        val line = input.text.toString()
        input.clearText()
        input = TextFieldState()
        visible = false
        setups.send(target, id, line, raw = !enter)
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val allKeys = guided || target.review?.acpMethod != null
        for (key in if (allKeys) SetupKey.entries else oldKeys) {
            Action(
                key.wire.replaceFirstChar { it.uppercase() } + LocalSetupComputer.current,
                "setup-${key.wire}",
                enabled = !setups.sending(id),
            ) {
                setups.send(target, id, key)
            }
        }
    }
}

private fun String.mapControls() = buildString {
    for (c in this@mapControls) append(if (c.isISOControl() && c != '\n') ' ' else c)
}

@Composable
internal fun SetupOutput(text: String) {
    val scroll = rememberScrollState()
    LaunchedEffect(scroll) {
        var previousEnd = 0
        snapshotFlow { scroll.value to scroll.maxValue }
            .collect { (position, end) ->
                if (end != Int.MAX_VALUE) {
                    if (position >= previousEnd && !scroll.isScrollInProgress) scroll.scrollTo(end)
                    previousEnd = end
                }
            }
    }
    Text(
        remember(text) { text.mapControls() },
        Modifier.fillMaxWidth()
            .heightIn(max = 280.dp)
            .verticalScroll(scroll)
            .testTag("setup-output"),
        fontFamily = FontFamily.Monospace,
    )
}

@Composable
private fun SetupResult(
    machine: MachineSessions,
    run: SetupRun,
    connection: Connected?,
    guided: Boolean = false,
) {
    if (!guided) SetupOutcome(run, machine.agents, connection)
    if (connection == null) return
    when (val result = machine.agents.current(connection)) {
        is SessionResult.Failure -> {
            MessageLine(result.message + LocalSetupComputer.current)
            Action("Try again" + LocalSetupComputer.current, "setup-agents-retry") {
                machine.agents.refresh(connection)
            }
        }
        null -> Text("Refreshing agents…")
        is SessionResult.Success -> {
            val agent = machine.agents.agent(connection, run.agent) ?: return
            val acpMethod = machine.setups.view?.review?.acpMethod
            if (acpMethod != null && run.state != SetupState.SUCCEEDED)
                Action(
                    "Try again",
                    "setup-again",
                    enabled = machine.setups.canBegin(connection, agent, SIGN_IN),
                ) {
                    machine.setups.signIn(connection, agent, acpMethod)
                }
            if (!guided) {
                agent.version?.let { Text(it.oneLine()) }
                agent.message?.let { Text(it.oneLine()) }
            }
            if (
                (guided ||
                    run.check == AgentState.SIGNED_OUT ||
                    agent.signInUnknown ||
                    machine.setups.view?.interrupted == true) &&
                    agent.offers(SIGN_IN) &&
                    !machine.setups.unsupported
            ) {
                val reason = machine.setups.blocked(agent.id, SIGN_IN)
                Action(
                    (if (guided) "Try again" else "Sign in") + LocalSetupComputer.current,
                    "setup-again",
                    enabled = reason == null,
                    look = Look.FILLED,
                ) {
                    machine.setups.review(connection, agent, SIGN_IN)
                }
                if (reason != null) Text(reason)
            }
        }
    }
}

@Composable
private fun SetupOutcome(run: SetupRun, agents: AgentList, connection: Connected?) {
    val outcome =
        when (run.state) {
            SetupState.SUCCEEDED -> "Command succeeded"
            SetupState.FAILED -> "Command failed"
            SetupState.TIMED_OUT -> "Command timed out"
            SetupState.STOPPED -> "Command stopped"
            else -> "Command outcome unknown"
        }
    Text(outcome + (run.exitCode?.let { " (exit code $it)" } ?: ""))
    val reading = connection != null && agents.current(connection) == null
    val check = run.check?.takeUnless { it == AgentState.READY && reading }
    if (check != null) {
        val installed =
            check == AgentState.READY &&
                connection?.let { agents.agent(it, run.agent) }?.signInUnknown == true
        Text("Agent state: ${if (installed) INSTALLED else check.status().words}")
    }
    if (run.action == SIGN_IN)
        Text("Ready alone does not confirm sign-in to a particular provider.")
}
