package io.github.wilsonwan.whaleshark

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val FADE_TIME = 150
private const val DISABLED_ALPHA = 0.38f

internal class Alternative(
    val label: String,
    val detail: String? = null,
    val icon: ImageVector? = null,
    val act: () -> Unit,
)

internal enum class EndLook {
    VOICE,
    SEND,
    RESUME,
    STOP,
}

/**
 * What the button at the end of a message box does now. The [disabled] text says why it cannot be
 * used, and [effect] is what a screen reader says a press does. The [alternatives] open on a long
 * press.
 */
internal class EndAction(
    val look: EndLook,
    val label: String,
    val tag: String,
    val disabled: String? = null,
    val effect: String? = null,
    val working: Boolean = false,
    val alternatives: List<Alternative> = emptyList(),
    val act: () -> Unit,
) {
    val enabled
        get() = disabled == null && !working

    fun sendOnReturn() {
        if (look == EndLook.SEND && enabled) act()
    }
}

private class Press {
    var held by mutableStateOf<EndAction?>(null)
    private var last: EndAction? = null
    private var releasedAt = 0L

    /** Keeps what was shown when the finger came down, and for the second tap of two quick ones. */
    suspend fun PointerInputScope.follow(shown: () -> EndAction) {
        val quick = viewConfiguration.doubleTapTimeoutMillis
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val action =
                last?.takeIf {
                    down.uptimeMillis - releasedAt < quick && it.look != shown().look
                } ?: shown()
            held = action
            try {
                do {
                    val event = awaitPointerEvent(PointerEventPass.Final)
                    releasedAt = event.changes.maxOf { it.uptimeMillis }
                } while (event.changes.any { it.pressed })
                last = action
            } finally {
                held = null
            }
        }
    }
}

@Composable
internal fun EndButton(action: EndAction) {
    val press = remember { Press() }
    val newest by rememberUpdatedState(action)
    val shown = press.held ?: action
    val offered = shown.alternatives.takeIf { shown.enabled }.orEmpty()
    var open by remember(shown.look, shown.enabled) { mutableStateOf(false) }
    Box {
        Box(
            Modifier.size(touchTarget)
                .clip(CircleShape)
                .testTag(shown.tag)
                .semantics {
                    contentDescription = shown.label
                    shown.disabled?.let { stateDescription = it }
                    if (offered.isNotEmpty())
                        customActions = offered.map {
                            CustomAccessibilityAction(it.label) {
                                it.act()
                                true
                            }
                        }
                }
                .pointerInput(press) { with(press) { follow { newest } } }
                .combinedClickable(
                    enabled = shown.enabled,
                    role = Role.Button,
                    onClickLabel = shown.effect,
                    onLongClickLabel = "More".takeIf { offered.isNotEmpty() },
                    onLongClick = { open = true }.takeIf { offered.isNotEmpty() },
                ) {
                    (press.held ?: newest).takeIf { it.enabled }?.act()
                },
            contentAlignment = Alignment.Center,
        ) {
            Crossfade(shown.look to shown.working, animationSpec = tween(FADE_TIME)) {
                (look, working) ->
                Face(look, working, shown.enabled)
            }
        }
        RoundMenu(open && offered.isNotEmpty(), { open = false }) {
            for (item in offered) MenuItem(
                item.label,
                item.icon,
                "send-${item.label}",
                item.detail,
            ) {
                open = false
                item.act()
            }
        }
    }
}

@Composable
private fun Face(look: EndLook, working: Boolean, enabled: Boolean) {
    when {
        working ->
            Disc(enabled = true, size = 40.dp) {
                CircularProgressIndicator(
                    Modifier.size(20.dp),
                    color = LocalContentColor.current,
                    strokeWidth = 2.dp,
                )
            }
        look == EndLook.STOP -> {
            val color = LocalContentColor.current.copy(alpha = if (enabled) 1f else DISABLED_ALPHA)
            QuietDisc { Box(Modifier.size(15.dp).border(2.dp, color, RoundedCornerShape(4.dp))) }
        }
        else ->
            Disc(enabled, size = 40.dp) {
                Icon(
                    when (look) {
                        EndLook.VOICE -> LineIcons.audioLines
                        EndLook.RESUME -> LineIcons.play
                        else -> LineIcons.arrowUp
                    },
                    contentDescription = null,
                    Modifier.size(20.dp),
                )
            }
    }
}
