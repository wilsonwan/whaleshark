package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DEVICE_PAIR
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceKind
import io.github.wilsonwan.whaleshark.protocol.DeviceList
import io.github.wilsonwan.whaleshark.protocol.DeviceSetup
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.DeviceTools
import io.github.wilsonwan.whaleshark.protocol.DeviceUse
import io.github.wilsonwan.whaleshark.protocol.EmulatorFailure
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal val Device?.icon
    get() = if (this?.isTablet == true) LineIcons.tablet else LineIcons.smartphone

/** What an emulator waits for, as the rest of a sentence. [user] is whose agent uses [blocker]. */
internal fun waitsWords(blocker: Device?, user: DeviceUser?): String {
    val name = blocker?.name?.marked() ?: return "until another one stops"
    val title = user?.title?.marked() ?: return "until $name stops"
    return "until “$title” is done with $name"
}

/** What an emulator that is off waits for, as [waitsWords] says it. */
@Composable
internal fun Device.waiting(book: DeviceBook, userOf: @Composable (DeviceUse) -> DeviceUser) =
    waitsFor?.let { id ->
        val blocker = book.find(id)
        waitsWords(blocker, blocker?.use?.let { userOf(it) })
    }

@Composable
internal fun DeviceListPage(
    book: DeviceBook,
    session: String,
    computer: String,
    connection: Connected?,
    openSession: Boolean,
    beside: Boolean,
    userOf: @Composable (DeviceUse) -> DeviceUser,
    back: () -> Unit,
    choose: (String) -> Unit,
) {
    val ready = book.ready(connection)
    val desk = book.emulators
    val live = book.isLive(connection)
    val list = book.list
    val name = computer.marked()
    val takesPhones = book.takesPhones(connection)
    val connectPhone = { book.phones.open(session) }
    val awaited =
        book.awaited[session]?.let { id -> ready.find { it.id == id || it.offId == id }?.id }
    var isInstalling by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(awaited) { awaited?.let(choose) }
    DisposableEffect(desk) { onDispose { desk.problems.clear() } }
    Page(
        "Devices",
        back.takeIf { !beside },
        Modifier.testTag("devices"),
        leading = closing(beside, back),
        detail = { Detail(name) },
    ) {
        val nothing = list.nothing(name)
        val setup = list?.setup
        val desktops = openSession && book.desktops(connection)
        if (!desktops && setup != null && list.tools == DeviceTools.MISSING)
            NoTools(book.machine, setup, name, connection)
        else if (!desktops && nothing != null)
            Quiet(LineIcons.smartphone, nothing, Modifier.weight(1f)) {
                if (takesPhones) Action(CONNECT_PHONE, "connect-phone", onClick = connectPhone)
            }
        else if (list != null)
            Column(
                Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 12.dp)
            ) {
                if (desktops && connection != null)
                    DesktopChoice(book, connection, session, list, choose)
                if (list.androidOff)
                    Text(
                        "Android support is off on $name. Turn it on in Devices on that computer.",
                        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    )
                val emulators = list.emulators
                emulators?.problem?.let { EmulatorsProblem(it, name) }
                for (device in list.devices.filter { it.kind != DeviceKind.DESKTOP }) key(
                    device.id
                ) {
                    val open = { choose(device.id) }.takeIf { device in ready }
                    DeviceRow(book, device, live, session, userOf, open)
                }
                val runs = emulators?.takeIf { it.problem == null }
                val canMake = runs?.versions?.isNotEmpty() == true
                if (setup?.progress != null)
                    ToolsProgress(
                        book.machine,
                        setup,
                        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    )
                if (!list.androidOff && (canMake || setup != null && setup.progress == null))
                    NewEmulator(setup, enabled = live) {
                        if (canMake) desk.edit(session, null) else isInstalling = true
                    }
                if (canMake) Problem(desk, EmulatorDesk.NEW)
                if (takesPhones)
                    NavRow(CONNECT_PHONE, "connect-phone", LineIcons.cable, onClick = connectPhone)
                if (runs != null) {
                    EmulatorLimit(runs, name, live, desk::setAtOnce)
                    Problem(desk, EmulatorDesk.AT_ONCE)
                }
            }
    }
    desk.form
        ?.takeIf { it.session == session }
        ?.let { form ->
            val tester = form.device?.use?.let { userOf(it) }?.tester
            EmulatorSheet(desk, form, connection.takeIf { live }, name, tester)
        }
    book.phones.form
        ?.takeIf { it.session == session }
        ?.let { form ->
            val pairs = DEVICE_PAIR in connection?.features.orEmpty()
            ConnectPhoneSheet(book.phones, form, name, live, pairs)
        }
    val lacking = list?.setup?.takeIf { it.version == null && it.progress == null }
    if (isInstalling && lacking != null)
        Sheet("Install the Android tools", { isInstalling = false }) {
            Column(
                Modifier.weight(1f, fill = false)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 16.dp, top = 12.dp, end = 16.dp, bottom = 16.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterHorizontally,
            ) {
                MissingTools(book.machine, lacking, name, connection)
            }
        }
}

