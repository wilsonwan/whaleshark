package io.github.wilsonwan.whaleshark

import android.app.NotificationManager
import android.os.Bundle
import android.os.Parcel
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import android.view.inputmethod.BaseInputConnection
import androidx.activity.compose.setContent
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowLog

class SecretSheetTest : ConversationFixture() {
    private val marker = " fabricated-🐋-test-407 "

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun tap(name: String) = tag(name).reach().performClick()

    private val dialog
        get() = ShadowDialog.getLatestDialog().window!!

    private fun find(view: View): SecretField? =
        when (view) {
            is SecretField -> view
            is ViewGroup ->
                (0 until view.childCount).firstNotNullOfOrNull { find(view.getChildAt(it)) }
            else -> null
        }

    private fun field(): SecretField {
        await(hasTestTag("provide-secret"))
        return compose.runOnIdle { checkNotNull(find(dialog.decorView)) }
    }

    private fun enter(): SecretField {
        tap("give-secret")
        val field = field()
        compose.runOnIdle { field.text.append(marker) }
        tap("show-secret")
        tag("provide-secret").assertIsEnabled()
        return field
    }

    private suspend fun TestScope.start(): FakeMachine {
        val machine = open(0) { play("s", Turn.SECRET) }
        await(hasTestTag("give-secret"))
        return machine
    }

    private fun assertClean(machine: FakeMachine) {
        val activity = compose.activity
        assertFalse(marker in machine.params("sessions.answer").toString())
        assertFalse(marker in sessions.timeline.value?.snapshot?.value.toString())
        assertFalse(marker in sessions.composer?.draft?.text.orEmpty())
        assertFalse(marker in sessions.composer?.request?.failure.orEmpty())
        assertFalse(ShadowLog.getLogs().any { marker in it.msg })
        for (notification in
            activity
                .getSystemService(NotificationManager::class.java)
                .activeNotifications) assertFalse(
            marker in notification.notification.extras.toString()
        )
        for (folder in
            listOf(
                activity.filesDir,
                activity.noBackupFilesDir,
                activity.cacheDir,
                activity.dataDir.resolve("shared_prefs"),
            )) for (file in folder.walk().filter { it.isFile }) assertAbsent(file.readBytes())
    }

    private fun assertAbsent(bytes: ByteArray) {
        for (encoding in listOf(Charsets.UTF_8, Charsets.UTF_16LE, Charsets.UTF_16BE)) {
            val needle = marker.toByteArray(encoding)
            assertFalse(
                (0..bytes.size - needle.size).any { offset ->
                    needle.indices.all { bytes[offset + it] == needle[it] }
                }
            )
        }
    }

    private fun assertErased(field: SecretField) {
        compose.runOnIdle {
            assertTrue(field.text.isEmpty())
            assertFalse(field.visible)
            assertFalse(field.valid)
            assertEquals(-1, BaseInputConnection.getComposingSpanStart(field.text))
            field.onTextContextMenuItem(android.R.id.undo)
            assertTrue(field.text.isEmpty())
        }
    }

    @Test
    fun aPrivateKeyGoesToTheNamedProgramAndLeavesOneLine() = runTest {
        val machine = open(0) { askMcpKey("s") }
        await(hasText("Save NOTES_KEY for notes?"))
        text("The agent gets the value. This app does not keep it.").assertDoesNotExist()
        tap("give-secret")
        val field = field()
        compose
            .onNode(
                hasText("The notes-reader program receives NOTES_KEY for this folder.") and
                    hasAnyAncestor(isDialog())
            )
            .assertExists()
        tag("provide-secret").assertTextContains("Save key").assertIsNotEnabled()
        compose.runOnIdle { field.text.append("abc") }
        tag("provide-secret").assertIsNotEnabled()
        compose.runOnIdle { field.text.append("\u0001more") }
        tag("provide-secret").assertIsNotEnabled()
        compose.runOnIdle { field.setText(marker) }
        assertFalse(field.visible)
        tap("show-secret")
        assertTrue(field.visible)
        var received = false
        machine.inspectSecret = { received = it == JsonPrimitive(marker) }
        tap("provide-secret")
        settle()
        assertTrue(received)
        assertErased(field)
        await(hasText("Saved privately · NOTES_KEY"))
        assertClean(machine)
    }

    @Test
    fun decliningAMcpKeyErasesTheFieldAndSendsNull() = runTest {
        val machine = open(0) { askMcpKey("s") }
        await(hasTestTag("give-secret"))
        val field = enter()
        var declined = false
        machine.inspectSecret = { declined = it == JsonNull }
        tap("decline-key")
        settle()
        assertTrue(declined)
        assertErased(field)
        await(hasText("Declined · NOTES_KEY"))
        assertClean(machine)
    }

