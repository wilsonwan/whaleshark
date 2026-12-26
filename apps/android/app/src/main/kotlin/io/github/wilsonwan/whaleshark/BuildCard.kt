package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.BUILDS
import io.github.wilsonwan.whaleshark.protocol.BUILD_FILES
import io.github.wilsonwan.whaleshark.protocol.BuildOpening
import io.github.wilsonwan.whaleshark.protocol.BuildState
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceKind
import io.github.wilsonwan.whaleshark.protocol.DevicePlatform
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.Emulators
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlinx.coroutines.launch

private const val MEBIBYTE = 1024L * 1024
private val widest = 480.dp

/** The conversation that a card is in, and the way to its other pages. */
internal class CardDesk(
    val machine: MachineSessions,
    val session: String,
    val openPage: ((String) -> Unit)?,
) {
    fun show(device: String) {
        machine.devices.shown[session] = device
        openPage?.invoke(DEVICE)
    }
}

internal val LocalCardDesk = staticCompositionLocalOf<CardDesk?> { null }

private val Device.isOpeningBuild
    get() = opened?.state == BuildOpening.STARTING || opened?.state == BuildOpening.INSTALLING

/** What the card tells first: a build on its way, then the last one that was opened. */
private fun lastOpened(latest: String?) =
    compareByDescending<Device> { it.isOpeningBuild }
        .thenByDescending { it.opened?.seq ?: 0 }
        .thenByDescending { it.id == latest }
        .thenByDescending { it.opened?.state == BuildOpening.FAILED }

private fun Device.takesBuilds(emulators: Emulators?) =
    state == DeviceState.READY ||
        kind == DeviceKind.EMULATOR &&
            (state == DeviceState.OFF || state == DeviceState.STARTING) &&
            !isStopping &&
            emulators?.problem == null

private class CardLine(val text: String, val failed: Boolean = false, val told: Boolean = true)

private fun BuildStage.line(size: Long, computer: String) =
    when (this) {
        is BuildStage.Downloading ->
            if (!moving) CardLine("Goes on once $computer is connected")
            else if (size < MEBIBYTE) CardLine("Downloading")
            else
                CardLine(
                    "Downloading, ${received / MEBIBYTE} of ${fileSize(size)}",
                    told = received == 0L,
                )
        is BuildStage.Installing -> CardLine("Installing")
        is BuildStage.Confirming -> CardLine("Android asks you to confirm")
        is BuildStage.Failed -> CardLine(message, failed = true)
    }

private fun Device.line(devices: List<Device>): CardLine? {
    val opened = opened ?: return null
    return when (opened.state) {
        BuildOpening.FAILED -> opened.problem?.let { CardLine(it, failed = true) }
        BuildOpening.INSTALLING -> CardLine("Installing on $name")
        BuildOpening.OPEN -> CardLine("Open on $name")
        BuildOpening.STARTING ->
            CardLine(
                if (waitsFor != null)
                    "Waits until ${devices.find { it.id == waitsFor }?.name ?: "another device"} stops"
                else if (state == DeviceState.READY) "Opening on $name"
                else "Starting $name, up to a minute"
            )
    }
}

/** A build that the agent offers, with what it takes to try it. */
@Composable
internal fun BuildCard(build: ItemContent.Build, time: Long) {
    val desk = LocalCardDesk.current
    val label =
        Modifier.testTag("build-${build.build}").semantics {
            contentDescription = "Build of ${build.name.marked()}"
            isTraversalGroup = true
        }
    when (build.state) {
        BuildState.READY -> ReadyBuild(build, time, desk, label)
        BuildState.REPLACED -> EndedBuild(build, "There is a newer build.", label)
        BuildState.GONE -> EndedBuild(build, "Not kept any more. Ask for a new build.", label)
    }
}

@Composable
private fun EndedBuild(build: ItemContent.Build, ending: String, modifier: Modifier) =
    Text(
        remember(build.name, ending) { revealHidden("${build.name} · $ending") },
        modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        style = quietText,
    )