/** Fills the page of a computer that has no tools for devices. */
@Composable
private fun ColumnScope.NoTools(
    machine: MachineSessions,
    setup: DeviceSetup,
    computer: String,
    connection: Connected?,
) {
    if (setup.progress != null) {
        ToolsProgress(machine, setup, Modifier.padding(horizontal = 20.dp, vertical = 16.dp))
        return
    }
    Column(
        Modifier.weight(1f)
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 32.dp, vertical = 24.dp),
        Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Icon(
            LineIcons.smartphone,
            contentDescription = null,
            Modifier.size(32.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            "There are no Android tools on $computer yet",
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.titleMedium,
        )
        MissingTools(machine, setup, computer, connection)
    }
}

/** The way to a new emulator, or to the tools that the first one needs. */
@Composable
private fun NewEmulator(setup: DeviceSetup?, enabled: Boolean, open: () -> Unit) {
    val problem = setup?.problem?.marked()
    val version = setup?.version?.marked()
    NavRow(
        "New emulator",
        "new-emulator",
        detail =
            when {
                problem != null -> if (version == null) problem else "Android $version: $problem"
                setup != null && version == null -> "Needs Google’s tools first"
                else -> null
            },
        enabled = enabled,
        leading = {
            Icon(
                LineIcons.plus,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        detailLines = 4,
        detailColor =
            if (problem != null) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurfaceVariant,
        onClick = open,
    )
}

/** What stands in place of an empty list, or null when there is something to show. */
private fun DeviceList?.nothing(computer: String): String? =
    when {
        this == null -> "No device runs on $computer."
        androidOff || devices.isNotEmpty() || emulators?.problem != null || setup != null -> null
        tools == DeviceTools.MISSING -> "There are no Android tools on $computer yet."
        tools == DeviceTools.FAILED -> "The Android tools on $computer do not answer."
        emulators == null -> "No device runs on $computer."
        emulators?.versions?.isEmpty() == true ->
            "There is no emulator on $computer yet. Make one in Android Studio, and it appears here."
        else -> null
    }

@Composable
private fun DeviceIcon(device: Device) =
    Box(Modifier.width(24.dp), Alignment.Center) {
        Icon(
            device.icon,
            contentDescription = null,
            Modifier.size(iconSize),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (device.state == DeviceState.READY)
            Box(
                Modifier.align(Alignment.BottomEnd)
                    .offset(x = 4.dp, y = 2.dp)
                    .background(LocalLookColors.current.sheet, CircleShape)
                    .padding(2.dp)
                    .size(8.dp)
                    .background(
                        LocalWhalesharkColors.current[ColorTokens.statusWorking],
                        CircleShape,
                    )
            )
    }

private val Device.stateWord
    get() =
        when {
            isStopping -> "Stopping"
            state == DeviceState.STARTING -> "Starting"
            state == DeviceState.OFFLINE -> "Not reachable"
            state == DeviceState.OFF && failure == null -> "Off"
            else -> null
        }

@Composable
private fun Device.details(user: DeviceUser?): AnnotatedString {
    val failed = MaterialTheme.colorScheme.error
    val parts =
        listOfNotNull(
            place to Color.Unspecified,
            stateWord?.let { it to Color.Unspecified },
            when (failure) {
                EmulatorFailure.START -> "Did not start" to failed
                EmulatorFailure.RUN -> "Stopped by itself" to failed
                null -> null
            },
            user?.let { it.inList to Color.Unspecified },
        )
    return buildAnnotatedString {
        parts.forEachIndexed { index, (words, color) ->
            if (index > 0) append(" · ")
            withStyle(SpanStyle(color)) { append(words) }
        }
    }
}

@Composable
private fun DeviceRow(
    book: DeviceBook,
    device: Device,
    live: Boolean,
    session: String,
    userOf: @Composable (DeviceUse) -> DeviceUser,
    open: (() -> Unit)?,
) {
    val desk = book.emulators
    val user = device.use?.let { userOf(it) }
    var asked by rememberSaveable { mutableStateOf(false) }
    val asking = asked && user != null
    val waiting = device.waiting(book, userOf)
    val obstacle =
        when {
            device.state == DeviceState.UNAUTHORIZED ->
                "Say yes on the phone to “Allow USB debugging?”"
            device.needsUsbRules -> "Linux needs the USB rules for Android"
            else -> null
        }
    val details =
        when {
            asking -> AnnotatedString("${user.tester} is testing on it. Stop it?")
            waiting != null -> AnnotatedString("Waits $waiting")
            obstacle != null -> AnnotatedString(obstacle)
            else -> device.details(user)
        }
    val emulators = book.list?.emulators
    val under = asking || LocalDensity.current.fontScale > LARGE_TEXT
    val buttons: (@Composable RowScope.() -> Unit)? =
        if (emulators == null || device.kind != DeviceKind.EMULATOR || device.isStopping) null
        else
            ({
                EmulatorButtons(
                    device,
                    canStart = emulators.problem == null,
                    enabled = live && !desk.isBusy(device.id),
                    asking,
                    edit = { desk.edit(session, device) },
                    start = { desk.start(session, device.id) },
                    keep = { asked = false },
                ) {
                    if (user != null && !asking) asked = true
                    else {
                        asked = false
                        desk.stop(device.id)
                    }
                }
            })
    Column(Modifier.padding(horizontal = 8.dp)) {
        Row(
            Modifier.fillMaxWidth()
                .clip(RoundedCornerShape(rowCorner))
                .then(
                    if (open != null) Modifier.clickable(role = Role.Button, onClick = open)
                    else Modifier.semantics(mergeDescendants = true) {}
                )
                .testTag("device-${device.id}")
                .heightIn(min = 60.dp)
                .padding(horizontal = 12.dp, vertical = 6.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            DeviceIcon(device)
            Column(Modifier.weight(1f)) {
                Text(
                    device.name.marked(),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyLarge,
                )
                Text(
                    details,
                    if (asking) Modifier.semantics { liveRegion = LiveRegionMode.Polite }
                    else Modifier,
                    color =
                        if (asking || obstacle != null)
                            LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 5,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            if (!under && buttons != null)
                Row(verticalAlignment = Alignment.CenterVertically, content = buttons)
        }
        if (under && buttons != null)
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                Arrangement.spacedBy(8.dp, Alignment.End),
                Alignment.CenterVertically,
                buttons,
            )
        Problem(desk, device.id)
    }
}

@Composable
private fun RowScope.EmulatorButtons(
    device: Device,
    canStart: Boolean,
    enabled: Boolean,
    asking: Boolean,
    edit: () -> Unit,
    start: () -> Unit,
    keep: () -> Unit,
    stop: () -> Unit,
) {
    val name = device.name.marked()
    if (asking) {
        Action("Keep", "keep-${device.id}", Modifier.named("Keep $name"), onClick = keep)
        Action(
            "Stop",
            "stop-${device.id}",
            Modifier.named("Stop $name"),
            enabled,
            Look.DANGER,
            onClick = stop,
        )
        return
    }
    if (device.settings != null)
        IconAction(
            LineIcons.slidersHorizontal,
            "Settings of $name",
            "edit-${device.id}",
            enabled = enabled,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            onClick = edit,
        )
    val tag = "stop-${device.id}"
    when {
        device.waitsFor != null ->
            Chip(
                "Cancel",
                tag,
                label = "Cancel $name",
                enabled = enabled,
                filled = true,
                onClick = stop,
            )
        device.state != DeviceState.OFF ->
            Chip(
                "Stop",
                tag,
                label = "Stop $name",
                enabled = enabled,
                filled = true,
                onClick = stop,
            )
        canStart ->
            Chip(
                "Start",
                "start-${device.id}",
                label = "Start $name",
                enabled = enabled,
                filled = true,
                onClick = start,
            )
    }
}

private fun Modifier.named(text: String) = semantics { contentDescription = text }

/** Why the last thing that the person did with the emulator [id] did not work. */
@Composable
internal fun Problem(desk: EmulatorDesk, id: String) {
    val text = desk.problems[id] ?: return
    Text(
        text.marked(),
        Modifier.padding(horizontal = 20.dp)
            .padding(bottom = 8.dp)
            .testTag("device-problem")
            .semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
private fun DesktopChoice(
    book: DeviceBook,
    connection: Connected,
    session: String,
    list: DeviceList,
    choose: (String) -> Unit,
) {
    val desktop = list.devices.find { it.kind == DeviceKind.DESKTOP && it.session == session }
    var starting by remember(session, connection) { mutableStateOf(false) }
    var problem by remember(session, connection) { mutableStateOf<String?>(null) }
    LaunchedEffect(starting, session, connection) {
        if (!starting) return@LaunchedEffect
        when (val result = book.machine.actions.devices.desktop(connection, session)) {
            is SessionResult.Success -> book.awaited[session] = result.value
            is SessionResult.Failure -> problem = result.message
        }
        starting = false
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        val setup = list.desktopSetup
        if (desktop == null && setup != null) {
            val missing = setup.missing.joinToString(", ")
            Text(
                if (setup.forVideo) "Install $missing for a smoother picture."
                else "The desktop needs $missing."
            )
            setup.command?.let { command ->
                androidx.compose.foundation.text.selection.SelectionContainer { Text(command) }
            }
        }
        problem?.let {
            Text(it.marked(), Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
        Action(
            when {
                starting -> "Starting desktop…"
                desktop != null -> "Watch desktop"
                else -> "Start desktop"
            },
            if (desktop == null) "start-desktop" else "device-${desktop.id}",
            Modifier.fillMaxWidth(),
            enabled = !starting,
            icon = LineIcons.monitor,
        ) {
            if (desktop != null) choose(desktop.id)
            else {
                problem = null
                starting = true
            }
        }
    }
}
