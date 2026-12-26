package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal val pastedKey = "sk-or-v1-" + "a1B2c3D4".repeat(5)

class KeyPasteTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private val message
        get() = tag("message")

    private val dialog
        get() = text("That looks like a key")

    private val draft
        get() =
            message.fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text

    private fun paste(text: String, before: String = "", caret: Int = before.length) {
        message.performTextReplacement(before)
        message.performTextInputSelection(TextRange(caret))
        compose.runOnUiThread {
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .setPrimaryClip(ClipData.newPlainText("pasted", text))
        }
        message.performSemanticsAction(SemanticsActions.PasteText)
        compose.waitForIdle()
    }

    @Test
    fun aLargePasteOpensAndGoesBackIntoTheMessage() = runTest {
        val machine = open(0) { capabilities("files") }
        val long = "one\n".repeat(80)
        paste(long, "ab", 1)
        settle()
        assertEquals("ab", draft)
        assertArrayEquals(long.encodeToByteArray(), machine.uploaded.single())
        text("81 lines").assertExists()
        text("Pasted text").performClick()
        text(long).assertExists()
        text("Put in the message").performClick()
        settle()
        assertEquals("a${long}b", draft)
        text("Pasted text").assertDoesNotExist()
    }

    @Test
    fun anImagesOnlyAgentKeepsThePasteInTheBox() = runTest {
        val machine = open(0) { capabilities("images") }
        val long = "a".repeat(5001)
        paste(long)
        settle()
        assertEquals(long, draft)
        assertTrue(machine.uploaded.isEmpty())
        machine.capabilities("files")
        sessions.agents.refresh(checkNotNull(sessions.connection))
        settle()
        paste(long)
        settle()
        assertArrayEquals(long.encodeToByteArray(), machine.uploaded.single())
        assertEquals("", draft)
    }

    @Test
    fun storingPutsTheReferenceWhereThePasteWent() = runTest {
        val machine = open(0)
        paste(pastedKey, "use  now", 4)
        dialog.assertIsDisplayed()
        text("sk-or-••••••••c3D4").assertIsDisplayed()
        tag("key-name").assertTextContains("OPENROUTER_API_KEY")
        assertEquals("use  now", draft)
        tag("store-key").performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("project", "p")
                put("name", "OPENROUTER_API_KEY")
                put("value", pastedKey)
            },
            machine.params("projects.setSecret").single(),
        )
        dialog.assertDoesNotExist()
        assertEquals("use \$OPENROUTER_API_KEY now", draft)
    }

    @Test
    fun pasteAsIsKeepsThePastedTextUnchanged() = runTest {
        val machine = open(0)
        val raw = " $pastedKey\n"
        paste(raw, "ab", 1)
        dialog.assertIsDisplayed()
        tag("paste-key").performClick()
        settle()
        dialog.assertDoesNotExist()
        assertEquals("a${raw}b", draft)
        assertTrue(machine.params("projects.setSecret").isEmpty())
    }

    @Test
    fun aFailureStaysInTheDialogAndInsertsNothing() = runTest {
        val machine = open(0) { failNext("projects.setSecret", "internal", "The vault is locked.") }
        paste(pastedKey)
        tag("store-key").performClick()
        settle()
        dialog.assertIsDisplayed()
        tag("key-error").assertTextEquals("The vault is locked.")
        assertEquals("", draft)
        tag("store-key").performClick()
        settle()
        assertEquals(2, machine.params("projects.setSecret").size)
        assertEquals("\$OPENROUTER_API_KEY", draft)
    }

    @Test
    fun onlyAPasteThatIsOneKeyOpensTheDialog() = runTest {
        open(0)
        for (text in
            listOf(
                "$pastedKey\n$pastedKey",
                "export OPENROUTER_API_KEY=$pastedKey",
                "the key is $pastedKey",
            )) {
            paste(text)
            dialog.assertDoesNotExist()
            assertEquals(text, draft)
        }
        message.performTextReplacement("")
        for (char in pastedKey) message.performTextInput(char.toString())
        dialog.assertDoesNotExist()
        assertEquals(pastedKey, draft)
    }

    @Test
    fun aTakenNameWarnsAndAnInvalidNameCannotBeStored() = runTest {
        open(0) {
            change(FakeMachine.project(secrets = listOf("OPENROUTER_API_KEY")))
        }
        paste(pastedKey)
        text("OPENROUTER_API_KEY is already set; its saved value will be replaced.")
            .assertIsDisplayed()
        tag("key-name").performTextReplacement("ROUTER_KEY")
        text("OPENROUTER_API_KEY is already set; its saved value will be replaced.")
            .assertDoesNotExist()
        tag("store-key").assertIsEnabled()
        tag("key-name").performTextReplacement("1KEY")
        tag("store-key").assertIsNotEnabled()
        tag("key-name").performTextReplacement("ROUTER_KEY")
        tag("store-key").performClick()
        settle()
        assertEquals("\$ROUTER_KEY", draft)
    }

    @Test
    fun aKeyPastedIntoANewSessionGoesToThePickedProject() = runTest {
        val machine = open(0) { change(projectEntry("b", "Other")) }
        compose.runOnIdle {
            sessions.newSession.open(null)
            sessions.newSession.chooseProject("b")
        }
        val input = sessions.newSession.input
        compose.runOnIdle {
            input.focus(true)
            input.type(TextFieldValue(pastedKey, TextRange(pastedKey.length)))
        }
        assertEquals("b", input.pastedKey?.project)
        assertEquals("", input.draft.text)
        compose.runOnIdle { input.storeKey(checkNotNull(input.pastedKey)) }
        settle()
        assertEquals(
            JsonPrimitive("b"),
            machine.params("projects.setSecret").single().getValue("project"),
        )
        assertEquals("\$OPENROUTER_API_KEY", input.draft.text)
    }
}
