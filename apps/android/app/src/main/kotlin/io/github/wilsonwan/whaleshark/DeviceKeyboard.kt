package io.github.wilsonwan.whaleshark

import android.icu.text.BreakIterator
import android.text.Editable
import android.text.InputType
import android.text.Selection
import android.view.KeyEvent as AndroidKeyEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Toast
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusEventModifierNode
import androidx.compose.ui.focus.FocusState
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyInputModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.PlatformTextInputModifierNode
import androidx.compose.ui.platform.establishTextInputSession
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceKey
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private val keys =
    mapOf(
        AndroidKeyEvent.KEYCODE_ENTER to DeviceKey.ENTER,
        AndroidKeyEvent.KEYCODE_NUMPAD_ENTER to DeviceKey.ENTER,
        AndroidKeyEvent.KEYCODE_DEL to DeviceKey.BACKSPACE,
        AndroidKeyEvent.KEYCODE_FORWARD_DEL to DeviceKey.DELETE,
        AndroidKeyEvent.KEYCODE_ESCAPE to DeviceKey.BACK,
        AndroidKeyEvent.KEYCODE_DPAD_UP to DeviceKey.UP,
        AndroidKeyEvent.KEYCODE_DPAD_DOWN to DeviceKey.DOWN,
        AndroidKeyEvent.KEYCODE_DPAD_LEFT to DeviceKey.LEFT,
        AndroidKeyEvent.KEYCODE_DPAD_RIGHT to DeviceKey.RIGHT,
        AndroidKeyEvent.KEYCODE_MOVE_HOME to DeviceKey.START,
        AndroidKeyEvent.KEYCODE_MOVE_END to DeviceKey.END,
        AndroidKeyEvent.KEYCODE_PAGE_UP to DeviceKey.PAGE_UP,
        AndroidKeyEvent.KEYCODE_PAGE_DOWN to DeviceKey.PAGE_DOWN,
    )

/** Whether the keyboard of the phone is on the screen. */
@Composable
internal fun typing(): Boolean {
    val density = LocalDensity.current
    val keyboard = WindowInsets.ime
    val open by remember(density, keyboard) { derivedStateOf { keyboard.getBottom(density) > 0 } }
    return open
}

/** What the person types on the phone, as frames for a device that get to [send]. */
internal class DeviceTyping(
    val modifiers: HeldKeys? = null,
    val paste: ((String, (String) -> Unit) -> Unit)? = null,
    private val transmit: (ByteArray) -> Unit,
) {
    private fun send(frame: ByteArray) {
        val ctrl = modifiers?.ctrl == true
        val alt = modifiers?.alt == true
        if (ctrl) transmit(DeviceInputs.keysym(0xffe3, true))
        if (alt) transmit(DeviceInputs.keysym(0xffe9, true))
        transmit(frame)
        if (alt) transmit(DeviceInputs.keysym(0xffe9, false))
        if (ctrl) transmit(DeviceInputs.keysym(0xffe3, false))
        modifiers?.clearTransients()
    }

    var field: DeviceField? = null

    /** Sends something other than text, after which the cursor of the device may be anywhere. */
    fun act(frame: ByteArray) {
        field?.leave()
        send(frame)
    }

    fun text(text: String) {
        for ((at, line) in text.split('\n').withIndex()) {
            if (at > 0) key(DeviceKey.ENTER)
            for (frame in DeviceInputs.text(line)) send(frame)
        }
    }

    fun key(key: DeviceKey, times: Int = 1) = repeat(times) { send(DeviceInputs.key(key)) }

    /** False for a key that stays with the app: Tab, Back and shortcuts. */
    fun press(event: AndroidKeyEvent): Boolean {
        if (event.isCtrlPressed || event.isMetaPressed) return false
        val key =
            when {
                modifiers != null && event.keyCode == AndroidKeyEvent.KEYCODE_ESCAPE ->
                    DeviceKey.ESCAPE
                modifiers != null && event.keyCode == AndroidKeyEvent.KEYCODE_TAB -> DeviceKey.TAB
                else -> keys[event.keyCode]
            }
        val character = event.unicodeChar.takeIf { it >= ' '.code }
        if (event.action == AndroidKeyEvent.ACTION_DOWN)
            when {
                key == DeviceKey.BACKSPACE && field?.delete(1, 0) == true -> {}
                key == DeviceKey.DELETE && field?.delete(0, 1) == true -> {}
                key != null -> act(DeviceInputs.key(key))
                character != null -> write(Character.toString(character))
            }
        return key != null || character != null
    }

    private fun write(text: String) {
        field?.commitText(text, 1) ?: text(text)
    }
}

/** How often Backspace is pressed on Android to take [text] away. */
private fun backspaces(text: String) =
    clusters(text).sumOf { if (it.any(Char::isSurrogate)) 1 else it.length }

private fun clusters(text: String): List<String> {
    val breaks = BreakIterator.getCharacterInstance()
    breaks.setText(text)
    return generateSequence(breaks.next()) { breaks.next() }
        .takeWhile { it != BreakIterator.DONE }
        .fold(listOf(0)) { all, at -> all + at }
        .zipWithNext(text::substring)
}

/**
 * What a keyboard edits. It holds the text that was typed since the person last did something else,
 * and the device gets every difference once the keyboard no longer composes it.
 */
