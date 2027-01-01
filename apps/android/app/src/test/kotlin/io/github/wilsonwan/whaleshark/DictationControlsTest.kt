package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.Intent
import android.view.View
import android.view.ViewGroup
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityOptionsCompat
import androidx.core.view.children
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

internal fun SemanticsNodeInteraction.pressDictate() = performKeyInput {
    keyDown(Key.CtrlLeft)
    keyDown(Key.ShiftLeft)
    pressKey(Key.D)
    keyUp(Key.ShiftLeft)
    keyUp(Key.CtrlLeft)
}

class DictationControlsTest : ConversationFixture() {
    private val mic = TestMicrophone()
    private val button
        get() = compose.onNodeWithTag("dictate")

    private val permission = Manifest.permission.RECORD_AUDIO

    private suspend fun TestScope.show(
        granted: Boolean = true
    ): io.github.wilsonwan.whaleshark.sessions.FakeMachine {
        val app = shadowOf(compose.activity.application)
        if (granted) app.grantPermissions(permission) else app.denyPermissions(permission)
        val fake =
            open(0) {
                drop()
                features = listOf("dictation")
                connect()
            }
        sessions.microphone = mic
        await(hasTestTag("dictate"))
        return fake
    }

    @Test
    fun noButtonWithoutNegotiation() = runTest {
        val fake = open(0)
        await(hasTestTag("message"))
        button.assertDoesNotExist()
        fake.drop()
        settle()
        button.assertDoesNotExist()
    }

    private val phoneSpeech = TestRecognition()
    private val phoneSettings =
        PhoneSettings(recognition = phoneSpeech).apply { dictateOnPhone(true) }

