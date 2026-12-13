package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import android.text.InputType.*
import android.view.DragEvent
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class SecretFieldTest {
    private val context
        get() = RuntimeEnvironment.getApplication()

    private val clipboard
        get() = context.getSystemService(ClipboardManager::class.java)

    private fun SecretField.paste(value: String) {
        clipboard.setPrimaryClip(ClipData.newPlainText("test", value))
        assertTrue(onTextContextMenuItem(android.R.id.paste))
    }

    @Test
    fun pastedBreaksAreCheckedBeforeSingleLineEditing() {
        val field = SecretField(context)
        for (breaks in listOf("\n", "\r\n", "\r", "\r\n\n\r")) {
            field.erase()
            field.paste(" a🐋b $breaks")
            assertTrue(field.text.toString() == " a🐋b ")
            assertTrue(field.valid)
            assertEquals("The line break at the end was left out", field.feedback)
            field.setSelection(1, 5)
            field.paste("a" + breaks + "b")
            assertTrue(field.text.toString() == " a🐋b ")
            assertFalse(field.valid)
            assertEquals("A secret of several lines cannot be given here", field.feedback)
            field.display(true)
            assertFalse(field.valid)
            field.setSelection(1, 5)
            field.paste("ok")
            assertTrue(field.text.toString() == " ok ")
            assertNull(field.feedback)
            assertTrue(field.valid)
            field.text.append("a" + breaks + "b")
            assertFalse(field.valid)
            assertTrue(field.text.toString() == " ok ")
        }
    }

    @Test
    fun countsPointsAndBytesAndKeepsNoPrefixOfARefusedEdit() {
        val field = SecretField(context)
        field.text.append("a🐋b")
        assertFalse(field.valid)
        field.text.append(" ")
        assertTrue(field.valid)
        field.text.append("\u0000")
        assertEquals("The secret cannot hold a NUL character", field.feedback)
        assertFalse(field.valid)
        field.erase()
        field.paste("é".repeat(4096))
        assertTrue(field.valid)
        field.text.append("a")
        assertEquals(4097, field.length())
        assertFalse(field.valid)
        assertEquals("The secret is too long", field.feedback)
        field.text.delete(4096, 4097)
        assertTrue(field.valid)
        for (n in listOf(2, 1024 * 1024)) {
            field.setSelection(4096)
            field.paste("x".repeat(n))
            assertEquals(4096, field.length())
            assertEquals("The secret is too long", field.feedback)
            assertFalse(field.valid)
            field.text.replace(0, 1, "é")
            assertTrue(field.valid)
            assertNull(field.feedback)
        }
    }

    @Test
    fun keyboardRequiresAnEnabledValidFieldWithoutCompositionOrRepeats() {
        val field = SecretField(context)
        var submissions = 0
        field.submit = { submissions++ }
        val info = EditorInfo()
        val connection = checkNotNull(field.onCreateInputConnection(info))
        assertTrue(info.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0)
        assertEquals(TYPE_TEXT_VARIATION_PASSWORD, info.inputType and TYPE_MASK_VARIATION)
        assertTrue(info.inputType and TYPE_TEXT_FLAG_NO_SUGGESTIONS != 0)
        assertEquals(
            0,
            info.inputType and
                (TYPE_TEXT_FLAG_AUTO_CORRECT or
                    TYPE_TEXT_FLAG_CAP_WORDS or
                    TYPE_TEXT_FLAG_CAP_SENTENCES or
                    TYPE_TEXT_FLAG_CAP_CHARACTERS),
        )
        connection.performEditorAction(EditorInfo.IME_ACTION_DONE)
        connection.setComposingText("test", 1)
        connection.performEditorAction(EditorInfo.IME_ACTION_DONE)
        connection.finishComposingText()
        field.onKeyDown(
            KeyEvent.KEYCODE_ENTER,
            KeyEvent(0, 1, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, 1),
        )
        field.isEnabled = false
        connection.performEditorAction(EditorInfo.IME_ACTION_DONE)
        assertEquals(0, submissions)
        field.isEnabled = true
        connection.performEditorAction(EditorInfo.IME_ACTION_DONE)
        assertEquals(1, submissions)
        field.onKeyDown(
            KeyEvent.KEYCODE_ENTER,
            KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER),
        )
        assertEquals(2, submissions)
    }

    @Test
    fun neitherVisibilityOffersCopyCutShareOrUndo() {
        val field = SecretField(context)
        val marker = "test-only-content"
        field.contentDescription = "Registry token"
        clipboard.setPrimaryClip(ClipData.newPlainText("test", "unchanged"))
        field.text.append(marker)
        for (show in listOf(false, true, false)) {
            field.display(show)
            assertEquals(
                show,
                field.transformationMethod.getTransformation(field.text, field).toString() ==
                    marker,
            )
            field.selectAll()
            val node = field.createAccessibilityNodeInfo()
            assertTrue(node.isPassword)
            assertEquals("Registry token", node.contentDescription.toString())
            assertFalse(marker in node.toString())
            val event = AccessibilityEvent(AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED)
            event.beforeText = marker
            field.onPopulateAccessibilityEvent(event)
            assertTrue(event.isPassword)
            assertNull(event.beforeText)
            assertTrue(event.text.isEmpty())
            assertFalse(field.onDragEvent(Shadow.newInstanceOf(DragEvent::class.java)))
            assertEquals(android.view.View.AUTOFILL_TYPE_NONE, field.autofillType)
            for (action in
                listOf(
                    AccessibilityNodeInfo.ACTION_COPY,
                    AccessibilityNodeInfo.ACTION_CUT,
                )) assertFalse(field.performAccessibilityAction(action, null))
            for (id in
                listOf(android.R.id.copy, android.R.id.cut, android.R.id.shareText)) assertFalse(
                field.onTextContextMenuItem(id)
            )
            for (key in listOf(KeyEvent.KEYCODE_C, KeyEvent.KEYCODE_X)) field.onKeyShortcut(
                key,
                KeyEvent(0, 1, KeyEvent.ACTION_DOWN, key, 0, KeyEvent.META_CTRL_ON),
            )
            assertFalse(field.isLongClickable)
            assertTrue(field.text.toString() == marker)
            assertEquals("unchanged", clipboard.primaryClip!!.getItemAt(0).text)
        }
        field.erase()
        field.onKeyShortcut(
            KeyEvent.KEYCODE_Z,
            KeyEvent(0, 1, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_Z, 0, KeyEvent.META_CTRL_ON),
        )
        assertTrue(field.text.isEmpty())
    }
}
