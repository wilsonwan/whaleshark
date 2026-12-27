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
        assertEquals(
            "The secret contains a hidden null character. Clear the field and type the secret again.",
            field.feedback,
        )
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
        val dots = passwordDots(marker.length)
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
            assertEquals(dots, node.text.toString())
            assertFalse(marker in node.toString())
            val event = AccessibilityEvent(AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED)
            event.beforeText = marker
            field.onPopulateAccessibilityEvent(event)
            assertTrue(event.isPassword)
            assertEquals(dots, event.beforeText)
            assertEquals(listOf<CharSequence>(dots), event.text)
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

    @Test
    fun nonTextAndEmptyClipboardsBlockThePreviousValue() {
        val field = SecretField(context)
        field.text.append("made-up")
        for (clip in
            listOf(
                ClipData.newRawUri("test", android.net.Uri.parse("content://invalid/item")),
                null,
            )) {
            if (clip == null) clipboard.clearPrimaryClip() else clipboard.setPrimaryClip(clip)
            assertFalse(field.onTextContextMenuItem(android.R.id.paste))
            assertFalse(field.valid)
            assertNotNull(field.feedback)
            assertTrue(field.text.toString() == "made-up")
            field.text.replace(0, field.length(), "made-up")
            assertTrue(field.valid)
            assertNull(field.feedback)
        }
    }

    @Test
    fun multipleClipboardItemsCannotReplaceASelection() {
        val field = SecretField(context)
        field.text.append("made-up")
        field.selectAll()
        val clip = ClipData.newPlainText("test", "first")
        clip.addItem(ClipData.Item("second"))
        clipboard.setPrimaryClip(clip)
        assertFalse(field.onTextContextMenuItem(android.R.id.pasteAsPlainText))
        assertFalse(field.valid)
        assertEquals("Paste one item at a time.", field.feedback)
        assertTrue(field.text.toString() == "made-up")
        field.paste("fresh")
        assertTrue(field.valid)
        assertNull(field.feedback)
    }

    @Test
    fun oversizedInsertionsAreRefusedBeforeCopying() {
        val field = SecretField(context)
        field.text.append("made-up")
        val source =
            object : CharSequence {
                override val length = 8194

                override fun get(index: Int) = 'x'

                override fun subSequence(startIndex: Int, endIndex: Int): CharSequence =
                    error("Copied an oversized edit")
            }
        field.text.replace(0, field.length(), source)
        assertFalse(field.valid)
        assertEquals("The secret is too long", field.feedback)
        assertTrue(field.text.toString() == "made-up")
    }

    @Test
    fun accessibilityReplacementsPreserveThePreviousTextOnRefusal() {
        val field = SecretField(context)
        field.text.append("made-up")
        fun replace(value: String) =
            field.performAccessibilityAction(
                AccessibilityNodeInfo.ACTION_SET_TEXT,
                android.os.Bundle().apply {
                    putCharSequence(
                        AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                        value,
                    )
                },
            )
        for (bad in listOf("two\nlines", "x".repeat(8194))) {
            replace(bad)
            assertTrue(field.text.toString() == "made-up")
            assertNotNull(field.feedback)
            assertFalse(field.valid)
        }
        assertTrue(replace(" fresh \r\n"))
        assertTrue(field.text.toString() == " fresh ")
        assertTrue(field.valid)
    }

    @Test
    fun unpairedSurrogatesCountTowardSubmissionAndRetentionLimits() {
        for (unit in listOf('\ud800', '\udfff')) {
            val field = SecretField(context)
            val maximum = "a".repeat(8189) + unit
            field.text.append(maximum)
            assertTrue(field.valid)
            field.text.append("b")
            assertFalse(field.valid)
            assertEquals("The secret is too long", field.feedback)
            assertTrue(field.text.toString() == maximum + "b")
            field.text.append("c")
            assertTrue(field.text.toString() == maximum + "b")
        }
    }

    @Test
    fun aDisabledFieldDropsEditsWithoutChangingFeedback() {
        val field = SecretField(context)
        field.isEnabled = false
        field.text.append("invented")
        assertTrue(field.text.isEmpty())
        field.performAccessibilityAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            android.os.Bundle().apply {
                putCharSequence(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    "invented",
                )
            },
        )
        assertTrue(field.text.isEmpty())
        assertFalse(field.valid)
        assertNull(field.feedback)
    }
}
