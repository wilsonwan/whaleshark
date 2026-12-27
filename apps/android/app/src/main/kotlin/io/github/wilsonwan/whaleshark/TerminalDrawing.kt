package io.github.wilsonwan.whaleshark

import android.graphics.Typeface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.TextUnit
import io.github.wilsonwan.whaleshark.protocol.TerminalSize
import io.github.wilsonwan.whaleshark.theme.RGB_BITS
import io.github.wilsonwan.whaleshark.theme.color
import io.github.wilsonwan.whaleshark.theme.terminalInk
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext
import org.connectbot.terminal.ModifierManager
import org.connectbot.terminal.SelectionController
import org.connectbot.terminal.Terminal
import org.connectbot.terminal.TerminalEmulatorFactory
import org.connectbot.terminal.VTermKey

internal enum class TerminalKey(val code: Int) {
    ESCAPE(VTermKey.ESCAPE),
    TAB(VTermKey.TAB),
    LEFT(VTermKey.LEFT),
    UP(VTermKey.UP),
    DOWN(VTermKey.DOWN),
    RIGHT(VTermKey.RIGHT),
    HOME(VTermKey.HOME),
    END(VTermKey.END),
    PAGE_UP(VTermKey.PAGEUP),
    PAGE_DOWN(VTermKey.PAGEDOWN),
}

/** Ctrl and Alt of the row of keys. Each holds for the next key, wherever that is pressed. */
@Stable
internal class HeldKeys : ModifierManager {
    var ctrl by mutableStateOf(false)
    var alt by mutableStateOf(false)

    override fun isCtrlActive() = ctrl

    override fun isAltActive() = alt

    override fun isShiftActive() = false

    override fun clearTransients() {
        ctrl = false
        alt = false
    }
}

internal class TerminalLook(
    val typeface: Typeface,
    val textSize: TextUnit,
    val ground: Color,
    val text: Color,
    val selection: Color,
    /** The 16 colours that a program names by number. */
    val palette: List<Color>,
) {
    val selectionText =
        terminalInk(text.toArgb() and RGB_BITS, selection.toArgb() and RGB_BITS).color()
}

internal class TerminalActs(
    val tapped: () -> Unit,
    val keyboardShown: (Boolean) -> Unit,
    val paste: () -> Unit,
    val openLink: (String) -> Unit,
)

/** The screen of one terminal, which reads what programs print and turns keys into their input. */
internal interface TerminalDrawing {
    /** Returns once what [bytes] caused, such as an answer to a program, was passed on. */
    suspend fun write(bytes: ByteArray)

    fun resize(size: TerminalSize)

    /** With the keys of [HeldKeys] that are held, which it lets go. */
    fun press(key: TerminalKey)

    fun press(sign: Char)

    fun paste(text: String)

    /**
     * At the size that fits, or at [size], with smaller text where that is needed. With [keyboard]
     * the phone's own keyboard is open.
     */
    @Composable
    fun Show(
        look: TerminalLook,
        size: TerminalSize?,
        typing: Boolean,
        keyboard: Boolean,
        acts: TerminalActs,
        modifier: Modifier,
    )

    fun close()
}

internal fun interface TerminalDrawings {
    /** Both [typed] and [sized] are called on the main thread. */
    fun create(
        size: TerminalSize,
        held: HeldKeys,
        worker: CoroutineDispatcher,
        typed: (ByteArray) -> Unit,
        sized: (TerminalSize) -> Unit,
    ): TerminalDrawing
}

internal val connectBotDrawings = TerminalDrawings(::ConnectBotDrawing)

private const val CTRL = 4
private const val ALT = 2

private class ConnectBotDrawing(
    size: TerminalSize,
    private val held: HeldKeys,
    private val worker: CoroutineDispatcher,
    typed: (ByteArray) -> Unit,
    sized: (TerminalSize) -> Unit,
) : TerminalDrawing {
    private val emulator =
        TerminalEmulatorFactory.create(
            initialRows = size.rows,
            initialCols = size.cols,
            onKeyboardInput = typed,
            onResize = { sized(TerminalSize(it.columns, it.rows)) },
        )
    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    private var selection: SelectionController? = null

    override suspend fun write(bytes: ByteArray) {
        withContext(worker) { emulator.writeInput(bytes) }
        val passedOn = CompletableDeferred<Unit>()
        main.post { passedOn.complete(Unit) }
        passedOn.await()
    }

    override fun resize(size: TerminalSize) = emulator.resize(size.rows, size.cols)

    private fun pressing(press: (modifiers: Int) -> Unit) {
        press((if (held.ctrl) CTRL else 0) or (if (held.alt) ALT else 0))
        held.clearTransients()
    }

    override fun press(key: TerminalKey) = pressing { emulator.dispatchKey(it, key.code) }

    override fun press(sign: Char) = pressing { emulator.dispatchCharacter(it, sign.code) }

    override fun paste(text: String) = emulator.pasteText(text)

    private fun shortcut(event: KeyEvent, paste: () -> Unit): Boolean {
        val shift = event.isShiftPressed && !event.isAltPressed
        val pastes = event.key == Key.V && event.isCtrlPressed || event.key == Key.Insert
        val copies = event.key == Key.C && event.isCtrlPressed
        if (!shift || !pastes && !copies) return false
        if (event.type == KeyEventType.KeyDown) {
            if (pastes) paste() else selection?.takeIf { it.isSelectionActive }?.copySelection()
        }
        return true
    }

    @Composable
    override fun Show(
        look: TerminalLook,
        size: TerminalSize?,
        typing: Boolean,
        keyboard: Boolean,
        acts: TerminalActs,
        modifier: Modifier,
    ) {
        LaunchedEffect(look.palette, look.text, look.ground) {
            emulator.applyColorScheme(
                look.palette.map { it.toArgb() }.toIntArray(),
                look.text.toArgb(),
                look.ground.toArgb(),
            )
        }
        val focus = remember { FocusRequester() }
        LaunchedEffect(typing) { if (typing) focus.requestFocus() }
        Terminal(
            emulator,
            modifier,
            typeface = look.typeface,
            initialFontSize = look.textSize,
            backgroundColor = look.ground,
            foregroundColor = look.text,
            selectionBackgroundColor = look.selection,
            selectionForegroundColor = look.selectionText,
            keyboardEnabled = typing,
            showSoftKeyboard = keyboard,
            focusRequester = focus,
            onTerminalTap = acts.tapped,
            onImeVisibilityChanged = acts.keyboardShown,
            forcedSize = size?.let { it.rows to it.cols },
            modifierManager = held,
            onSelectionControllerAvailable = { selection = it },
            onHyperlinkClick = acts.openLink,
            onPasteRequest = acts.paste,
            onInterceptKey = { shortcut(it, acts.paste) },
        )
    }

    override fun close() = emulator.close()
}