    @Test
    fun protectedSheetIsExcludedFromState() = runTest {
        val machine = start()
        compose.onNode(hasStateDescription("Needs you: Secret")).assertExists()
        text("Fake agent needs a secret")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        text("The agent gets the value. This app does not keep it.").assertExists()
        tag("give-secret").assertIsNotFocused()
        tag("decline-secret").assertIsNotFocused()
        val field = enter()
        for (word in listOf("Fake agent", "Demo", "Registry token", "Read a package")) compose
            .onNode(hasText(word) and hasAnyAncestor(isDialog()))
            .assertExists()
        val activity = compose.activity
        val state = Bundle()
        compose.runOnIdle {
            for (window in listOf(activity.window, dialog)) assertEquals(
                FLAG_SECURE,
                window.attributes.flags and FLAG_SECURE,
            )
            assertEquals(
                View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS,
                dialog.decorView.importantForAutofill,
            )
            assertEquals(
                View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS,
                dialog.decorView.importantForContentCapture,
            )
            assertFalse(field.isSaveEnabled)
            assertTrue(field.visible)
            InstrumentationRegistry.getInstrumentation()
                .callActivityOnSaveInstanceState(activity, state)
        }
        val parcel = Parcel.obtain()
        try {
            state.putString("probe", "positive-control")
            parcel.writeBundle(state)
            val bytes = parcel.marshall()
            assertTrue(
                "positive-control" in bytes.decodeToString() + bytes.toString(Charsets.UTF_16LE)
            )
            assertAbsent(bytes)
        } finally {
            parcel.recycle()
        }
        assertClean(machine)
    }

    @Test
    fun cancellationAndDisposalEraseAndRestoreThePreviousFlag() = runTest {
        val machine = start()
        val activity = compose.activity
        val field = enter()
        tap("cancel-secret")
        assertErased(field)
        assertEquals(0, activity.window.attributes.flags and FLAG_SECURE)
        compose.runOnIdle { activity.window.addFlags(FLAG_SECURE) }
        val reopened = enter()
        compose.runOnIdle { visible.value = false }
        assertErased(reopened)
        assertEquals(FLAG_SECURE, activity.window.attributes.flags and FLAG_SECURE)
        assertTrue(machine.params("sessions.answer").isEmpty())
        assertClean(machine)
    }

