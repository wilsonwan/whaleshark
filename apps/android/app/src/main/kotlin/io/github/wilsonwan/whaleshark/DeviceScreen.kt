package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DESKTOP_PASTE
import io.github.wilsonwan.whaleshark.protocol.DEVICE_INPUT
import io.github.wilsonwan.whaleshark.protocol.DEVICE_TEST_CONTROLS
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceConnection
import io.github.wilsonwan.whaleshark.protocol.DeviceKind
import io.github.wilsonwan.whaleshark.protocol.DevicePlatform
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.DeviceUse
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map

private val besideFrom = DpSize(600.dp, 480.dp)

/** Whether a window has room for a device beside the conversation. */
internal fun DpSize.fitsDeviceBeside() = width >= besideFrom.width && height >= besideFrom.height

private val DpSize.isPhone
    get() = minOf(width, height) < besideFrom.width

private val Device.system
    get() =
        listOfNotNull(
                when (platform) {
                    DevicePlatform.ANDROID -> "Android"
                    DevicePlatform.IOS -> "iOS"
                    DevicePlatform.LINUX -> "Linux"
                },
                version?.marked(),
            )
            .joinToString(" ")

/** The system with how a real phone is connected. */
internal val Device.place
    get() =
        when (connection) {
            null -> system
            DeviceConnection.CABLE -> "$system by cable"
            DeviceConnection.WIFI -> "$system over Wi-Fi"
        }

/** Keeps the list of devices up to date while a session is on the screen. */
@Composable
internal fun FollowDevices(sessions: MachineSessions) {
    val connection = sessions.link.state.collectAsState().value as? Connected ?: return
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(sessions, connection, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { sessions.devices.follow(connection) }
    }
}

/**
 * The device of session [id], or all devices of the computer. With [beside] it stands next to the
 * conversation. The screen is only asked for while the page is [active].
 */
@Composable
internal fun DeviceRoute(
    machine: Machine,
    sessions: MachineSessions,
    id: String,
    active: Boolean,
    beside: Boolean,
    back: () -> Unit,
) {
    val book = sessions.devices
    val left = rememberLeftOff { book.shown[id] } as String?
    var returning by remember(book, id) { mutableStateOf(left) }
    LaunchedEffect(book, id) {
        returning?.let { book.shown.putIfAbsent(id, it) }
        returning = null
    }
    var fromList by rememberSaveable(id) { mutableStateOf(false) }
    val device = book.shown[id] ?: returning
    val toList = {
        fromList = false
        book.shown.remove(id)
        Unit
    }
    val leave = if (fromList && device != null) toList else back
    BackHandler(active && (beside || fromList), leave)
    if (device == null) {
        val session = machine.directory().session(id)?.data as? EntityData.Session
        DeviceListPage(
            book,
            id,
            sessions.name,
            sessions.link.state.collectAsState().value as? Connected,
            session != null && session.archivedAt == null,
            beside,
            { machine.userOf(it, id) },
            back,
        ) {
            fromList = true
            book.show(id, it)
        }
    } else
        key(sessions, device) {
            @Composable
            fun Screen() {
                val current = sessions.link.state.collectAsState().value as? Connected
                val row = machine.directory().session(id)?.data as? EntityData.Session
                DevicePage(
                    sessions,
                    device,
                    row,
                    { machine.userOf(it, id) },
                    id,
                    current,
                    active,
                    beside,
                    toList.takeIf {
                        book.desktops(current) && row != null && row.archivedAt == null ||
                            book.list?.emulators != null ||
                            book.takesPhones(current) ||
                            book.list?.devices.orEmpty().any { it.id != device }
                    },
                    leave,
                )
            }
            if (!book.isDesktop(device)) Screen()
            else if (active) OverWindow(alone = true) { Screen() }
        }
}

@Composable
internal fun closing(beside: Boolean, back: () -> Unit): (@Composable () -> Unit)? =
    if (!beside) null else ({ RoundAction(LineIcons.x, "Close", "close-device", onClick = back) })

