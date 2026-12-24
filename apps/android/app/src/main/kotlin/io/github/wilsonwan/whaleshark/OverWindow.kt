package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.currentCompositionLocalContext
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.semantics.clearAndSetSemantics

@Stable
private class WindowLayer(val left: MutableState<String?>) {
    var content by mutableStateOf<(@Composable () -> Unit)?>(null)
    var alone by mutableStateOf(false)
}

private val LocalWindowLayer = staticCompositionLocalOf<WindowLayer?> { null }

/** Holds the whole app, and above it what a page puts there with [OverWindow]. */
@Composable
internal fun WindowLayers(app: @Composable () -> Unit) {
    val left = rememberSaveable { mutableStateOf<String?>(null) }
    val layer = remember(left) { WindowLayer(left) }
    CompositionLocalProvider(LocalWindowLayer provides layer) {
        Box(Modifier.fillMaxSize()) {
            Box(
                if (layer.alone)
                    Modifier.fillMaxSize()
                        .clearAndSetSemantics {}
                        .focusProperties { onEnter = { cancelFocusChange() } }
                        .focusGroup()
                else Modifier.fillMaxSize()
            ) {
                app()
            }
            layer.content?.invoke()
        }
    }
}

/**
 * What a page notes about its own part over the window. The note outlasts the end of the app by
 * Android, which state that is saved below a key made of an object does not. Without [WindowLayers]
 * around the page it lasts as long as the page.
 */
@Composable
internal fun windowNote(): MutableState<String?> {
    val own = remember { mutableStateOf<String?>(null) }
    return LocalWindowLayer.current?.left ?: own
}

/**
 * Lays the [content] of a page over the whole window. Unlike a dialog it stays in the window, so a
 * finger that is down on the page can go on to move it. While it is [alone], nothing under it takes
 * the focus or is there for a screen reader. Needs [WindowLayers] around it.
 */
@Composable
internal fun OverWindow(alone: Boolean, content: @Composable () -> Unit) {
    val layer = checkNotNull(LocalWindowLayer.current)
    val locals = currentCompositionLocalContext
    val newest by rememberUpdatedState(content)
    SideEffect { layer.alone = alone }
    DisposableEffect(layer, locals) {
        val own: @Composable () -> Unit = { CompositionLocalProvider(locals) { newest() } }
        layer.content = own
        onDispose {
            if (layer.content === own) {
                layer.content = null
                layer.alone = false
            }
        }
    }
}
