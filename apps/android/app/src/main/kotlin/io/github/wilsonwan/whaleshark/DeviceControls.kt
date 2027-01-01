package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceKey
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

private val gap = 8.dp
private val buttonsWide = 328.dp
private val giveBackWide = 120.dp
private val rounded = RoundedCornerShape(30.dp)

/** What the person can do with a device from its page. */
internal class DeviceHold(
    /** Whether the person controls the device now. */
    val isHeld: Boolean,
    /** Whether an agent waits for the person, or would. */
    val hasAgent: Boolean,
    val take: () -> Unit,
    val giveBack: () -> Unit,
    val typing: DeviceTyping,
    val conditions: ConditionTarget? = null,
)

@Composable
internal fun TakeControl(hold: DeviceHold, modifier: Modifier = Modifier) =
    Action("Take control", "take-control", modifier, look = Look.FILLED, onClick = hold.take)

@Composable
private fun GiveBack(hold: DeviceHold, modifier: Modifier = Modifier) =
    Action(
        if (hold.hasAgent) "Give back" else "Done",
        "give-back",
        modifier,
        look = Look.FILLED,
        onClick = hold.giveBack,
    )

@Composable
internal fun KeyboardButton(typing: DeviceTyping, show: (Boolean) -> Unit = {}) {
    val field = remember { FocusRequester() }
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val open = typing()
    DisposableEffect(focus) { onDispose { focus.clearFocus() } }
    Box {
        Spacer(Modifier.size(1.dp).focusRequester(field).typesOnDevice(typing))
        RoundAction(
            LineIcons.keyboard,
            if (open) "Hide keyboard" else "Show keyboard",
            "device-keyboard",
            active = open,
        ) {
            show(!open)
            if (open) focus.clearFocus()
            else {
                field.requestFocus()
                keyboard?.show()
            }
        }
    }
}

@Composable
private fun DeviceButtons(hold: DeviceHold, hasKeyboard: Boolean) {
    val act = hold.typing::act
    RoundAction(LineIcons.arrowLeft, "Back on the device", "device-back") {
        act(DeviceInputs.key(DeviceKey.BACK))
    }
    RoundAction(LineIcons.circle, "Home on the device", "device-home") {
        act(DeviceInputs.key(DeviceKey.HOME))
    }
    RoundAction(LineIcons.square, "Recents on the device", "device-recents") {
        act(DeviceInputs.key(DeviceKey.RECENTS))
    }
    RoundAction(LineIcons.rotateCwSquare, "Turn the device", "device-turn") {
        act(DeviceInputs.rotate())
    }
    if (hasKeyboard) KeyboardButton(hold.typing)
    hold.conditions?.let { ConditionButton(it) }
}

/**
 * Under a device: what goes on there in [note], and how the person takes control or gives it back.
 */
@Composable
internal fun DeviceBar(
    note: (@Composable RowScope.() -> Unit)?,
    hold: DeviceHold?,
    beside: Boolean,
) {
    BoxWithConstraints(Modifier.padding(horizontal = 14.dp, vertical = 10.dp).fillMaxWidth()) {
        val large = LocalDensity.current.fontScale
        val oneRow = maxWidth - 16.dp >= buttonsWide + gap + giveBackWide * large
        when {
            hold == null -> if (note != null) Pill { Note(note) }
            hold.isHeld ->
                if (oneRow)
                    Pill(tight = true) {
                        Row(Modifier.weight(1f), Arrangement.spacedBy(gap)) {
                            DeviceButtons(hold, hasKeyboard = true)
                        }
                        GiveBack(hold)
                    }
                else
                    Column(verticalArrangement = Arrangement.spacedBy(gap)) {
                        Pill(tight = true) {
                            FlowRow(
                                Modifier.weight(1f),
                                horizontalArrangement =
                                    Arrangement.spacedBy(gap, Alignment.CenterHorizontally),
                            ) {
                                DeviceButtons(hold, hasKeyboard = true)
                            }
                        }
                        GiveBack(hold, Modifier.fillMaxWidth())
                    }
            note == null -> TakeControl(hold, Modifier.fillMaxWidth())
            oneRow && !beside ->
                Pill {
                    Note(note, Modifier.weight(1f))
                    TakeControl(hold)
                }
            else ->
                Column(verticalArrangement = Arrangement.spacedBy(gap)) {
                    Pill { Note(note) }
                    TakeControl(hold, Modifier.fillMaxWidth())
                }
        }
    }
}

@Composable
private fun Note(note: @Composable RowScope.() -> Unit, modifier: Modifier = Modifier) =
    Row(
        modifier.testTag("device-note").semantics { liveRegion = LiveRegionMode.Polite },
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
        note,
    )

@Composable
private fun Pill(tight: Boolean = false, content: @Composable RowScope.() -> Unit) {
    val look = LocalLookColors.current
    val end = if (tight) 8.dp else 10.dp
    Row(
        Modifier.fillMaxWidth()
            .background(look.sheet, rounded)
            .border(1.dp, look.boxLine, rounded)
            .heightIn(min = 52.dp)
            .padding(start = if (tight) 8.dp else 18.dp, end = end, top = 6.dp, bottom = 6.dp),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
        content,
    )
}

/** Beside a device that fills the window, on the right of the person who looks at it. */
@Composable
internal fun DeviceStrip(
    hold: DeviceHold,
    status: @Composable () -> Unit,
    hasKeyboard: Boolean,
    modifier: Modifier,
) =
    Column(
        modifier
            .width(stripWidth())
            .fillMaxHeight()
            .verticalScroll(rememberScrollState())
            .padding(8.dp),
        Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        status()
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(gap, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(gap),
        ) {
            DeviceButtons(hold, hasKeyboard)
        }
        GiveBack(hold)
    }

@Composable
internal fun stripWidth() = 16.dp + giveBackWide * LocalDensity.current.fontScale.coerceAtMost(1.3f)