    @Test
    fun pauseMasksAndRecreationReopensOnlyAnEmptyField() = runTest {
        val machine = start()
        val original = enter()
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        assertFalse(original.visible)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        assertTrue(original.text.toString() == marker)
        recreate(machine)
        assertErased(original)
        assertErased(field())
        tag("provide-secret").assertIsNotEnabled()
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    private fun recreate(machine: FakeMachine) {
        compose.activityRule.scenario.recreate()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    ConversationDetails(
                        machine.directory.snapshot.collectAsState().value,
                        "s",
                        "test",
                        true,
                        {},
                        sessions,
                    )
                }
            }
        }
    }

    @Test
    fun freshProcessStateWithTheSameSummaryRestoresOnlyThePanel() = runTest {
        val machine = start()
        val field = enter()
        val summary = sessions.composer!!.request!!.summary
        sessions.cancel()
        compose.activityRule.scenario.recreate()
        val next = start()
        assertErased(field)
        assertEquals(summary, sessions.composer!!.request!!.summary)
        tag("provide-secret").assertDoesNotExist()
        assertTrue(machine.params("sessions.answer").isEmpty())
        assertTrue(next.params("sessions.answer").isEmpty())
    }

    @Test
    fun rotationWhileWaitingKeepsOnlyProgressAndCannotSubmitAgain() = runTest {
        val machine = start()
        val field = enter()
        machine.failNext("sessions.answer", "invalid_params", marker)
        val gate = machine.hold("sessions.answer")
        compose.runOnIdle {
            field.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_DONE)
        }
        settle()
        assertErased(field)
        recreate(machine)
        val empty = field()
        assertErased(empty)
        assertFalse(empty.isEnabled)
        tag("provide-secret").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        text("The answer could not be sent.").assertExists()
        assertTrue(empty.isEnabled)
        assertEquals(1, machine.params("sessions.answer").size)
        assertClean(machine)
    }

    @Test
    fun oneAnswerClearsBeforeARefusalAndDecliningLeavesOnlyAnOutcome() = runTest {
        val machine = start()
        val field = enter()
        var observed = false
        machine.inspectSecret = { observed = it == JsonPrimitive(marker) }
        machine.failNext("sessions.answer", marker, marker)
        val gate = machine.hold("sessions.answer")
        val submit =
            tag("provide-secret").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle {
            assertTrue(submit())
            assertTrue(submit())
        }
        settle()
        assertTrue(observed)
        assertErased(field)
        assertFalse(field.isEnabled)
        tag("provide-secret").assertIsNotEnabled()
        assertEquals(1, machine.params("sessions.answer").size)
        gate.complete(Unit)
        settle()
        text("The answer could not be sent.").assertExists()
        assertErased(field)
        assertClean(machine)
        tap("cancel-secret")
        machine.inspectSecret = { observed = it == JsonNull }
        observed = false
        tap("decline-secret")
        settle()
        assertTrue(observed)
        await(hasText("Declined · Registry token"))
        assertClean(machine)
    }

    @Test
    fun staleSubmissionIsDiscardedBeforeTheWorkerRuns() = runTest {
        val machine = start()
        for (replace in listOf(false, true)) {
            val field = enter()
            tap("provide-secret")
            if (replace) {
                machine.drop()
                machine.connect()
            } else tap("cancel-secret")
            settle()
            assertErased(field)
            assertTrue(machine.params("sessions.answer").isEmpty())
        }
        val current = field()
        compose.runOnIdle { current.text.append(marker) }
        tap("provide-secret")
        machine.change(FakeMachine.session("s"))
        settle()
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun lostRefusalNeedsFreshInputAndClosureDuringSendWins() = runTest {
        val machine = start()
        val field = enter()
        machine.failNext("sessions.answer", "internal", marker)
        val gate = machine.hold("sessions.answer")
        tap("provide-secret")
        settle()
        machine.drop()
        settle()
        assertErased(field)
        text("The connection was lost before the answer was confirmed.").assertExists()
        tag("provide-secret").assertIsNotEnabled()
        machine.connect()
        gate.complete(Unit)
        settle()
        tag("provide-secret").assertIsNotEnabled()
        assertEquals(1, machine.params("sessions.answer").size)
        compose.runOnIdle { field.text.append(marker) }
        val held = machine.hold("sessions.answer")
        tap("provide-secret")
        settle()
        await(hasText("Provided · Registry token"))
        tag("provide-secret").assertDoesNotExist()
        text(ENDED_REQUEST).assertDoesNotExist()
        machine.drop()
        held.complete(Unit)
        machine.connect()
        settle()
        assertEquals(2, machine.params("sessions.answer").size)
        assertClean(machine)
    }

    @Test
    fun stopClosesTheWindowEvenBeforeTheDirectoryMovesOn() = runTest {
        val machine = start()
        val field = enter()
        machine.holdDirectory = true
        sessions.actions.stop("s")
        settle()
        assertErased(field)
        tag("provide-secret").assertDoesNotExist()
        tag("give-secret").assertDoesNotExist()
        text(ENDED_REQUEST)
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        await(hasText("Cancelled · Registry token"))
        machine.flushDirectory()
        settle()
        assertTrue(machine.params("sessions.answer").isEmpty())
        assertClean(machine)
    }

    @Test
    fun directoryClosureAloneErasesAndReportsAnEndedRequest() = runTest {
        val machine = start()
        val field = enter()
        machine.change(FakeMachine.session("s"))
        settle()
        assertErased(field)
        tag("provide-secret").assertDoesNotExist()
        text(ENDED_REQUEST).assertExists()
        machine.play("s", Turn.SECRET)
        settle()
        text(ENDED_REQUEST).assertDoesNotExist()
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun oldestRequestWinsAndClosedRepliesSuppressBothControls() = runTest {
        val machine =
            open(0) {
                play("s", Turn.APPROVAL)
                play("s", Turn.SECRET)
            }
        await(hasTestTag("choice-0"))
        tag("give-secret").assertDoesNotExist()
        tap("choice-0")
        settle()
        enter()
        machine.failNext("sessions.answer", "not_found", marker)
        tap("provide-secret")
        settle()
        text(ENDED_REQUEST).assertExists()
        tag("give-secret").assertDoesNotExist()
        tag("decline-secret").assertDoesNotExist()
        tag("provide-secret").assertDoesNotExist()
        assertClean(machine)
    }

    @Test
    fun lateKeyboardEditsCannotRefillABusyField() = runTest {
        val machine = start()
        val field = enter()
        val keyboard = compose.runOnIdle {
            checkNotNull(field.onCreateInputConnection(android.view.inputmethod.EditorInfo()))
        }
        machine.failNext("sessions.answer", "internal", "test refusal")
        val gate = machine.hold("sessions.answer")
        tap("provide-secret")
        settle()
        assertFalse(field.isEnabled)
        compose.runOnIdle { keyboard.commitText("late input", 1) }
        assertErased(field)
        gate.complete(Unit)
        settle()
        tag("provide-secret").assertIsNotEnabled()
        assertEquals(1, machine.params("sessions.answer").size)
    }

    @Test
    fun discardedFieldsIgnoreEditsThroughAnExistingKeyboardConnection() = runTest {
        val machine = start()
        val field = enter()
        val keyboard = compose.runOnIdle {
            checkNotNull(field.onCreateInputConnection(android.view.inputmethod.EditorInfo()))
        }
        tap("cancel-secret")
        compose.runOnIdle { keyboard.commitText("later input", 1) }
        assertErased(field)
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun maximumLengthSecretReachesIdleAndCanBeProvided() = runTest {
        val machine = start()
        tap("give-secret")
        val field = field()
        val maximum = "x".repeat(ProtocolLimits.MAX_SECRET_BYTES)
        var matched = false
        machine.inspectSecret = { matched = it == JsonPrimitive(maximum) }
        compose.runOnIdle {
            assertTrue(field.requestFocus())
            val keyboard =
                checkNotNull(field.onCreateInputConnection(android.view.inputmethod.EditorInfo()))
            keyboard.commitText(maximum, 1)
        }
        tag("provide-secret").assertIsEnabled()
        tap("show-secret")
        tap("provide-secret")
        settle()
        assertTrue(matched)
        assertErased(field)
        await(hasText("Provided · Registry token"))
    }
}
