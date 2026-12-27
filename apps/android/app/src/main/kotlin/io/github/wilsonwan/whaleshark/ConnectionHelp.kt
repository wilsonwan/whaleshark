package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.AddressCheck
import io.github.wilsonwan.whaleshark.connection.AttachResult
import io.github.wilsonwan.whaleshark.connection.CheckStep
import io.github.wilsonwan.whaleshark.connection.ConnectionLog
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.connection.UnreachableKind
import io.github.wilsonwan.whaleshark.connection.Way
import io.github.wilsonwan.whaleshark.connection.isTailnetHost
import io.github.wilsonwan.whaleshark.connection.wayKind
import io.github.wilsonwan.whaleshark.machines.PhoneNetwork
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

internal enum class HelpStep {
    ONLINE,
    FIND,
    REACH,
    IDENTITY,
    SIGN_IN,
    INSTALL,
    SERVER,
    VERSION,
}

private fun CheckStep.help() = HelpStep.entries[ordinal + 1]

internal enum class StepMark {
    PASSED,
    FAILED,
    CHECKING,
    INSTALLING,
    NOT_CHECKED,
}

/** What a check found: the address it got furthest with, or null before one ran. */
internal data class HelpResult(
    val network: PhoneNetwork,
    val checks: List<AddressCheck>,
    private val givenCount: Int,
    val state: MachineState?,
) {
    val throughHub = (state as? MachineState.Connected)?.throughHub == true

    val best =
        checks.find { it.failed == null } ?: checks.take(givenCount).maxByOrNull { it.passed }

    val answers =
        checks.takeIf { throughHub || it.size > 1 }.orEmpty().map { it.answer(throughHub) }

    val online: Boolean
        get() =
            throughHub ||
                network.online ||
                (best != null && best.passed > CheckStep.Reach.ordinal) ||
                (best?.failure as? AttachResult.Unreachable)?.kind == UnreachableKind.Refused

    val failed: HelpStep?
        get() =
            when {
                !online -> HelpStep.ONLINE
                throughHub || best == null -> null
                best.failed != null -> best.failed?.help()
                state is MachineState.Incompatible -> HelpStep.VERSION
                else -> null
            }

    val lacksServer: Boolean
        get() =
            failed == HelpStep.INSTALL &&
                (best?.failure as? AttachResult.NotInstalled)?.reason == NotInstalledReason.Missing

    fun mark(step: HelpStep): StepMark {
        val failed = failed ?: return StepMark.PASSED
        return when {
            step < failed -> StepMark.PASSED
            step == failed -> StepMark.FAILED
            else -> StepMark.NOT_CHECKED
        }
    }
}

internal fun stepTitle(step: HelpStep, entry: MachineEntry, check: AddressCheck?): String {
    val address = check?.address ?: entry.addresses.first()
    return when (step) {
        HelpStep.ONLINE -> "This phone is online"
        HelpStep.FIND -> "Find ${address.host}"
        HelpStep.REACH -> "Reach port ${address.port}"
        HelpStep.IDENTITY -> "Check it is the same computer"
        HelpStep.SIGN_IN -> "Sign in as ${entry.user}"
        HelpStep.INSTALL -> "Find Whaleshark on the computer"
        HelpStep.SERVER -> "Get an answer from the server"
        HelpStep.VERSION -> "Speak the same version"
    }
}

/**
 * What went wrong at [result]'s failed step, and what the person can do about it, in plain words.
 */
