package io.github.wilsonwan.whaleshark

import android.accessibilityservice.AccessibilityServiceInfo
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import androidx.activity.compose.setContent
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.autofill.FillableData
import androidx.compose.ui.autofill.createFromText
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.text.TextRange
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class PasswordFieldTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val state = TextFieldState()

    private var visible by mutableStateOf(false)

    private val manager
        get() = compose.activity.getSystemService(AccessibilityManager::class.java)

    private fun field() = compose.onNodeWithTag("field")

    private fun show() {
        shadowOf(manager).apply {
            setEnabledAccessibilityServiceList(listOf(AccessibilityServiceInfo()))
            setEnabled(true)
            setTouchExplorationEnabled(true)
        }
        compose.runOnUiThread {
            compose.activity.setContent {
                PasswordField(state, "Key", Modifier.testTag("field"), visible = visible)
            }
        }
        compose.waitForIdle()
    }

    /** The field and what is inside it, as an accessibility service gets them. */
    private fun nodes(): List<AccessibilityNodeInfo> {
        val node = compose.onNodeWithTag("field", useUnmergedTree = true).fetchSemanticsNode()
        val view = (node.root as ViewRootForTest).view
        fun SemanticsNode.ids(): List<Int> = listOf(id) + children.flatMap { it.ids() }
        return compose.runOnIdle {
            node.ids().mapNotNull {
                view.accessibilityNodeProvider.createAccessibilityNodeInfo(it)
            }
        }
    }

    private fun perform(action: Int, arguments: Bundle?) {
        val node = field().fetchSemanticsNode()
        val view = (node.root as ViewRootForTest).view
        compose.runOnIdle {
            assertTrue(view.accessibilityNodeProvider.performAction(node.id, action, arguments))
        }
    }

    @Test
    fun aScreenReaderHearsANameAndOneDotForEachCharacter() {
        show()
        field().performTextInput("made-up")
        for (show in listOf(false, true)) {
            compose.runOnIdle {
                visible = show
                state.edit { selection = TextRange(0, length) }
            }
            val nodes = nodes()
            val node = nodes.first()
            assertTrue(node.isPassword)
            assertTrue(node.isEditable)
            assertEquals("•••••••", node.text.toString())
            assertEquals(listOf("Key"), nodes.drop(1).mapNotNull { it.text?.toString() })
            for (part in nodes) assertFalse("made-up" in part.toString())
            val actions = node.actionList
            assertFalse(AccessibilityAction.ACTION_COPY in actions)
            assertFalse(AccessibilityAction.ACTION_CUT in actions)
            assertTrue(AccessibilityAction.ACTION_SET_TEXT in actions)
        }
    }

    @Test
    fun typingIsAnnouncedWithDots() {
        show()
        for (show in listOf(false, true)) {
            compose.runOnIdle {
                visible = show
                state.edit { replace(0, length, "") }
            }
            compose.mainClock.advanceTimeBy(1000)
            compose.waitForIdle()
            val before = shadowOf(manager).sentAccessibilityEvents.size
            for (part in listOf("made", "-up")) {
                field().performTextInput(part)
                compose.mainClock.advanceTimeBy(1000)
                compose.waitForIdle()
            }
            val events = shadowOf(manager).sentAccessibilityEvents.drop(before)
            val typed = events.filter {
                it.eventType == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED
            }
            assertEquals(listOf(4, 3), typed.map { it.addedCount })
            assertEquals(listOf("", "••••"), typed.map { it.beforeText.toString() })
            for (event in events) for (text in event.text + listOfNotNull(event.beforeText)) {
                assertFalse("made" in text)
                assertFalse("-up" in text)
            }
            assertTrue(typed.all { it.isPassword })
        }
    }

    @Test
    fun aScreenReaderCanSetTheText() {
        show()
        perform(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply {
                putCharSequence(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    "made-up",
                )
            },
        )
        compose.runOnIdle { assertEquals("made-up", state.text.toString()) }
    }

    @Test
    fun aPasswordManagerFillsAndSavesTheField() {
        show()
        val fill = checkNotNull(FillableData.createFromText("filled"))
        field().performSemanticsAction(SemanticsActions.OnFillData) { assertTrue(it(fill)) }
        compose.runOnIdle { assertEquals("filled", state.text.toString()) }
        val config = field().fetchSemanticsNode().config
        assertEquals(ContentType.Password, config[SemanticsProperties.ContentType])
        assertEquals("filled", config[SemanticsProperties.FillableData].textValue.toString())
        assertEquals("filled", config[SemanticsProperties.InputText].text)
    }

    @Test
    fun everyPasswordFieldIsThisOne() {
        val other = Regex("""\w*SecureTextField|KeyboardType\.\w*Password|PasswordVisual\w+""")
        val found =
            kotlinFiles(File("src/main"))
                .filter { it.name != "PasswordField.kt" }
                .flatMap { file -> other.findAll(file.readText()).map { file.name to it.value } }
        assertEquals(emptyList<Pair<String, String>>(), found)
    }
}
