package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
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
        pasteAtCaret(text)
    }

    private fun pasteAtCaret(text: String, plain: Boolean = false) {
        compose.runOnUiThread {
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .setPrimaryClip(ClipData.newPlainText("pasted", text))
        }
        if (plain) {
            message.performKeyInput {
                keyDown(Key.CtrlLeft)
                keyDown(Key.ShiftLeft)
                pressKey(Key.V)
                keyUp(Key.ShiftLeft)
                keyUp(Key.CtrlLeft)
            }
        } else message.performSemanticsAction(SemanticsActions.PasteText)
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
        assertEquals("use 🔒\$OPENROUTER_API_KEY now", draft)
    }

    @Test
    fun pasteAsIsKeepsThePastedTextUnchanged() = runTest {
        val machine = open(0)
        val raw = " $pastedKey\n"
        paste(raw, "ab", 1)
        dialog.assertIsDisplayed()
        tag("paste-key").performClick()
        assertEquals("ab", draft)
        tag("confirm-literal").performClick()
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
        tag("key-error").assertTextContains("retry", substring = true)
        assertEquals("", draft)
        tag("store-key").performClick()
        settle()
        assertEquals(2, machine.params("projects.setSecret").size)
        assertEquals("🔒\$OPENROUTER_API_KEY", draft)
    }

    @Test
    fun ordinaryTextAndTypingDoNotOpenTheDialog() = runTest {
        open(0)
        for (text in
            listOf(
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
        text("Duplicate name. Keep the earlier value, replace it or rename this secret.")
            .assertIsDisplayed()
        tag("key-name").performTextReplacement("ROUTER_KEY")
        text("Duplicate name. Keep the earlier value, replace it or rename this secret.")
            .assertDoesNotExist()
        tag("store-key").assertIsEnabled()
        tag("key-name").performTextReplacement("1KEY")
        tag("store-key").assertIsNotEnabled()
        tag("key-name").performTextReplacement("ROUTER_KEY")
        tag("store-key").performClick()
        settle()
        assertEquals("🔒\$ROUTER_KEY", draft)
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
        assertEquals("🔒\$OPENROUTER_API_KEY", input.draft.text)
    }

    private suspend fun FakeMachine.temporarySecrets() {
        drop()
        features += "message-secrets"
        connect()
    }

    @Test
    fun insertingBeforeAWordKeepsTheTemporaryNameAndValue() = runTest {
        val fake = open(0) { temporarySecrets() }
        paste("TOKEN=$pastedKey", "use now", 4)
        tag("store-key").performClick()
        settle()
        assertEquals("use 🔒TOKEN now", draft)
        tag("send").performClick()
        settle()
        val call = fake.params("sessions.sendWithSecrets").single()
        val secret = call.getValue("secrets").jsonArray.single().jsonObject
        assertEquals(JsonPrimitive("TOKEN"), secret["name"])
        assertEquals(JsonPrimitive(pastedKey), secret["value"])
    }

    @Test
    fun typingAfterATemporaryLockKeepsTheValueAndMovesTheCaret() = runTest {
        open(0) { temporarySecrets() }
        paste("TOKEN=$pastedKey", "use  now", 4)
        tag("store-key").performClick()
        settle()
        message.performTextInputSelection(TextRange("use 🔒TOKEN".length))
        message.performTextInput("g")
        message.performTextInput("o")
        assertEquals("use 🔒TOKEN go now", draft)
        tag("edit-secret-TOKEN").assertExists()
        tag("send").assertIsEnabled()
    }

    @Test
    fun pastingWordsAfterATemporaryLockKeepsTheValue() = runTest {
        val fake = open(0) { temporarySecrets() }
        paste("TOKEN=$pastedKey", "use ")
        tag("store-key").performClick()
        settle()
        pasteAtCaret("to build it")
        assertEquals("use 🔒TOKEN to build it", draft)
        tag("edit-secret-TOKEN").assertExists()
        tag("send").performClick()
        settle()
        val call = fake.params("sessions.sendWithSecrets").single()
        assertEquals(JsonPrimitive("use 🔒TOKEN to build it"), call["text"])
        val secret = call.getValue("secrets").jsonArray.single().jsonObject
        assertEquals(JsonPrimitive("TOKEN"), secret["name"])
        assertEquals(JsonPrimitive(pastedKey), secret["value"])
    }

    @Test
    fun pastingWordsAfterAFolderLockKeepsTheVariableName() = runTest {
        open(0)
        paste("TOKEN=$pastedKey", "use ")
        tag("store-key").performClick()
        settle()
        pasteAtCaret("to build it")
        assertEquals("use 🔒\$TOKEN to build it", draft)
        message.performTextInput("!")
        assertEquals("use 🔒\$TOKEN to build it!", draft)
        message.performTextInputSelection(TextRange("use 🔒\$TOKEN".length))
        pasteAtCaret("with care", plain = true)
        assertEquals("use 🔒\$TOKEN with care to build it!", draft)
    }

    @Test
    fun plainPasteAfterALockMovesTheCaretPastTheWords() = runTest {
        open(0) { temporarySecrets() }
        paste("TOKEN=$pastedKey", "use  now", 4)
        tag("store-key").performClick()
        settle()
        message.performTextInputSelection(TextRange("use 🔒TOKEN".length))
        pasteAtCaret("to build it", plain = true)
        message.performTextInput("!")
        assertEquals("use 🔒TOKEN to build it! now", draft)
        tag("edit-secret-TOKEN").assertExists()
        tag("send").assertIsEnabled()
    }

    @Test
    fun aFolderLockStaysSeparateFromExistingAndNewText() = runTest {
        open(0)
        paste("TOKEN=$pastedKey", "use now", 4)
        tag("store-key").performClick()
        settle()
        assertEquals("use 🔒\$TOKEN now", draft)
        message.performTextInputSelection(TextRange("use 🔒\$TOKEN".length))
        message.performTextInput("2")
        assertEquals("use 🔒\$TOKEN 2 now", draft)
    }

    @Test
    fun bothEntryPointsOpenTheSameFormAndTheCommandKeepsSurroundingWords() = runTest {
        open(0) { temporarySecrets() }
        tag("attach").performClick()
        tag("add-secret").performClick()
        tag("secret-value").assertExists()
        tag("key-name").performTextReplacement("1BAD")
        tag("store-key").assertIsNotEnabled()
        tag("cancel-key").performClick()
        message.performClick().performTextReplacement("use /secret now")
        message.performTextInputSelection(TextRange(11))
        settle()
        text("/secret").performClick()
        tag("key-name").performTextReplacement("TOKEN")
        tag("store-key").assertIsNotEnabled()
        tag("cancel-key").performClick()
        assertEquals("use  now", draft)
    }

    @Test
    fun mixedPasteBlocksEnterUntilEveryDuplicateIsResolvedAndSendsOnlyReferences() = runTest {
        val fake = open(0) { temporarySecrets() }
        paste("ONE=$pastedKey\nplain\nONE=$pastedKey\n$pastedKey", "start ")
        assertEquals("start ", draft)
        tag("protect-all").assertIsNotEnabled()
        assertNotNull(checkNotNull(sessions.composer).input.secretProblem())
        message.performClick().performKeyInput { pressKey(Key.Enter) }
        settle()
        assertTrue(fake.params("sessions.send").isEmpty())
        assertTrue(fake.params("sessions.sendWithSecrets").isEmpty())
        tag("review-key-2").performScrollTo().performClick()
        tag("store-key").assertIsNotEnabled()
        tag("key-name").performTextReplacement("TWO")
        tag("store-key").performClick()
        tag("protect-all").assertTextContains("Protect all (3)").performClick()
        settle()
        val expected = "start 🔒ONE\nplain\n🔒TWO\n🔒OPENROUTER_API_KEY"
        assertEquals(expected, draft)
        tag("send").performClick()
        settle()
        val call = fake.params("sessions.sendWithSecrets").single()
        assertEquals(JsonPrimitive(expected), call["text"])
        assertEquals(3, call.getValue("secrets").jsonArray.size)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun removedValuesCannotReturnWithTheTextOrFollowAnotherName() = runTest {
        val fake = open(0) { temporarySecrets() }
        paste("TOKEN=$pastedKey")
        tag("store-key").performClick()
        settle()
        assertEquals("🔒TOKEN", draft)
        message.performTextReplacement("🔒TOKEN_TWO")
        tag("edit-secret-TOKEN").assertDoesNotExist()
        message.performTextReplacement("🔒TOKEN")
        tag("send").assertIsNotEnabled()
        text("Add the secret value again or remove its lock before sending.").assertExists()
        message.performClick().performKeyInput { pressKey(Key.Enter) }
        settle()
        assertTrue(fake.params("sessions.send").isEmpty())
        assertTrue(fake.params("sessions.sendWithSecrets").isEmpty())
        message.performTextReplacement("🔒\$TOKEN")
        tag("send").assertIsEnabled()
    }

    @Test
    fun theValueMustStayOutOfTheMessage() = runTest {
        val fake = open(0) { temporarySecrets() }
        paste("TOKEN=$pastedKey")
        tag("store-key").performClick()
        settle()
        message.performTextReplacement("Use 🔒TOKEN with $pastedKey")
        tag("send").assertIsNotEnabled()
        text("Remove the secret value from the message or change the secret before sending.")
            .assertExists()
        assertTrue(fake.params("sessions.sendWithSecrets").isEmpty())
        message.performTextReplacement("Use 🔒TOKEN")
        tag("send").assertIsEnabled()
    }

    @Test
    fun lockGlyphsKeepTextAndOffsets() {
        val raw = "use 🔒TOKEN and 🔒\$FOLDER"
        val marked = AnnotatedString(raw).secretMarks(androidx.compose.ui.graphics.Color.Green)
        assertEquals(raw, marked.text)
        val icons = marked.spanStyles.filter { it.item.fontFamily != null }
        assertEquals(listOf("🔒", "🔒"), icons.map { raw.substring(it.start, it.end) })
        assertTrue(icons.all { it.item.color == androidx.compose.ui.graphics.Color.Green })
    }

    @Test
    fun secretValidationChecksUnicodeBytesAndNames() {
        val item = PastedKey("p", 0, "_TOKEN", "abc", false)
        assertFalse(item.valid)
        item.value = "🐟".repeat(2048)
        assertTrue(item.valid)
        item.value += "a"
        assertFalse(item.valid)
        item.value = "abcd\nef"
        assertFalse(item.valid)
        item.value = "abcd"
        item.name = "x".repeat(129)
        assertFalse(item.valid)
    }
}
