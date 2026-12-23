package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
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

private val leading =
    listOf(
        NamedKey(TerminalKey.ESCAPE, "Escape", "Esc"),
        NamedKey(TerminalKey.TAB, "Tab", "Tab"),
    )

private val arrows =
    listOf(
        NamedKey(TerminalKey.LEFT, "Left", "", LineIcons.arrowLeft),
        NamedKey(TerminalKey.UP, "Up", "", LineIcons.arrowUp),
        NamedKey(TerminalKey.DOWN, "Down", "", LineIcons.arrowDown),
        NamedKey(TerminalKey.RIGHT, "Right", "", LineIcons.arrowRight),
    )

private val trailing =
    listOf(
        NamedKey(TerminalKey.HOME, "Home", "Home"),
        NamedKey(TerminalKey.END, "End", "End"),
        NamedKey(TerminalKey.PAGE_UP, "Page up", "PgUp"),
        NamedKey(TerminalKey.PAGE_DOWN, "Page down", "PgDn"),
    )

private fun signName(sign: Char) =
    when (sign) {
        '/' -> "Slash"
        '-' -> "Minus"
        '|' -> "Pipe"
        else -> "Tilde"
    }

@Composable
internal fun TerminalKeyRow(terminal: ShownTerminal) {
    val held = terminal.held
    val drawing = terminal.drawing
    val enabled = terminal.ready
    @Composable
    fun Keys(keys: List<NamedKey>) {
        for (key in keys) PressKey(key.text, key.name, key.icon, enabled) {
            terminal.take()
            drawing.press(key.key)
        }
    }
    Row(
        Modifier.horizontalScroll(rememberScrollState())
            .padding(horizontal = 8.dp, vertical = 4.dp)
            .testTag("terminal-keys"),
        Arrangement.spacedBy(2.dp),
    ) {
        Keys(leading)
        HoldKey("Ctrl", "Control", held.ctrl, enabled) { held.ctrl = it }
        HoldKey("Alt", "Alt", held.alt, enabled) { held.alt = it }
        Keys(arrows)
        for (sign in SIGNS) PressKey(sign.toString(), signName(sign), null, enabled) {
            terminal.take()
            drawing.press(sign)
        }
        Keys(trailing)
    }
}

@Composable
private fun PressKey(
    text: String,
    name: String,
    icon: ImageVector?,
    enabled: Boolean,
    press: () -> Unit,
) =
    KeyFace(
        text,
        icon,
        enabled,
        lit = false,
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
        on,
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
    lit: Boolean,
    modifier: Modifier,
) {
    val colors = MaterialTheme.colorScheme
    val color = if (lit) colors.onPrimary else colors.onSurface
    val shown = if (enabled) color else color.copy(alpha = DISABLED_ALPHA)
    Box(
        Modifier.sizeIn(touchTarget, touchTarget)
            .clip(keyShape)
            .background(if (lit) colors.primary else fillColor())
            .then(modifier)
            .padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        if (icon != null) Icon(icon, contentDescription = null, Modifier.size(20.dp), tint = shown)
        else Text(text, color = shown, maxLines = 1, style = MaterialTheme.typography.labelLarge)
    }
}
