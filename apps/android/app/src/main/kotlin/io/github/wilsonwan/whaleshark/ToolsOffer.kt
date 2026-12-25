package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Answer
import io.github.wilsonwan.whaleshark.protocol.DEVICE_TOOLS
import io.github.wilsonwan.whaleshark.protocol.DeviceSetup
import io.github.wilsonwan.whaleshark.protocol.EmulatorSettings
import io.github.wilsonwan.whaleshark.protocol.INSTALL_DEVICE_TOOLS
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.SetupProgress
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.protocol.ToolsOffer
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlinx.coroutines.launch

private const val GIGABYTE = 1e9
private const val MEGABYTE = 1e6
private const val LONGEST_IN_MINUTES = 5400

/** A size such as `10 MB`, or how much of another one it is, such as `0.9 of 2.9 GB`. */
internal fun inSize(bytes: Long, of: Long? = null): String {
    val isLarge = (of ?: bytes) >= GIGABYTE
    fun inUnit(size: Long): String {
        val number = size / if (isLarge) GIGABYTE else MEGABYTE
        return if (isLarge && number < 9.95) String.format(Locale.ROOT, "%.1f", number)
        else number.roundToLong().toString()
    }
    return inUnit(bytes) + of?.let { " of ${inUnit(it)}" }.orEmpty() + if (isLarge) " GB" else " MB"
}

private fun minutesLeft(seconds: Long) =
    if (seconds < LONGEST_IN_MINUTES) "${(seconds / 60.0).roundToInt().coerceAtLeast(1)} min left"
    else "${(seconds / 3600.0).roundToInt()} h left"

internal fun ToolsOffer.sizes() =
    "This happens once: ${inSize(download)} to download, about ${inSize(disk)} on the disk."

private fun SetupProgress.words() =
    if (isUnpacking) "Unpacking"
    else listOfNotNull(inSize(received, total), secondsLeft?.let(::minutesLeft)).joinToString(", ")

/** What the installation of a [version] of Android is, or without one that of what is missing. */
internal class OfferedTools(private val machine: MachineSessions, val version: String?) {
    private val calls = machine.actions.devices

    var offer by mutableStateOf<ToolsOffer?>(null)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    var isBusy by mutableStateOf(false)
        private set

    var reads by mutableIntStateOf(0)
        private set

    val hasFailed
        get() = offer == null && problem != null

    fun readAgain() {
        problem = null
        reads++
    }

    suspend fun read(connection: Connected) {
        when (val result = calls.offerTools(connection, version)) {
            is Success -> offer = result.value
            is Failure -> {
                offer = null
                problem = result.message
            }
        }
    }

    /** Accepts the terms of the offer that is shown. [ended] hears why it did not begin. */
    fun accept(emulator: EmulatorSettings? = null, ended: (Failure?) -> Unit = {}) {
        val connection = machine.connection ?: return
        val accepted = offer ?: return
        if (isBusy) return
        isBusy = true
        problem = null
        machine.scope.launch {
            val refusal = calls.installTools(connection, accepted.id, emulator) as? Failure
            isBusy = false
            if (refusal != null) {
                problem = refusal.message
                reads++
            }
            ended(refusal)
        }
    }
}

/** Null where the server does not install tools. */
@Composable
internal fun rememberOffer(
    machine: MachineSessions,
    connection: Connected?,
    version: String? = null,
): OfferedTools? {
    val offered = remember(machine, version) { OfferedTools(machine, version) }
    val source = connection?.takeIf { DEVICE_TOOLS in it.features }
    LaunchedEffect(offered, source, offered.reads) { source?.let { offered.read(it) } }
    return offered.takeIf { source != null }
}