@Composable
internal fun Detail(text: String) =
    Text(
        text,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodySmall,
    )

@Composable
private fun DevicePage(
    sessions: MachineSessions,
    id: String,
    session: EntityData.Session?,
    userOf: @Composable (DeviceUse) -> DeviceUser,
    sessionId: String,
    connection: Connected?,
    active: Boolean,
    beside: Boolean,
    toList: (() -> Unit)?,
    back: () -> Unit,
) {
    val shown = remember { sessions.devices.screen(id) }
    val device = sessions.devices.find(id)
    val name = sessions.devices.name(id).marked()
    val computer = sessions.name.marked()
    val desktop = sessions.devices.isDesktop(id)
    val ended = session == null || session.archivedAt != null
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val resumed = lifecycle.currentStateAsState().value == Lifecycle.State.RESUMED
    val ready =
        sessions.devices.ready(connection).any { it.id == id } &&
            (!desktop || !ended && resumed && device?.session == sessionId)
    if (active && ready && connection != null)
        LaunchedEffect(shown, connection, lifecycle, shown.attempt) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { shown.follow(connection) }
        }
    val works = connection != null && session?.state == SessionState.WORKING
    val canControl =
        ready &&
            connection != null &&
            DEVICE_INPUT in connection.features &&
            shown.failure == null &&
            (if (desktop) active && shown.showing else shown.still == null) &&
            shown.size != null
    val takes = canControl && !shown.paused
    LaunchedEffect(canControl) {
        if (!canControl && sessions.devices.taken == id) {
            if (desktop) sessions.devices.giveBack(id, connection) else sessions.devices.letGo(id)
        }
    }
    val use = device?.use
    val ownsControl = canControl && sessions.devices.taken == id
    val held = ownsControl && !shown.paused
    val newest by rememberUpdatedState(connection)
    val canPaste = connection != null && DESKTOP_PASTE in connection.features
    val giveBack = { sessions.devices.giveBack(id, newest) }
    val typing =
        remember(shown, desktop, held, canPaste) {
            DeviceTyping(
                if (desktop) HeldKeys() else null,
                paste = if (canPaste) shown::paste else null,
                transmit = shown::act,
            )
        }
    val conditions =
        shown.conditionTransfer?.takeIf {
            active &&
                held &&
                connection === it.first &&
                DEVICE_TEST_CONTROLS in it.first.features &&
                device?.platform == DevicePlatform.ANDROID
        }
    val hold =
        if (!takes) null
        else
            remember(typing, desktop || use != null, conditions, name) {
                DeviceHold(
                    held,
                    hasAgent = desktop || use != null,
                    take = { sessions.devices.take(shown) },
                    giveBack = giveBack,
                    typing,
                    conditions =
                        conditions?.let { (source, transfer) ->
                            ConditionTarget(name, device?.kind == DeviceKind.EMULATOR) { change ->
                                sessions.actions.devices.conditions(source, transfer, change)
                            }
                        },
                )
            }
    BackHandler(active && ownsControl, giveBack)
    if (desktop) {
        DesktopScreen(
            shown,
            name,
            hold,
            when {
                connection == null -> "Lost connection to $computer. Reconnecting…"
                ended -> "This session has ended."
                !sessions.devices.isLive(connection) -> "Connecting…"
                else -> null
            },
            device == null || shown.gone,
            isEmpty = device?.isEmpty == true,
            toList,
            back,
        )
        return
    }
    val awake = if (active && ready && (works || held)) Modifier.keepScreenOn() else Modifier
    val size = shown.size
    val sideways = size != null && size.width > size.height
    val window = LocalWindowInfo.current.containerDpSize
    val phoneSideways = window.isPhone && window.width > window.height
    val isAsleep = device?.isAsleep == true
    val fills = sideways && window.isPhone || size != null && phoneSideways
    if (active && ready && fills && shown.failure == null) {
        OverWindow(alone = true) {
            DeviceOverWindow(
                shown,
                name,
                turned = !phoneSideways,
                isAsleep,
                hold,
                { WordsInControl(use, use?.let { userOf(it) }, Color.White, lines = 3) },
                awake,
                if (ownsControl) giveBack else back,
            )
        }
        return
    }
    val obstacle =
        when {
            connection == null -> if (shown.showing) null else "Not connected to $computer."
            sessions.devices.list == null -> null
            device == null -> "$name does not run any more."
            device.state == DeviceState.OFF -> device.away(name, sessions.devices, userOf)
            device.state == DeviceState.STARTING -> "$name is starting."
            device.state == DeviceState.UNAUTHORIZED ->
                "Say yes on $name to “Allow USB debugging?”."
            device.state == DeviceState.OFFLINE -> "$name does not answer."
            else -> null
        }
    val doing = if (works && !beside) doingNow(sessions, sessionId) ?: "Working" else null
    val note: (@Composable RowScope.() -> Unit)? =
        when {
            obstacle != null -> null
            connection == null -> ({ Text("Not connected to $computer.") })
            shown.failure != null -> ({ Failed(shown.failure.orEmpty().marked(), shown::retry) })
            use != null -> ({ UseOfDevice(use, userOf(use)) })
            doing != null -> ({ Doing(doing) })
            else -> null
        }
    val look = LocalLookColors.current
    CompositionLocalProvider(LocalLookColors provides look.copy(sheet = look.stage)) {
        Page(
            name,
            (if (ownsControl && shown.paused) giveBack else back).takeIf { !beside },
            awake.testTag("device"),
            menu =
                listOfNotNull(
                    toList?.let {
                        MenuEntry(
                            "All devices",
                            LineIcons.smartphone,
                            tag = "all-devices",
                            act = it,
                        )
                    }
                ),
            leading = closing(beside, back),
            detail = {
                if (held) WordsInControl(use, use?.let { userOf(it) })
                else Detail(device?.let { "${it.system} on $computer" } ?: computer)
            },
            bottom =
                if (obstacle != null || note == null && hold == null) null
                else
                    ({
                        CompositionLocalProvider(LocalLookColors provides look) {
                            DeviceBar(note, hold, beside)
                        }
                    }),
        ) {
            if (obstacle != null)
                Quiet(device.icon, obstacle, Modifier.weight(1f).testTag("device-away")) {
                    if (device != null)
                        StartOrCancel(sessions.devices, device, sessionId, connection)
                }
            else
                DeviceInFrame(
                    shown,
                    name,
                    isAsleep,
                    typing::act.takeIf { held },
                    Modifier.weight(1f)
                        .fillMaxWidth()
                        .padding(
                            start = 14.dp,
                            top = 12.dp,
                            end = 14.dp,
                            bottom = if (note == null && hold == null) 14.dp else 4.dp,
                        ),
                )
        }
    }
}

@Composable
private fun RowScope.Failed(text: String, retry: () -> Unit) {
    Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    Chip("Try again", "retry-device", onClick = retry)
}

@Composable
internal fun WorkingDot() =
    Box(
        Modifier.size(9.dp)
            .background(LocalWhalesharkColors.current[ColorTokens.statusWorking], CircleShape)
    )

@Composable
private fun Doing(words: String) {
    WorkingDot()
    Text(
        remember(words) { revealHidden(words) },
        inlineContent = marks,
        maxLines = lineLimit,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/** What the agent of the session does at the moment, or null while that is not known. */
@Composable
private fun doingNow(sessions: MachineSessions, id: String): String? {
    val store = sessions.timeline.collectAsState().value?.takeIf { it.session == id }
    val words =
        remember(store) {
            store
                ?.snapshot
                ?.map { working(it.items)?.words }
                ?.distinctUntilChanged()
                ?.flowOn(sessions.worker) ?: emptyFlow()
        }
    return words.collectAsState(null).value
}
