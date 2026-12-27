package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceKey
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val keyShape = RoundedCornerShape(10.dp)
private const val SIGNS = "/-|~"
private const val DISABLED_ALPHA = 0.38f

private class NamedKey(
    val key: TerminalKey,
    val name: String,
    val text: String,
    val icon: ImageVector? = null,
)

/** A letter that programs take as a command while Ctrl is held. */
private class CommandKey(val sign: Char, val name: String)

private val leading =
    listOf(
        NamedKey(TerminalKey.ESCAPE, "Escape", "esc"),
        NamedKey(TerminalKey.TAB, "Tab", "tab"),
    )

private val upAndDown =
    listOf(
        NamedKey(TerminalKey.UP, "Up", "", LineIcons.arrowUp),
        NamedKey(TerminalKey.DOWN, "Down", "", LineIcons.arrowDown),
    )

private val horizontal =
    listOf(
        NamedKey(TerminalKey.LEFT, "Left", "", LineIcons.arrowLeft),
        NamedKey(TerminalKey.RIGHT, "Right", "", LineIcons.arrowRight),
    )
private val others =
    horizontal +
        listOf(
            NamedKey(TerminalKey.HOME, "Line start", "Line start"),
            NamedKey(TerminalKey.END, "Line end", "Line end"),
            NamedKey(TerminalKey.PAGE_UP, "Page up", "Page up"),
            NamedKey(TerminalKey.PAGE_DOWN, "Page down", "Page down"),
        )

private val stop = CommandKey('c', "Stop")
private val commands =
    listOf(
        CommandKey('d', "End input"),
        CommandKey('z', "Pause"),
        CommandKey('l', "Clear screen"),
        CommandKey('r', "Search history"),
        CommandKey('u', "Clear line"),
    )

private fun signName(sign: Char) =
    when (sign) {
        '/' -> "Slash"
        '-' -> "Minus"
        '|' -> "Pipe"
        else -> "Tilde"
    }

/** The keys that a phone lacks. The most used ones stay, and one button opens the others. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TerminalKeyRow(terminal: ShownTerminal, room: Dp) {
    val held = terminal.held
    val drawing = terminal.drawing
    val enabled = terminal.ready
    var all by rememberSaveable { mutableStateOf(false) }
    @Composable
    fun Keys(keys: List<NamedKey>) {
        for (key in keys) PressKey(key.text, key.name, key.icon, enabled) {
            terminal.take()
            drawing.press(key.key)
        }
    }
    @Composable
    fun Command(key: CommandKey, color: Color = MaterialTheme.colorScheme.onSurface) =
        PressKey(key.name, key.name, null, enabled, color) { terminal.command(key.sign) }
    @Composable
    fun ExtraKeys() {
        HoldKey("alt", "Alt", held.alt, enabled) { held.alt = it }
        Keys(others)
        for (sign in SIGNS) PressKey(sign.toString(), signName(sign), null, enabled) {
            terminal.take()
            drawing.press(sign)
        }
        for (key in commands) Command(key)
    }

    val inline = room < touchTarget * 2 + 12.dp
    Column(
        Modifier.heightIn(max = room.coerceAtLeast(touchTarget + 8.dp))
            .padding(horizontal = 8.dp, vertical = 4.dp)
            .testTag("terminal-keys"),
        Arrangement.spacedBy(4.dp),
    ) {
        if (all && !inline)
            FlowRow(
                Modifier.weight(1f, fill = false)
                    .fillMaxWidth()
                    .heightIn(max = 240.dp)
                    .verticalScroll(rememberScrollState())
                    .testTag("terminal-all-keys"),
                Arrangement.spacedBy(4.dp),
                Arrangement.spacedBy(4.dp),
            ) {
                ExtraKeys()
            }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                Arrangement.spacedBy(4.dp),
            ) {
                if (all && inline) ExtraKeys()
                Keys(leading)
                HoldKey("ctrl", "Control", held.ctrl, enabled) { held.ctrl = it }
                Keys(upAndDown)
            }
            KeyFace(
                if (all) "Fewer keys" else "All keys",
                null,
                enabled = true,
                MaterialTheme.colorScheme.onSurface,
                fillColor(),
                Modifier.clickable(role = Role.Button) { all = !all }.testTag("key-All"),
            )
            Command(stop, MaterialTheme.colorScheme.error)
        }
    }
}

@Composable
private fun PressKey(
    text: String,
    name: String,
    icon: ImageVector?,
    enabled: Boolean,
    color: Color = MaterialTheme.colorScheme.onSurface,
    press: () -> Unit,
) =
    KeyFace(
        text,
        icon,
        enabled,
        color,
        fillColor(),
        Modifier.clickable(enabled, role = Role.Button, onClick = press)
            .testTag("key-$name")
            .semantics { contentDescription = name },
    )

@Composable
private fun HoldKey(
    text: String,
    name: String,
    on: Boolean,
    enabled: Boolean,
    hold: (Boolean) -> Unit,
) =
    KeyFace(
        text,
        null,
        enabled,
        if (on) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
        if (on) MaterialTheme.colorScheme.primary else fillColor(),
        Modifier.toggleable(on, enabled, Role.Switch, onValueChange = hold)
            .testTag("key-$name")
            .semantics {
                contentDescription = name
            },
    )

@Composable
private fun KeyFace(
    text: String,
    icon: ImageVector?,
    enabled: Boolean,
    color: Color,
    ground: Color,
    modifier: Modifier,
) {
    val shown = if (enabled) color else color.copy(alpha = DISABLED_ALPHA)
    Box(
        Modifier.sizeIn(touchTarget, touchTarget)
            .clip(keyShape)
            .background(ground)
            .then(modifier)
            .padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        if (icon != null) Icon(icon, contentDescription = null, Modifier.size(20.dp), tint = shown)
        else Text(text, color = shown, maxLines = 1, style = MaterialTheme.typography.labelLarge)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DesktopKeyRow(typing: DeviceTyping) {
    val held = checkNotNull(typing.modifiers)
    @Composable
    fun Keys(keys: List<NamedKey>) {
        for (key in keys) PressKey(key.text, key.name, key.icon, true) {
            typing.act(DeviceInputs.key(DeviceKey.valueOf(key.key.name)))
        }
    }
    FlowRow(
        Modifier.padding(4.dp).testTag("desktop-keys"),
        Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally),
        Arrangement.spacedBy(4.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Keys(leading)
            HoldKey("ctrl", "Control", held.ctrl, true) { held.ctrl = it }
            HoldKey("alt", "Alt", held.alt, true) { held.alt = it }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Keys(horizontal.take(1))
            Keys(upAndDown)
            Keys(horizontal.takeLast(1))
        }
    }
}