/** Opens the terms of an offer, where they can be accepted too. */
@Composable
internal fun ReadTerms(terms: String, enabled: Boolean, accept: () -> Unit) {
    var isOpen by remember { mutableStateOf(false) }
    TextButton(
        { isOpen = true },
        Modifier.heightIn(min = touchTarget).testTag("read-terms"),
        contentPadding = PaddingValues(0.dp),
    ) {
        Text("Read Google’s terms")
    }
    if (!isOpen) return
    val close = { isOpen = false }
    val parts = remember(terms) { terms.split(Regex("\n{2,}")).filter { it.isNotBlank() } }
    Sheet("Google’s terms for the Android tools", close, tall = true) {
        LazyColumn(
            Modifier.weight(1f).testTag("terms"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(parts) { Muted(it) }
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            Arrangement.spacedBy(8.dp, Alignment.End),
        ) {
            Action("Close", "close-terms", onClick = close)
            Action("Accept and install", "accept-terms", enabled = enabled, look = Look.FILLED) {
                close()
                accept()
            }
        }
    }
}

/** Offers what [computer] lacks, once the person accepts the terms of its maker. */
@Composable
internal fun MissingTools(
    machine: MachineSessions,
    setup: DeviceSetup,
    computer: String,
    connection: Connected?,
) {
    val offered = rememberOffer(machine, connection)
    val offer = offered?.offer
    val enabled = connection != null && offer != null && !offered.isBusy
    val what =
        if (setup.forEmulators) "To run apps, $computer needs Google’s emulator."
        else "To reach a phone, $computer needs Google’s program for that."
    Muted(listOfNotNull(what, offer?.sizes()).joinToString(" "), align = TextAlign.Center)
    (offered?.problem ?: setup.problem)?.let { problem ->
        Text(
            problem.marked(),
            Modifier.testTag("tools-problem").semantics { liveRegion = LiveRegionMode.Polite },
            color = MaterialTheme.colorScheme.error,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    if (offered?.hasFailed == true)
        Action("Try again", "retry-offer", enabled = connection != null) { offered.readAgain() }
    else
        Action("Accept and install", "accept-tools", enabled = enabled, look = Look.FILLED) {
            offered?.accept()
        }
    if (offer != null) ReadTerms(offer.terms, enabled) { offered.accept() }
}

/** How far an installation is. */
@Composable
internal fun ToolsProgress(
    machine: MachineSessions,
    setup: DeviceSetup,
    modifier: Modifier = Modifier,
) {
    val progress = setup.progress ?: return
    val what = setup.version?.let { "Android ${it.marked()}" } ?: "the Android tools"
    var isEnding by remember { mutableStateOf(false) }
    val connection = machine.connection
    Column(modifier.fillMaxWidth().testTag("tools-progress"), Arrangement.spacedBy(8.dp)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FlowRow(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) {
                Text(
                    "Installing $what",
                    Modifier.alignByBaseline().semantics { liveRegion = LiveRegionMode.Polite },
                    style = MaterialTheme.typography.bodyLarge,
                )
                Muted(progress.words(), Modifier.alignByBaseline())
            }
            Chip(
                "Cancel",
                "cancel-tools",
                label = "Cancel the installation of $what",
                enabled = connection != null && !isEnding,
                filled = true,
            ) {
                if (connection == null) return@Chip
                isEnding = true
                machine.scope.launch {
                    machine.actions.devices.cancelTools(connection)
                    isEnding = false
                }
            }
        }
        val bar = Modifier.fillMaxWidth().semantics { contentDescription = "Installation of $what" }
        if (progress.isUnpacking || progress.total <= 0) LinearProgressIndicator(bar)
        else LinearProgressIndicator({ progress.received.toFloat() / progress.total }, bar)
    }
}

internal val ItemContent.ToolRun.installsTools
    get() = (tool as? Tool.Other)?.name?.endsWith(INSTALL_DEVICE_TOOLS) == true

/** What an agent wants to be installed, with the terms that a yes accepts. */
@Composable
internal fun ToolsAsked(details: RequestDetails.Approval, request: PendingRequest) {
    details.reason?.let { Explained(it) }
    val machine = LocalBuildDesk.current?.machine
    val connection = machine?.connection
    val offered = machine?.let { rememberOffer(it, connection) }
    val offer = offered?.offer
    if (offer != null)
        ReadTerms(offer.terms, enabled = connection != null && !request.busy) {
            val accepted = details.choices.first { it.allows }
            connection?.let { request.answer(it, Answer.Approval(accepted.id)) }
        }
    else if (offered == null || offered.hasFailed) details.more?.let { Explained(it) }
}

/** How far the installation is that an agent waits for. */
@Composable
internal fun AgentToolsProgress(machine: MachineSessions) {
    val setup = machine.devices.list?.setup ?: return
    if (setup.version == null) ToolsProgress(machine, setup, Modifier.padding(vertical = 8.dp))
}