internal fun stepAdvice(result: HelpResult, entry: MachineEntry): String {
    if (result.throughHub) return hubMessage
    val check = result.best
    val failure = check?.failure
    val host = check?.address?.host ?: entry.addresses.first().host
    val port = check?.address?.port ?: entry.addresses.first().port
    fun said(refusal: ConnectionRefusal) = refusal.sentence(entry.name)
    val vpnHint =
        if (isTailnetHost(host) && !result.network.vpn)
            " This address is on a tailnet and no VPN is on: turn on Tailscale on this phone."
        else ""
    return when (result.failed) {
        null -> "Every step works."
        HelpStep.ONLINE ->
            "This phone has no network. Turn on Wi-Fi or mobile data, then check again."
        HelpStep.FIND ->
            "No computer called $host could be found. Check the address in the connection " +
                "settings, or the VPN the address needs.$vpnHint"
        HelpStep.REACH ->
            when ((failure as? AttachResult.Unreachable)?.kind) {
                UnreachableKind.Refused ->
                    "The computer answered, but nothing takes SSH on port $port. Turn on SSH " +
                        "(Remote Login on a Mac, the OpenSSH server on Linux or Windows), or " +
                        "correct the port."
                else ->
                    "The computer did not answer on port $port. Check that it is awake and on " +
                        "the same network or VPN as this phone, and that no firewall blocks the " +
                        "port.$vpnHint"
            }
        HelpStep.IDENTITY ->
            when ((failure as? AttachResult.NeedsPerson)?.reason) {
                is NeedsPersonReason.HostKeyChanged ->
                    said(ConnectionRefusal.HOST_KEY_CHANGED) +
                        " If you set the computer up again, review the new key on the " +
                        "connection page. If not, someone may be in between: do not connect."
                is NeedsPersonReason.HostKeyUnknown ->
                    said(ConnectionRefusal.HOST_KEY_UNKNOWN) +
                        " Connect, then compare the key it shows with the one on the computer."
                else ->
                    ((failure as? AttachResult.Failed)?.message?.let { "$it " } ?: "") +
                        "The SSH connection could not be set up."
            }
        HelpStep.SIGN_IN ->
            when ((failure as? AttachResult.NeedsPerson)?.reason) {
                NeedsPersonReason.KeyUnreadable ->
                    said(ConnectionRefusal.PHONE_KEY_UNREADABLE) +
                        " Make a new one under Settings, Phone key. The computer must then let " +
                        "this phone in again."
                NeedsPersonReason.KeyNotKnown ->
                    said(ConnectionRefusal.NOT_LET_IN) +
                        " Run the line on the connection page in a terminal on the computer. Or " +
                        "open Whaleshark there, go to Settings, Connections, choose Add a phone " +
                        "and scan the code."
                else ->
                    said(ConnectionRefusal.SIGN_IN_REFUSED) +
                        " Connect and sign in once as ${entry.user} with the password, and let " +
                        "this phone in. Or open " +
                        "Whaleshark on the computer, go to Settings, Connections, choose Add " +
                        "a phone and scan the code."
            }
        HelpStep.INSTALL ->
            if ((failure as? AttachResult.NotInstalled)?.reason == NotInstalledReason.Old)
                said(ConnectionRefusal.SERVER_OLD)
            else said(ConnectionRefusal.NOT_INSTALLED)
        HelpStep.SERVER ->
            when (failure) {
                AttachResult.NotRunning ->
                    said(ConnectionRefusal.STOPPED) +
                        " Open the connection page and choose Repair server."
                is AttachResult.Failed -> failure.message
                else -> "The server did not answer."
            }
        HelpStep.VERSION -> said(result.state.refusal() ?: ConnectionRefusal.SERVER_OLD)
    }
}

private const val hubMessage = "Connected through the hub."

private val AddressCheck.answers
    get() = passed > CheckStep.SignIn.ordinal

private fun AddressCheck.answer(throughHub: Boolean): String {
    val address = if (address.port == 22) address.host else "${address.host} port ${address.port}"
    if ((failure as? AttachResult.NeedsPerson)?.reason is NeedsPersonReason.HostKeyChanged)
        return ConnectionRefusal.HOST_KEY_CHANGED.sentence(address) +
            " If you did not set up the computer again, do not connect to this address."
    val way = wayKind(this.address.host)?.let { "${it.words} ($address)" } ?: address
    if (!throughHub) return "$way ${if (answers) "answers." else "does not answer."}"
    return when (failed) {
        CheckStep.Find -> "$way could not be found."
        CheckStep.Reach -> "$way does not answer."
        CheckStep.Identity -> "$way failed the identity check."
        CheckStep.SignIn -> "Sign-in failed for $way."
        CheckStep.Install -> "$way failed the installation check."
        CheckStep.Server -> "$way failed the server check."
        null -> "$way answers."
    }
}

private fun AddressCheck.logLine(): String {
    val what =
        when (val failure = failure) {
            null -> "every step passed"
            is AttachResult.Unreachable -> "stopped at $failed: ${failure.kind}"
            is AttachResult.NeedsPerson -> "stopped at $failed: ${failure.reason::class.simpleName}"
            is AttachResult.NotInstalled -> "stopped at $failed: not installed, ${failure.reason}"
            AttachResult.NotRunning -> "stopped at $failed: not running"
            is AttachResult.Failed -> "stopped at $failed: failed"
        }
    return "check $address: $what"
}

