package io.github.wilsonwan.whaleshark

import android.os.Bundle
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class TitleConnectionTest : ShellFixture() {
    private val api = buildJsonObject {
        put("kind", "openai")
        put("address", "https://example.org/v1")
        put("model", "swift")
    }

    private suspend fun TestScope.open(
        saved: JsonElement = api,
        key: Boolean = false,
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s"),
                    FakeMachine.settings("titleWriter" to JsonNull, "titleApi" to saved),
                ),
            )
        fake.titleKeySet = key
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        openSettings("new-sessions")
        flush()
        if (saved == JsonNull)
            tag("title-api").assertTextContains("For titles and dictation, instead of an agent")
        tap("title-api")
        tag("api-save").assertIsNotEnabled()
        return fake
    }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun key() {
        tap("api-enter")
        tag("api-key").performTextInput("example-only")
        tag("api-save").assertIsEnabled()
    }

    @Test
    fun checkUsesTheDraftAndSaveWritesTheConnectionBeforeTheSameKey() = runTest {
        val fake = open(JsonNull)
        var matching = 0
        fake.inspectSecret = { if (it == JsonPrimitive("example-only")) matching++ }
        tap("api-fill-Anthropic")
        tag("api-kind-anthropic").assertIsSelected()
        tag("api-model").performTextInput("custom")
        tag("api-save").assertIsNotEnabled()
        key()
        assertTrue(fake.params("settings.update").isEmpty())
        assertTrue(fake.params("titleApi.setKey").isEmpty())
        val gate = fake.hold("titleApi.check")
        tap("api-check")
        flush()
        text("Checking…").assertExists()
        tag("api-save").assertIsNotEnabled()
        gate.complete(Unit)
        flush()
        text("3 models found.").assertExists()
        assertEquals(1, matching)
        tag("api-model").performTextReplacement("mini")
        tag("api-model-swift").assertDoesNotExist()
        tap("api-model-swift-mini")
        tag("api-model").assertTextContains("swift-mini")
        tap("api-save")
        flush()
        flush()
        assertEquals(2, matching)
        val endpoint = buildJsonObject {
            put("kind", "anthropic")
            put("address", "https://api.anthropic.com/v1")
        }
        assertEquals(endpoint, fake.params("titleApi.check").single()["endpoint"])
        assertEquals(
            buildJsonObject { put("titleApi", endpoint.changed { put("model", "swift-mini") }) },
            fake.params("settings.update").single(),
        )
        assertEquals(
            endpoint.changed { put("key", "[redacted]") },
            fake.params("titleApi.setKey").single(),
        )
        assertEquals(
            listOf("titleApi.check", "settings.update", "titleApi.setKey"),
            fake.calls
                .map { it.method }
                .filter { it in setOf("titleApi.check", "settings.update", "titleApi.setKey") },
        )
        tag("api-key").assertDoesNotExist()
        tag("title-api").assertTextContains("Key set", substring = true)
        tag("title-writer").assertTextContains("Each session’s agent").performClick()
        tag("writer-api").assertTextContains("swift-mini").assertIsNotSelected()
    }

    @Test
    fun anAddressChangeWarnsAndLeavesANoticeUntilAnotherKeyIsSaved() = runTest {
        val fake = open(key = true)
        tap("api-fill-Anthropic")
        tap("api-save")
        flush()
        text("Anthropic cannot write titles without a key.").assertExists()
        tag("api-confirm").assertTextContains("Save and delete key")
        assertTrue(fake.params("settings.update").isEmpty())
        tap("api-confirm")
        flush()
        val notice = "Changing the connection deleted the saved key. Add a key to use Anthropic."
        text(notice).assertExists()
        tap("title-api")
        compose
            .onNode(hasText(notice, substring = true) and hasAnyAncestor(isDialog()))
            .assertExists()
        text("Anthropic needs a key.").assertDoesNotExist()
        text("Required for Anthropic.").assertDoesNotExist()
        key()
        tap("api-save")
        flush()
        text(notice).assertDoesNotExist()
        assertTrue(fake.titleKeySet)
        tap("title-api")
        tap("api-remove-key")
        tap("api-check")
        flush()
        assertEquals(JsonNull, fake.params("titleApi.check").single()["key"])
        tap("api-save")
        flush()
        assertFalse(fake.titleKeySet)
        assertEquals(1, fake.params("titleApi.removeKey").size)
    }

    @Test
    fun choosingAModelKeepsTheFooterInPlaceAndLocalKeyGuidanceIsOptional() = runTest {
        open(key = true)
        val footer = tag("api-save").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        tap("api-check")
        flush()
        tag("api-cancel").assertIsDisplayed()
        assertEquals(footer, tag("api-save").assertIsDisplayed().fetchSemanticsNode().boundsInRoot)
        tag("api-model-swift-mini").performScrollTo().performClick()
        assertEquals(footer, tag("api-save").assertIsDisplayed().fetchSemanticsNode().boundsInRoot)
        tag("api-fill-Local").performScrollTo().performClick()
        tap("api-save")
        flush()
        tap("api-confirm")
        flush()
        text("Add it again if your provider needs one.").assertExists()
    }

    @Test
    fun checkedFailuresAreWordedButDoNotRepeatTheKey() = runTest {
        val fake = open(key = true)
        fake.failNext("titleApi.check", "invalid_params", "No models available.")
        tap("api-check")
        flush()
        text("No models available.").assertExists()
        text("Check to list models.").assertDoesNotExist()
        text("Review the address and key").assertExists()
        assertFalse("key" in fake.params("titleApi.check").single())
        key()
        fake.failNext("titleApi.check", "invalid_params", "Rejected example-only.")
        tap("api-check")
        flush()
        text("Could not check the model API.").assertExists()
        text("Rejected").assertDoesNotExist()
        tag("api-save").assertIsEnabled()
        tap("api-undo")
        tag("api-save").assertIsNotEnabled()
        tag("api-model").performTextReplacement("custom/model")
        tap("api-save")
        flush()
        tag("title-api")
            .assertTextContains(
                "custom/model at https://example.org/v1. Key set.",
                substring = true,
            )
    }

    @Test
    fun deletingTheConnectionNeedsConfirmationAndDoesNotChangeTheWriter() = runTest {
        val fake = open(key = true)
        tap("api-delete")
        text("This also deletes its key on office.").assertExists()
        tap("api-back")
        assertTrue(fake.params("settings.update").isEmpty())
        tap("api-delete")
        tap("api-confirm")
        flush()
        assertEquals(
            buildJsonObject { put("titleApi", JsonNull) },
            fake.params("settings.update").single(),
        )
        assertFalse(fake.titleKeySet)
        tag("title-api").assertTextContains("For titles and dictation, instead of an agent")
        tap("title-writer")
        tag("writer-api").assertDoesNotExist()
    }

    @Test
    fun aRefusedConnectionDoesNotSendTheKeyAndARefusedKeyDoesNotUndoTheConnection() = runTest {
        val fake = open()
        tag("api-model").performTextReplacement("new")
        key()
        fake.failNext("settings.update", "invalid_params", "Change refused.")
        tap("api-save")
        flush()
        text("Change refused.").assertExists()
        assertTrue(fake.params("titleApi.setKey").isEmpty())
        fake.failNext("titleApi.setKey", "invalid_params", "Rejected example-only.")
        tap("api-save")
        flush()
        flush()
        text("The connection was saved, but the key was not.").assertExists()
        text("Rejected").assertDoesNotExist()
        tag("api-key").assertDoesNotExist()
        tag("api-save").assertIsNotEnabled()
        tap("api-cancel")
        tag("title-api").assertTextContains("Key not set.", substring = true)
    }

    @Test
    fun anotherEditBeforeTheReplyPreventsSendingTheKey() = runTest {
        val fake = open()
        tag("api-model").performTextReplacement("new")
        key()
        val gate = fake.hold("settings.update")
        tap("api-save")
        flush()
        fake.change(FakeMachine.settings("titleWriter" to JsonNull, "titleApi" to api))
        flush()
        gate.complete(Unit)
        flush()
        text("The connection was saved, but the key was not.").assertExists()
        assertTrue(fake.params("titleApi.setKey").isEmpty())
    }

    @Test
    fun connectionLossDoesNotRetryTheKeyOnAnotherConnection() = runTest {
        val fake = open()
        tag("api-model").performTextReplacement("new")
        key()
        val gate = fake.hold("settings.update")
        tap("api-save")
        flush()
        fake.disconnect(MachineState.Idle)
        flush()
        text("No separate key request was sent.").assertExists()
        fake.connect()
        gate.complete(Unit)
        flush()
        tag("api-save").assertIsNotEnabled()
        assertTrue(fake.params("titleApi.setKey").isEmpty())
    }

    private suspend fun TestScope.switchMachine(): FakeMachine {
        val other =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.settings("titleWriter" to JsonNull, "titleApi" to api)),
            )
        other.connect()
        supply(other)
        val entry = MachineEntry("second", "work", "sam", listOf(Address("work2.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        shell.load()
        flush()
        return other
    }

    @Test
    fun switchingMachinesWhileSavingReportsThePartialSaveAndCancelsTheKeyStep() = runTest {
        val original = open(JsonNull)
        tap("api-fill-Local")
        tag("api-model").performTextInput("swift")
        key()
        val gate = original.hold("settings.update")
        tap("api-save")
        flush()
        assertEquals(1, original.params("settings.update").size)
        tag("api-delete").assertDoesNotExist()
        val other = switchMachine()
        gate.complete(Unit)
        flush()
        tag("api-key").assertDoesNotExist()
        tag("api-save").assertDoesNotExist()
        text("office: The connection was saved, but the key was not.").assertIsDisplayed()
        tap("api-interrupted")
        tap("title-api")
        text("Model by API key on work").assertExists()
        assertTrue(original.params("titleApi.setKey").isEmpty())
        assertTrue(other.params("titleApi.setKey").isEmpty())
    }

    @Test
    fun switchingTheMachineDiscardsTheOpenSheetAndItsKey() = runTest {
        val original = open()
        key()
        val other = switchMachine()
        tag("api-key").assertDoesNotExist()
        tap("title-api")
        text("Model by API key on work").assertExists()
        tap("api-enter")
        tag("api-save").assertIsNotEnabled()
        assertTrue(original.params("titleApi.setKey").isEmpty())
        assertTrue(other.params("titleApi.setKey").isEmpty())
    }

    @Test
    fun aLostKeyReplyReportsOnlyWhatWasConfirmed() = runTest {
        val fake = open()
        tag("api-model").performTextReplacement("new")
        key()
        val gate = fake.hold("titleApi.setKey")
        tap("api-save")
        flush()
        flush()
        assertEquals(1, fake.params("titleApi.setKey").size)
        tag("api-key").assertDoesNotExist()
        fake.disconnect(MachineState.Idle)
        flush()
        gate.complete(Unit)
        text("The connection was saved. Could not confirm the key change.").assertExists()
    }

    @Test
    fun invalidAddressesModelsAndKeysStayOnThePhone() = runTest {
        val fake = open(JsonNull)
        tag("api-address").performTextInput("http://example.org/v1")
        text("Use HTTPS").assertExists()
        tag("api-check").assertIsNotEnabled()
        tap("api-fill-OpenRouter")
        tag("api-address").assertTextContains("https://openrouter.ai/api/v1")
        tag("api-model").performTextInput("not valid")
        tag("api-save").assertIsNotEnabled()
        tag("api-model").performTextReplacement("custom")
        tap("api-enter")
        tag("api-key").performTextInput("two words")
        tap("api-check")
        flush()
        text("Use 1 to 1,024").assertExists()
        tap("api-save")
        flush()
        assertTrue(fake.params("titleApi.check").isEmpty())
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun endpointChangesLeavingAndRestoringCannotCarryTheKeyAcross() = runTest {
        val fake = open()
        key()
        assertTrue(compose.activity.window.attributes.flags and FLAG_SECURE != 0)
        tap("api-kind-anthropic")
        tag("api-key").assertDoesNotExist()
        tag("api-save").assertIsNotEnabled()
        key()
        tag("api-address").performTextReplacement("https://other.example/v1")
        tag("api-key").assertDoesNotExist()
        tag("api-save").assertIsNotEnabled()
        key()
        tap("api-cancel")
        tap("title-api")
        tag("api-save").assertIsNotEnabled()
        key()
        dismissSheet("Model by API key on office")
        tap("title-api")
        key()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        flush()
        tag("api-save").assertIsNotEnabled()
        tag("api-key").performTextInput("example-only")
        val saved = Bundle()
        compose.runOnIdle {
            InstrumentationRegistry.getInstrumentation()
                .callActivityOnSaveInstanceState(compose.activity, saved)
        }
        assertFalse(saved.containsText("example-only"))
        compose.activityRule.scenario.recreate()
        flush()
        tag("api-key").assertDoesNotExist()
        tap("title-api")
        tap("api-enter")
        tag("api-save").assertIsNotEnabled()
        tag("api-key").performTextInput("example-only")
        fake.disconnect(MachineState.Idle)
        flush()
        assertEquals(
            "",
            tag("api-key").fetchSemanticsNode().config[SemanticsProperties.EditableText].text,
        )
        tag("api-save").assertIsNotEnabled()
        assertTrue(fake.params("titleApi.setKey").isEmpty())
    }
}