@Composable
private fun ReadyBuild(
    build: ItemContent.Build,
    time: Long,
    desk: CardDesk?,
    modifier: Modifier,
) {
    val connection = desk?.machine?.link?.state?.collectAsState()?.value as? Connected
    var features by remember(desk) { mutableStateOf(connection?.features.orEmpty()) }
    if (connection != null) features = connection.features
    val devices =
        if (desk?.openPage == null || BUILDS !in features) emptyList()
        else desk.machine.devices.list?.devices.orEmpty().filter { it.kind != DeviceKind.DESKTOP }
    val emulators = desk?.machine?.devices?.list?.emulators
    val takers = devices.filter { it.takesBuilds(emulators) }
    val live = desk?.machine?.devices?.isLive(connection) == true
    val latest = desk?.machine?.devices?.buildDevices?.get(build.build)
    val told =
        devices
            .filter { it.opened?.build == build.build }
            .filter {
                it.opened?.state != BuildOpening.OPEN || live && it.state == DeviceState.READY
            }
            .minWithOrNull(lastOpened(latest))
    var asking by remember(build.build) { mutableStateOf(false) }
    var refusal by remember(build.build) { mutableStateOf<String?>(null) }
    // An opening that began after it, also one from another app, says more than the refusal.
    LaunchedEffect(build.build, told?.opened?.seq, told?.isOpeningBuild) { refusal = null }
    val installs = desk?.machine?.installs?.takeIf { build.platform == DevicePlatform.ANDROID }
    val stage = installs?.stages?.get(build.build)
    val installed = if (stage == null) rememberInstalled(installs, build) else null
    val line =
        stage?.line(build.size, desk.machine.name.marked())
            ?: refusal?.let { CardLine(it, failed = true) }
            ?: told?.line(devices)
            ?: installed?.let { CardLine("Installed on this phone") }
            ?: CardLine(build.about, told = false)
    Surface(
        modifier.widthIn(max = widest).fillMaxWidth(),
        MaterialTheme.shapes.large,
        LocalLookColors.current.box,
    ) {
        OnBox {
            Column(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp)) {
                BuildFacts(build, time, line)
                Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
                    val opens = told != null || takers.isNotEmpty()
                    if (desk != null && opens)
                        OpenHere(
                            desk,
                            build.build,
                            connection,
                            takers,
                            told,
                            asking,
                            { asking = it },
                        ) {
                            refusal = it
                        }
                    if (installs != null && (BUILD_FILES in features || stage != null)) {
                        val replaces = installs.replacesThisApp(build) && installed == null
                        if (replaces && stage !is BuildStage.Failed) ClosesFirst()
                        InstallHere(
                            installs,
                            desk.machine,
                            build,
                            connection != null,
                            stage,
                            installed,
                            if (opens) Look.TONAL else Look.FILLED,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ClosesFirst() =
    Text(
        "Whaleshark closes for a moment when you install this. If it does not come back, open it again.",
        Modifier.testTag("build-closes").padding(vertical = 4.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )

@Composable
private fun BuildFacts(build: ItemContent.Build, time: Long, line: CardLine) {
    val colors = MaterialTheme.colorScheme
    Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Box(
            Modifier.size(44.dp).background(fillColor(), RoundedCornerShape(12.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                LineIcons.box,
                contentDescription = null,
                Modifier.size(22.dp),
                tint = colors.onSurfaceVariant,
            )
        }
        Column(Modifier.weight(1f)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    remember(build.name) { revealHidden(build.name) },
                    Modifier.weight(1f, fill = false),
                    inlineContent = marks,
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(
                    rememberTimeWords().clock(time),
                    color = colors.onSurfaceVariant,
                    softWrap = false,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Text(
                remember(line.text) { revealHidden(line.text) },
                Modifier.testTag("build-line").semantics {
                    if (line.told) liveRegion = LiveRegionMode.Polite
                },
                color = if (line.failed) colors.error else colors.onSurfaceVariant,
                inlineContent = marks,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun OpenHere(
    desk: CardDesk,
    build: String,
    connection: Connected?,
    places: List<Device>,
    told: Device?,
    asking: Boolean,
    ask: (Boolean) -> Unit,
    refuse: (String?) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val beside = LocalWindowInfo.current.containerDpSize.fitsDeviceBeside()
    val state = told?.opened?.state
    if (state == BuildOpening.OPEN) {
        Wide("Show", "show-build", Look.FILLED) { desk.show(told.id) }
        return
    }
    val going = asking || state == BuildOpening.STARTING || state == BuildOpening.INSTALLING
    Wide(
        if (!going) "Open here"
        else if (state == BuildOpening.INSTALLING) "Installing" else "Starting",
        "open-build",
        Look.FILLED,
        enabled = !going && connection != null,
        going = going,
    ) {
        if (connection == null) return@Wide
        // The server does not know that a real phone may be the one that shows this.
        val wanted =
            places.firstOrNull()?.id.takeIf { places.none { it.kind == DeviceKind.EMULATOR } }
        desk.machine.installs?.dismiss(build)
        refuse(null)
        ask(true)
        scope.launch {
            val reply = desk.machine.actions.builds.open(connection, build, wanted)
            ask(false)
            when (reply) {
                is Failure -> refuse(reply.message)
                is Success -> {
                    desk.machine.devices.buildDevices[build] = reply.value
                    if (beside) desk.show(reply.value)
                }
            }
        }
    }
}

@Composable
private fun InstallHere(
    installs: BuildInstalls,
    machine: MachineSessions,
    build: ItemContent.Build,
    connected: Boolean,
    stage: BuildStage?,
    installed: InstalledBuild?,
    look: Look,
) {
    val context = LocalContext.current
    when (stage) {
        is BuildStage.Downloading ->
            Wide("Cancel", "cancel-install", Look.TONAL) { installs.cancel(build.build) }
        is BuildStage.Installing ->
            Wide("Installing", "install-build", look, enabled = false, going = true) {}
        is BuildStage.Confirming ->
            Wide("Continue", "confirm-install", look) { context.startActivity(stage.request) }
        is BuildStage.Failed,
        null ->
            if (installed == null)
                Wide("Install on this phone", "install-build", look, enabled = connected) {
                    installs.start(machine, build)
                }
            else if (installed.open != null)
                Wide("Open app", "open-app", look) {
                    try {
                        context.startActivity(installed.open)
                    } catch (_: ActivityNotFoundException) {
                        installs.start(machine, build)
                    }
                }
    }
}

@Composable
private fun Wide(
    text: String,
    tag: String,
    look: Look,
    enabled: Boolean = true,
    going: Boolean = false,
    onClick: () -> Unit,
) =
    Action(tag, enabled, look, Modifier.fillMaxWidth(), onClick) {
        if (going) {
            CircularProgressIndicator(
                Modifier.size(16.dp),
                color = LocalContentColor.current,
                strokeWidth = 2.dp,
            )
            Spacer(Modifier.width(8.dp))
        }
        Text(text)
    }

/** Looks again each time that the person comes back to the app. */
@Composable
private fun rememberInstalled(installs: BuildInstalls?, build: ItemContent.Build): InstalledBuild? {
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val seen = lifecycle == Lifecycle.State.RESUMED
    var installed by remember(installs, build.build) { mutableStateOf<InstalledBuild?>(null) }
    LaunchedEffect(installs, build, seen) { if (seen) installed = installs?.installed(build) }
    return installed
}

/** Shows Android's question about a build once the app is open and unlocked. */
@Composable
internal fun BuildQuestion(builds: BuildInstalls, lock: AppLock) {
    val activity = LocalActivity.current ?: return
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val waiting = builds.stages.values.count { it is BuildStage.Confirming }
    val ready = lifecycle == Lifecycle.State.RESUMED && !lock.locked
    LaunchedEffect(ready, waiting) {
        if (ready && waiting > 0) builds.question()?.let(activity::startActivity)
    }
}