internal class DeviceField(private val view: View, private val typing: DeviceTyping) :
    BaseInputConnection(view, true) {
    private val written = Editable.Factory.getInstance().newEditable("")
    private var sent = ""
    private var cursor = 0
    private var batches = 0

    override fun getEditable() = written

    override fun beginBatchEdit(): Boolean {
        batches++
        return true
    }

    override fun endBatchEdit(): Boolean {
        if (batches > 0 && --batches == 0) pass()
        return batches > 0
    }

    override fun commitText(text: CharSequence, newCursorPosition: Int): Boolean {
        val enter = batches > 0 && typing.modifiers != null && text.contentEquals("\n")
        if (enter) sendChanges()
        val committed = super.commitText(text, newCursorPosition)
        if (enter) sendChanges()
        return committed
    }

    override fun setSelection(start: Int, end: Int) = super.setSelection(start, end).also { pass() }

    override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
        val isKnown = Selection.getSelectionStart(written) > 0
        if (beforeLength > 0 && !isKnown) typing.key(DeviceKey.BACKSPACE)
        return super.deleteSurroundingText(beforeLength, afterLength)
    }

    override fun performEditorAction(actionCode: Int): Boolean {
        typing.act(DeviceInputs.key(DeviceKey.ENTER))
        return true
    }

    override fun sendKeyEvent(event: AndroidKeyEvent) = typing.press(event)

    /** False when there is no text here to delete. */
    fun delete(before: Int, after: Int): Boolean {
        val at = Selection.getSelectionEnd(written)
        if (at < before || written.length - at < after) return false
        return deleteSurroundingTextInCodePoints(before, after)
    }

    /** Forgets the text, as the person may be somewhere else on the device now. */
    fun leave() {
        finishComposingText()
        forget()
    }

    private fun forget() {
        if (written.isEmpty()) return
        written.clear()
        sent = ""
        cursor = 0
        keyboards?.restartInput(view)
    }

    private val keyboards
        get() = view.context.getSystemService(InputMethodManager::class.java)

    private fun pass() {
        if (batches == 0) sendChanges()
    }

    private fun sendChanges() {
        val end = Selection.getSelectionEnd(written)
        val composedFrom = getComposingSpanStart(written)
        keyboards?.updateSelection(
            view,
            Selection.getSelectionStart(written),
            end,
            composedFrom,
            getComposingSpanEnd(written),
        )
        if (composedFrom >= 0) return
        val next = written.toString()
        if (next != sent) {
            var same = sent.commonPrefixWith(next).length
            if (same > 0 && sent[same - 1].isHighSurrogate()) same--
            var rest = sent.drop(same).commonSuffixWith(next.drop(same)).length
            if (rest > 0 && sent[sent.length - rest].isLowSurrogate()) rest--
            val added = next.substring(same, next.length - rest)
            val paste = typing.modifiers != null && added != "\n" && added.any { it in "\r\n\t" }
            val problem =
                when {
                    !paste -> null
                    typing.paste == null -> "Update the server to paste on the desktop."
                    added.length > ProtocolLimits.MAX_DATA_BYTES -> "Too much text to paste."
                    else -> null
                }
            if (problem != null) {
                Toast.makeText(view.context, problem, Toast.LENGTH_SHORT).show()
                written.replace(0, written.length, sent)
                Selection.setSelection(written, cursor)
                return
            }
            move(sent.length - rest)
            typing.key(DeviceKey.BACKSPACE, backspaces(sent.substring(same, cursor)))
            if (paste) {
                forget()
                typing.paste?.invoke(added) {
                    Toast.makeText(view.context, it, Toast.LENGTH_SHORT).show()
                }
                return
            }
            typing.text(added)
            sent = next
            cursor = next.length - rest
        }
        move(end)
    }

    private fun move(to: Int) {
        if (to in 0 until cursor)
            typing.key(DeviceKey.LEFT, clusters(sent.substring(to, cursor)).size)
        else if (to > cursor) typing.key(DeviceKey.RIGHT, clusters(sent.substring(cursor, to)).size)
        else return
        cursor = to
    }
}

private fun EditorInfo.describeDevice() {
    inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    imeOptions =
        EditorInfo.IME_ACTION_NONE or
            EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or
            EditorInfo.IME_FLAG_NO_EXTRACT_UI or
            EditorInfo.IME_FLAG_NO_FULLSCREEN
}

/** Opens the keyboard of the phone while this has the focus, and gives [typing] what it writes. */
internal fun Modifier.typesOnDevice(typing: DeviceTyping) =
    then(DeviceKeyboardElement(typing)).focusable()

private data class DeviceKeyboardElement(val typing: DeviceTyping) :
    ModifierNodeElement<DeviceKeyboardNode>() {
    override fun create() = DeviceKeyboardNode(typing)

    override fun update(node: DeviceKeyboardNode) {
        node.typing = typing
    }

    override fun InspectorInfo.inspectableProperties() {
        name = "typesOnDevice"
    }
}

private class DeviceKeyboardNode(var typing: DeviceTyping) :
    Modifier.Node(), FocusEventModifierNode, KeyInputModifierNode, PlatformTextInputModifierNode {
    private var open: Job? = null

    override fun onFocusEvent(focusState: FocusState) {
        if (!focusState.isFocused) {
            open?.cancel()
            open = null
            typing.field = null
        } else if (open == null)
            open = coroutineScope.launch {
                establishTextInputSession {
                    startInputMethod { info ->
                        info.describeDevice()
                        DeviceField(view, typing).also { typing.field = it }
                    }
                }
            }
    }

    override fun onDetach() {
        open = null
        typing.field = null
    }

    override fun onKeyEvent(event: KeyEvent) = typing.press(event.nativeKeyEvent)

    override fun onPreKeyEvent(event: KeyEvent) = false
}