/**
 * The text to copy: the app's version, the phone's network, the connection log's classified lines
 * and each address's outcome. No key, password, answer or message text.
 */
internal fun helpLog(result: HelpResult, lines: List<String>): String = buildString {
    appendLine("Whaleshark for Android $shownAppVersion, Android ${Build.VERSION.RELEASE}")
    appendLine(
        "phone: ${if (result.online) "online" else "offline"}, " +
            "VPN ${if (result.network.vpn) "on" else "off"}"
    )
    if (result.throughHub) appendLine(hubMessage)
    for (line in lines) appendLine(line)
    for (check in result.checks) appendLine(check.logLine())
    if (result.state is MachineState.Incompatible)
        appendLine("server protocol ${result.state.protocol}, app protocol 1")
}

private fun Context.copyLog(text: String) {
    getSystemService(ClipboardManager::class.java)
        .setPrimaryClip(ClipData.newPlainText("Connection log", text))
}

/**
 * Checks every way to a computer and keeps the log. The addresses of the connection itself, which
 * may ask the person, are checked one after the other.
 */
internal class ConnectionHelp(
    private val entry: MachineEntry,
    private val network: () -> PhoneNetwork,
    private val scope: CoroutineScope? = null,
    private val ways: () -> List<Way> = { givenWays(entry) },
    private val check: suspend (MachineEntry, Way, ConnectionLog) -> AddressCheck,
) {
    /** Checks in the app's scope once; the result is kept for later visits. */
    fun open(state: () -> MachineState?) {
        if (result == null) again(state)
    }

    fun again(state: () -> MachineState?) {
        if (!running) scope?.launch { run(state) }
    }

    var running by mutableStateOf(false)
        private set

    var result by mutableStateOf<HelpResult?>(null)
        private set

    var log by mutableStateOf("")
        private set

    private var lines = emptyList<String>()

    fun update(state: MachineState?) {
        val last = result?.takeUnless { running } ?: return
        val throughHub = state is MachineState.Connected && state.throughHub
        val done =
            when {
                last.throughHub != throughHub -> last.copy(state = state)
                state is MachineState.Connected && last.failed == HelpStep.INSTALL ->
                    last.copy(
                        checks =
                            last.checks.map {
                                if (it == last.best) it.copy(failed = null, failure = null) else it
                            },
                        state = state,
                    )
                else -> return
            }
        result = done
        log = helpLog(done, lines)
    }

    suspend fun run(state: () -> MachineState?) {
        if (running) return
        running = true
        val heard = mutableListOf<String>()
        val record = ConnectionLog { synchronized(heard) { heard += it } }
        try {
            val phone = network()
            val (told, given) = ways().partition { it.isLearned }
            val checks = coroutineScope {
                val beside = told.map { async { check(entry, it, record) } }
                given.map { check(entry, it, record) } + beside.awaitAll()
            }
            val done = HelpResult(phone, checks, given.size, state())
            result = done
            lines = synchronized(heard) { heard.toList() }
            log = helpLog(done, lines)
        } finally {
            running = false
        }
    }
}

@Composable
internal fun ConnectionHelpPage(
    machine: Machine,
    dialogs: ServerDialogs,
    back: (() -> Unit)?,
    connect: () -> Unit,
) {
    val app = LocalContext.current.applicationContext as? WhalesharkApp ?: return
    val help = remember(machine.entry) { app.connectionHelp(machine.entry) }
    val state = machine.state()
    val latest by rememberUpdatedState(state)
    LaunchedEffect(help) { help.open { latest } }
    LaunchedEffect(state, help.result) { help.update(state) }
    val panel = machine.server
    val view = panel?.let { key(it) { it.view() } }
    ConnectionHelpContent(
        machine.entry,
        help,
        back,
        connect,
        installs = view?.installing == true,
        install = {
            if (panel != null && view != null)
                InstallFromHelp(machine.name, state, panel, view, dialogs, connect)
        },
    ) {
        help.again { latest }
    }
}

/** An app that has not found out itself that the server is missing connects first. */
@Composable
private fun InstallFromHelp(
    name: String,
    state: MachineState?,
    panel: ServerPanel,
    view: ServerView,
    dialogs: ServerDialogs,
    connect: () -> Unit,
) {
    val modifier = Modifier.padding(start = 60.dp, end = 20.dp, bottom = 12.dp)
    if (view.installsNext(state)) return InstallHere(name, panel, view, dialogs, modifier)
    Action(
        "Install",
        "install-next",
        modifier,
        enabled = state !is MachineState.Connecting,
        look = Look.FILLED,
    ) {
        panel.want()
        connect()
    }
}