    private suspend fun TestScope.offlinePhone(
        granted: Boolean = true
    ): io.github.wilsonwan.whaleshark.sessions.FakeMachine {
        val app = shadowOf(compose.activity.application)
        if (granted) app.grantPermissions(permission) else app.denyPermissions(permission)
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phoneSettings) { content() }
        }
        val fake = open(0)
        sessions.microphone = mic
        fake.drop()
        settle()
        await(hasTestTag("dictate"))
        return fake
    }

    @Test
    fun offlinePhoneShortcutsCancelAPendingSendAndKeepTypingAvailable() = runTest {
        val fake = offlinePhone()
        val field = compose.onNodeWithTag("message")
        button.assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        field.performClick()
        field.pressDictate()
        settle()
        val first = phoneSpeech.last
        compose.runOnIdle { first.words.preview("possible words") }
        text("Live text possible words").assertExists()
        compose
            .onNodeWithTag("dictation-status")
            .assertContentDescriptionContains("Listening… 0:00 This phone", substring = true)
        field.performTextInput("typed")
        compose.onNodeWithTag("send").performClick()
        settle()
        assertEquals(1, first.stops)
        compose.onNodeWithTag("send").assertIsNotEnabled()
        field.performKeyInput { pressKey(Key.Escape) }
        settle()
        assertEquals(1, first.releases)
        compose.runOnIdle { first.words.result("late") }
        field.assertIsFocused().assertTextContains("typed")
        compose.onNodeWithTag("live-text").assertDoesNotExist()
        fake.connect()
        settle()
        assertTrue(fake.params("sessions.send").isEmpty())
        assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        assertEquals(0, mic.starts)
    }

    @Test
    fun holdingThePhoneMicrophoneThroughReconnectFinishesAndLeavesAnEditableDraft() = runTest {
        val fake = offlinePhone()
        button.performTouchInput { down(center) }
        settle()
        val first = phoneSpeech.last
        fake.features += "dictation"
        fake.connect()
        settle()
        assertEquals(0, first.releases)
        compose.runOnIdle {
            first.words.finishing()
            first.words.result("Check")
        }
        settle()
        val second = phoneSpeech.last
        assertNotSame(first, second)
        button.assertIsEnabled()
        compose.runOnIdle { second.words.preview("this") }
        text("Live text Check this").assertExists()
        button.performTouchInput {
            advanceEventTime(300)
            up()
        }
        settle()
        assertEquals(1, second.stops)
        compose.runOnIdle { second.words.result("this") }
        settle()
        val field = compose.onNodeWithTag("message")
        field.assertIsFocused().assertTextContains("Check this").performTextInput(" again")
        fake.drop()
        settle()
        button.performClick()
        settle()
        compose.onNodeWithTag("send").performClick()
        settle()
        compose.runOnIdle { phoneSpeech.last.words.result("today") }
        settle()
        field.assertIsFocused()
        assertTrue(checkNotNull(sessions.composer).draft.empty)
        fake.connect()
        settle()
        assertEquals(
            "Check this again today",
            fake.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
        assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        assertEquals(0, mic.starts)
    }

    @Test
    fun cancellingDisablingAndLeavingReleaseThePhoneWithoutRestarting() = runTest {
        offlinePhone()
        for (exit in listOf("cancel", "disabled", "screen", "leave")) {
            button.performClick()
            settle()
            val listening = phoneSpeech.last
            when (exit) {
                "cancel" -> compose.onNodeWithTag("cancel-dictation").performClick()
                "disabled" -> compose.runOnIdle { sessions.dictation.enable(false) }
                "screen" -> compose.activity.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
                "leave" -> compose.runOnIdle { visible.value = false }
            }
            settle()
            assertEquals(exit, 1, listening.releases)
            compose.runOnIdle {
                listening.words.result("late")
                sessions.dictation.enable(true)
                visible.value = true
            }
            settle()
            assertTrue(checkNotNull(sessions.composer).draft.empty)
            assertFalse(sessions.dictation.busy)
        }
        assertEquals(4, phoneSpeech.attempts.size)
    }

    @Test
    fun unavailablePhoneSpeechOffersAnotherChoiceWithoutStartingRemoteDictation() = runTest {
        val fake = offlinePhone()
        fake.features += "dictation"
        fake.connect()
        settle()
        phoneSpeech.installed = false
        button.performClick()
        settle()
        text(NO_RECOGNITION).assertExists()
        compose.onNodeWithTag("change-dictation").assertIsEnabled()
        assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        assertEquals(0, mic.starts)
    }

    @Test fun denialOffersSettingsAndGrantRequiresAnotherPress() = permissionRequest(false)

    @Test
    fun offlinePhoneDenialOffersSettingsAndGrantRequiresAnotherPress() = permissionRequest(true)

    private fun permissionRequest(onPhone: Boolean) = runTest {
        val fake = if (onPhone) offlinePhone(false) else show(false)
        val activity = compose.activity
        var request: Int? = null
        val registry =
            object : ActivityResultRegistryOwner {
                override val activityResultRegistry =
                    object : ActivityResultRegistry() {
                        override fun <I, O> onLaunch(
                            requestCode: Int,
                            contract: ActivityResultContract<I, O>,
                            input: I,
                            options: ActivityOptionsCompat?,
                        ) {
                            assertEquals(permission, input)
                            assertNull(request)
                            request = requestCode
                        }
                    }
            }
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    CompositionLocalProvider(
                        LocalActivityResultRegistryOwner provides registry,
                        LocalPhoneSettings provides
                            if (onPhone) phoneSettings else LocalPhoneSettings.current,
                    ) {
                        val owner = checkNotNull(sessions.composer)
                        Dictate(owner, sessions.connection)
                        if (owner.dictating) CancelDictation(owner)
                        DictationNotes(owner)
                    }
                }
            }
        }
        compose.waitForIdle()
        assertNull(request)
        for (grant in listOf(false, true)) {
            button.performClick()
            compose.waitForIdle()
            button.assertIsNotEnabled().performClick()
            compose.waitForIdle()
            if (grant) shadowOf(activity.application).grantPermissions(permission)
            compose.runOnUiThread {
                assertTrue(
                    registry.activityResultRegistry.dispatchResult(checkNotNull(request), grant)
                )
                request = null
            }
            settle()
            assertEquals(0, mic.starts)
            assertTrue(phoneSpeech.attempts.isEmpty())
            assertTrue(fake.params("dictation.begin").isEmpty())
            if (!grant) {
                text("Whaleshark needs the microphone to dictate.").assertExists()
                compose.onNodeWithTag("microphone-settings").assertIsEnabled()
                compose.onNodeWithTag("dismiss-microphone").performClick()
            }
        }
        button.performClick()
        settle()
        assertEquals(if (onPhone) 0 else 1, mic.starts)
        compose.onNodeWithTag("cancel-dictation").performClick()
        settle()
        if (onPhone) {
            assertEquals(1, phoneSpeech.attempts.single().releases)
            assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        } else {
            assertEquals(1, mic.releases)
            assertEquals(1, fake.params("dictation.cancel").size)
        }
    }

    @Test
    fun aHoldGoesOnWhenTheButtonMovesAwayFromTheFinger() = runTest {
        show()
        button.performTouchInput {
            down(center)
            advanceEventTime(100)
            moveBy(Offset(0f, -height * 3f))
        }
        settle()
        assertEquals(1, mic.starts)
        assertEquals(0, mic.releases)
        button.performTouchInput {
            advanceEventTime(300)
            up()
        }
        settle()
        assertEquals(1, mic.releases)
    }

    @Test
    fun tapAndHoldBoundaryAndAccessibleStop() = runTest {
        val fake = show()
        button.assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        for (duration in listOf(299L, 300L)) {
            button.performTouchInput {
                down(center)
                advanceEventTime(duration)
                up()
            }
            settle()
            if (duration == 299L) {
                assertEquals(1, mic.starts)
                assertEquals(0, mic.releases)
                button.assertContentDescriptionEquals("Finish dictation").performClick()
                settle()
            }
            assertEquals(if (duration == 299L) 1 else 2, mic.starts)
            assertEquals(mic.starts, mic.releases)
            assertEquals(mic.starts, fake.params("dictation.finish").size)
            fake.ended()
            settle()
        }
    }

    @Test
    fun doneLeavesTheTextToCheckAndDismissesOnlyTheCleanupWarning() = runTest {
        val fake = show()
        button.performClick()
        settle()
        fake.speech("preview") {
            put("piece", 0)
            put("committed", "live")
            put("tentative", "?")
        }
        settle()
        text("Live text live?").assertExists()
        compose.onNodeWithTag("send").assertIsEnabled()
        compose.onNodeWithTag("model").assertDoesNotExist()
        compose
            .onNodeWithTag("dictation-status")
            .assertContentDescriptionContains("Listening… 0:00", substring = true)
        button.performClick()
        settle()
        assertEquals(1, mic.releases)
        fake.piece("first")
        fake.piece("revised", revise = true)
        settle()
        compose.onNodeWithTag("live-text").assertDoesNotExist()
        compose.onNodeWithTag("message").assertTextContains("revised")
        assertTrue(fake.params("sessions.send").isEmpty())
        fake.ended(failure = "warning")
        settle()
        compose.onNodeWithTag("dictation-status").assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
        compose.onNodeWithTag("message").assertTextContains("revised")
        compose.onNodeWithTag("send").assertIsEnabled()
        text("warning").assertExists()
        compose.onNodeWithTag("dismiss-clean-up").performClick()
        text("warning").assertDoesNotExist()
    }

    @Test
    fun screenOffNavigationAndActivityStopReleaseWithoutRestart() = runTest {
        val fake = show()
        val scenario = compose.activityRule.scenario
        for (transition in listOf("screen", "navigation", "stop", "rotation")) {
            button.performClick()
            settle()
            assertEquals(mic.releases + 1, mic.starts)
            when (transition) {
                "screen" -> {
                    compose.activity.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
                    compose.waitForIdle()
                }
                "navigation" -> compose.runOnIdle { visible.value = false }
                "stop" -> scenario.moveToState(Lifecycle.State.CREATED)
                "rotation" -> scenario.recreate()
            }
            if (transition == "navigation") compose.waitForIdle()
            assertEquals(transition, mic.starts, mic.releases)
            if (transition == "stop") scenario.moveToState(Lifecycle.State.RESUMED)
            if (transition == "navigation") visible.value = true
            testScheduler.runCurrent()
            fake.ended()
            settle()
            assertEquals(transition, mic.starts, mic.releases)
        }
    }

    private fun awake() = compose.runOnIdle {
        fun View.all(): List<View> =
            listOf(this) + ((this as? ViewGroup)?.children?.flatMap { it.all() } ?: emptySequence())
        compose.activity.window.decorView.all().any { it.keepScreenOn }
    }

    @Test
    fun theScreenStaysOnWhileItListensAndDuringAConversation() = runTest {
        val fake = show()
        sessions.speaker = { SilentSpeaker() }
        assertFalse(awake())
        button.performClick()
        settle()
        assertTrue(awake())
        button.performClick()
        fake.ended()
        settle()
        assertFalse(awake())
        compose.onNodeWithTag("talk").performClick()
        settle()
        assertEquals(2, mic.starts)
        assertTrue(awake())
        compose.onNodeWithTag("conversation-end").performClick()
        settle()
        assertFalse(awake())
    }

    @Test
    fun theScreenMayTurnOffWhenNothingChangesForTooLong() {
        val activity = compose.activity
        compose.runOnUiThread { activity.setContent { KeepAwake(2.seconds) } }
        assertTrue(awake())
        compose.mainClock.advanceTimeBy(3_000)
        assertFalse(awake())
    }

    @Test fun wholeDiffStopsCapture() = covered(false)

    @Test fun wholeDiffPreventsPendingStart() = covered(true)

    private fun covered(pending: Boolean) = runTest {
        val fake = show()
        val gate = if (pending) fake.hold("dictation.subscribe") else null
        val activity = compose.activity
        val lines = List(201) { DiffLine(LineKind.ADDED, "line $it") }
        val file = FileChange(ChangeKind.ADDED, "file", null, false, listOf(Hunk(1, 1, lines)), 0)
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        Dictate(checkNotNull(sessions.composer), checkNotNull(sessions.connection))
                        ConversationDiff(Tool.Edit(listOf(file), 0))
                    }
                }
            }
        }
        button.performClick()
        settle()
        assertEquals(if (pending) 0 else 1, mic.starts)
        compose.onNodeWithTag("show-diff").performScrollTo().performClick()
        await(hasTestTag("full-diff"))
        assertTrue(activity.covers > 0)
        gate?.complete(Unit)
        settle()
        assertEquals(if (pending) 0 else 1, mic.starts)
        assertEquals(mic.starts, mic.releases)
        assertEquals(mic.starts, fake.params("dictation.finish").size)
    }

    @Test
    fun takingTheHeadphonesOffEndsTheConversationBeforeItGoesOnOutLoud() = runTest {
        show()
        val speaker = SilentSpeaker()
        sessions.speaker = { speaker }
        compose.onNodeWithTag("talk").performClick()
        settle()
        compose.onNodeWithTag("conversation-phase").assertExists()
        compose.activity.sendBroadcast(
            Intent(android.media.AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        )
        settle()
        compose.onNodeWithTag("conversation-phase").assertDoesNotExist()
        compose.onNodeWithText(HEADPHONES_LINE).assertExists()
        assertTrue(speaker.closed)
        assertEquals(1, mic.releases)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-mdpi")
    fun typingAndMovingTheCaretDuringRecordingAndFinishingAffectsTheSingleSend() = runTest {
        val fake = show()
        val field = compose.onNodeWithTag("message")
        field.performTextInput("Fix teh header")
        button.performClick()
        settle()
        field.assertIsFocused().assertIsEnabled()
        compose.onNodeWithTag("dictation-status").assertHeightIsAtLeast(28.dp)
        button.assertIsDisplayed().assertWidthIsAtLeast(40.dp)
        compose.onNodeWithTag("cancel-dictation").assertIsDisplayed()
        compose.onNodeWithTag("send").assertIsDisplayed()
        field.performTextInputSelection(TextRange(4, 7))
        field.performTextInput("the")
        field.performTextInputSelection(TextRange(14))
        fake.piece("on mobile")
        settle()
        field.assertTextContains("Fix the header on mobile")
        compose.onNodeWithTag("send").performClick()
        settle()
        field.performTextInput(" today")
        fake.piece("on tablets", revise = true)
        fake.piece("!", 1)
        fake.ended()
        settle()
        assertEquals(
            "Fix the header on tablets today!",
            fake.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
        assertEquals(1, mic.releases)
    }

    @Test
    fun anExistingDraftCanStillTakeSpeechWhileTheAgentWorks() = runTest {
        val fake = show()
        val field = compose.onNodeWithTag("message")
        field.performTextInput("Check")
        fake.change(
            io.github.wilsonwan.whaleshark.sessions.FakeMachine.session("s").sessionData {
                put("state", "working")
            }
        )
        settle()
        button.assertIsEnabled().performClick()
        settle()
        fake.piece("this")
        settle()
        field.assertTextContains("Check this")
        compose.onNodeWithTag("cancel-dictation").performClick()
        settle()
        field.assertTextContains("Check")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun hardwareEscapeCancelsBeforeLeavingTheEditorAndTheSwitchDisablesTheShortcut() = runTest {
        val fake = show()
        val field = compose.onNodeWithTag("message")
        field.performClick()
        field.pressDictate()
        settle()
        fake.piece("wrong name")
        settle()
        field.performTextInputSelection(TextRange(6, 10))
        field.performTextInput("Rae")
        field.performKeyInput { pressKey(Key.Escape) }
        settle()
        field.assertIsFocused().assertTextContains("Rae")
        assertEquals(1, mic.releases)
        assertEquals(1, fake.params("dictation.cancel").size)
        compose.runOnIdle { sessions.dictation.enable(false) }
        settle()
        button.assertDoesNotExist()
        field.pressDictate()
        settle()
        assertEquals(1, mic.starts)
        assertEquals(1, fake.params("dictation.begin").size)
        compose.runOnIdle { sessions.dictation.enable(true) }
        settle()
        button.assertIsEnabled()
    }

    @Test
    fun localCancelShowsOnlyOneTerminalWarning() = runTest {
        val fake = show()
        val field = compose.onNodeWithTag("message")
        field.performTextInput("typed")
        button.performClick()
        settle()
        fake.piece("spoken")
        settle()
        field.assertTextContains("typed spoken")
        compose.onNodeWithTag("cancel-dictation").performClick()
        settle()
        fake.piece("ignored", 1)
        fake.piece("ignored", revise = true)
        fake.ended("cancelled", "warning")
        settle()
        field.assertTextContains("typed")
        text("warning").assertExists()
        compose.onNodeWithTag("dismiss-clean-up").performClick()
        fake.ended("cancelled", "warning")
        settle()
        text("warning").assertDoesNotExist()
        assertEquals(1, mic.releases)
        assertEquals(1, mic.starts)
    }

    @Test
    fun theLevelFollowsHowLoudTheVoiceIs() {
        val levels =
            ShortArray(400) { if (it < 200) 0 else if (it % 2 == 0) 6000 else -6000 }.levels()
        assertEquals(4, levels.size)
        assertEquals(0f, levels.first())
        assertEquals(1f, levels.last(), 0.01f)
        assertTrue(ShortArray(400) { 600 }.levels().all { it > 0.2f && it < 0.5f })
    }

    @Test
    fun theEmptyBoxOffersVoiceAndSendBesideTheMicrophoneWhileItListens() = runTest {
        val fake = show()
        val talk = compose.onNodeWithTag("talk")
        val send = compose.onNodeWithTag("send")
        talk.assertContentDescriptionEquals("Voice conversation").assertIsEnabled()
        val microphone = button.getBoundsInRoot()
        val end = talk.getBoundsInRoot()
        button.performClick()
        settle()
        assertEquals(microphone.left, button.getBoundsInRoot().left)
        assertEquals(end.left, send.getBoundsInRoot().left)
        talk.assertDoesNotExist()
        send.assertContentDescriptionEquals("Send").assertIsEnabled().performClick()
        settle()
        send.assertIsNotEnabled()
        compose.onNodeWithTag("cancel-dictation").assertExists()
        fake.piece("go")
        fake.ended()
        settle()
        assertEquals(
            "go",
            fake.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
    }
}