@Composable
private fun ConnectionHelpContent(
    entry: MachineEntry,
    help: ConnectionHelp,
    back: (() -> Unit)?,
    connect: () -> Unit,
    installs: Boolean,
    install: @Composable () -> Unit,
    again: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val result = help.result
    var copied by remember(help.log) { mutableStateOf(false) }
    Page("Connection help", back, Modifier.testTag("connection-help")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            val throughHub = !help.running && result?.throughHub == true
            for (step in HelpStep.entries) {
                if (throughHub && (step == HelpStep.FIND || step == HelpStep.REACH)) continue
                val mark =
                    when {
                        help.running ->
                            if (step == HelpStep.ONLINE) StepMark.CHECKING else StepMark.NOT_CHECKED
                        result == null -> StepMark.NOT_CHECKED
                        installs && step == HelpStep.INSTALL && result.failed == step ->
                            StepMark.INSTALLING
                        else -> result.mark(step)
                    }
                StepRow(stepTitle(step, entry, result?.best), mark, step)
                if (mark == StepMark.FAILED && result != null)
                    Text(
                        stepAdvice(result, entry),
                        Modifier.padding(start = 60.dp, end = 20.dp, bottom = 12.dp)
                            .testTag("help-advice"),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                if (
                    mark == StepMark.FAILED &&
                        (step == HelpStep.INSTALL || step == HelpStep.VERSION)
                )
                    UpdateHere(
                        { it.entry.id == entry.id },
                        Modifier.padding(start = 60.dp, end = 20.dp, bottom = 12.dp),
                    )
                if (step == HelpStep.INSTALL && !help.running && result?.lacksServer == true)
                    install()
            }
            if (!help.running && result != null && result.answers.isNotEmpty())
                Text(
                    result.answers.joinToString("\n"),
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("help-ways"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            if (help.running)
                Text(
                    "Checking each step. This can take up to a minute.",
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("help-checking"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            else if (result != null && result.failed == null)
                Text(
                    if (throughHub) stepAdvice(result, entry)
                    else
                        "Every step works. If the app still does not connect, copy the log and " +
                            "share it with whoever helps you.",
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("help-advice"),
                    style = MaterialTheme.typography.bodyMedium,
                )
            FlowRow(
                Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
                Arrangement.spacedBy(8.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                Action(
                    "Check again",
                    "help-again",
                    enabled = !help.running,
                    look = if (result?.lacksServer == true) Look.OUTLINED else Look.FILLED,
                    onClick = again,
                )
                if (result?.failed == HelpStep.IDENTITY || result?.failed == HelpStep.SIGN_IN)
                    Action("Connect", "help-connect", enabled = !help.running, onClick = connect)
                Action(
                    if (copied) "Copied" else "Copy log",
                    "help-copy",
                    enabled = !help.running && help.log.isNotEmpty(),
                    icon = LineIcons.copy,
                ) {
                    context.copyLog(help.log)
                    copied = true
                }
            }
            Text(
                "The log holds the app's version, the addresses and what each step found. It " +
                    "holds no keys, passwords or messages.",
                Modifier.padding(horizontal = 20.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

@Composable
private fun StepRow(title: String, mark: StepMark, step: HelpStep) {
    val colors = LocalWhalesharkColors.current
    val (icon, tint, words) =
        when (mark) {
            StepMark.PASSED ->
                Triple(LineIcons.circleCheck, colors[ColorTokens.statusDone], "Works")
            StepMark.FAILED ->
                Triple(LineIcons.circleX, colors[ColorTokens.statusError], "Fails here")
            StepMark.CHECKING ->
                Triple(LineIcons.circleDot, colors[ColorTokens.statusWorking], "Checking")
            StepMark.INSTALLING ->
                Triple(LineIcons.circleDot, colors[ColorTokens.statusWorking], "Installing")
            StepMark.NOT_CHECKED ->
                Triple(LineIcons.circle, colors[ColorTokens.textMuted], "Not checked")
        }
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .semantics(mergeDescendants = true) { stateDescription = words }
            .testTag("help-${step.name.lowercase()}")
            .padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(24.dp), tint = tint)
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            if (mark != StepMark.NOT_CHECKED)
                Text(
                    words,
                    color = tint,
                    style = MaterialTheme.typography.bodySmall,
                )
        }
    }
}
