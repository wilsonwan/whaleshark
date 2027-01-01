package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.FakeReadAloud
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ReadAloudPageTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private lateinit var reads: FakeReadAloud

    private val player
        get() = app.readAloud.player

    private suspend fun TestScope.connected(
        able: Boolean = true,
        setUp: FakeReadAloud.() -> Unit = {},
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s")),
                timelines =
                    mapOf(
                        "s" to
                            listOf(
                                answer(1, "The build passed.\n\nTwo tests were slow."),
                                answer(2, "# Done", author = "Other"),
                            )
                    ),
            )
        if (able) reads = FakeReadAloud(fake).apply(setUp)
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
    }

    private fun answer(seq: Int, text: String, author: String = "Agent") = buildJsonObject {
        put("id", "a$seq")
        put("kind", "agent")
        put("seq", seq)
        put("rev", seq)
        put("author", author)
        put("time", 1)
        put("model", JsonNull)
        put("streaming", false)
        put("text", text)
    }

    private fun call(method: String) =
        fake.calls.last { it.method == "readAloud.$method" }.params.jsonObject

    private fun TestScope.press(tag: String) {
        tag(tag).reach().performClick()
        flush()
    }

    private fun TestScope.awaitReading(ready: () -> Boolean) =
        try {
            compose.waitUntil(10_000) {
                testScheduler.runCurrent()
                ready()
            }
        } catch (e: ComposeTimeoutException) {
            throw AssertionError(whatIsGoingOn(), e)
        }

    private fun whatIsGoingOn(): String {
        val tags =
            compose
                .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.TestTag))
                .fetchSemanticsNodes()
                .map { it.config[SemanticsProperties.TestTag] }
        return "The reading of ${player.target} is ${player.phase}, with the failure " +
            "${player.failure}. Asked: ${fake.calls.map { it.method }}. Shown: $tags"
    }

    private fun TestScope.awaitSound() = awaitReading { app.speakers.played.isNotEmpty() }

    private fun shown(matcher: SemanticsMatcher) =
        compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()

    private fun TestScope.openPage() {
        openSettings("read-aloud")
        flush()
    }

    @Test
    fun aConnectionOnItsWayIsNotCalledMissing() = runTest {
        connected()
        fake.disconnect(MachineState.Connecting(person = false))
        openPage()
        tag("voice-unavailable").reach().assertTextEquals("Connecting…")
        fake.disconnect(MachineState.Idle)
        flush()
        tag("voice-unavailable").reach().assertTextEquals("Not connected")
    }

    @Test
    fun theModelIsDownloadedAndItsVoiceChosen() = runTest {
        connected {
            state = JsonObject(state + ("model" to model("absent")))
        }
        openPage()
        tag("read-with").assertTextContains("A model on a computer")
        tag("where-text-goes").assertTextEquals("Text goes to office and no further.")
        compose.onNodeWithText("Kokoro · 98 MB · Apache-2.0\nNot downloaded").assertExists()
        tag("read-sample").reach().assertIsNotEnabled()
        press("model-download")
        call("download")
        reads.state = JsonObject(reads.state + ("model" to reads.model("ready")))
        backgroundScope.launch { reads.changed() }
        flush()
        tag("read-sample").reach().assertIsEnabled()
        press("read-voice")
        press("read-voice-michael")
        assertEquals("michael", app.readAloudSettings.choice.modelVoice)
        press("read-sample")
        assertEquals("michael", call("start").getValue("voice").jsonPrimitive.content)
        awaitSound()
        assertEquals(1, app.speakers.played.size)
        press("read-sample")
        assertNull(player.phase)
    }

    private fun FakeReadAloud.model(download: String) = buildJsonObject {
        for ((key, value) in state.getValue("model").jsonObject) put(key, value)
        putJsonObject("download") { put("state", download) }
    }

    @Test
    fun aCompanyGetsTextOnlyAfterTheQuestionIsAnswered() = runTest {
        connected { cloud() }
        openPage()
        press("read-with")
        press("read-with-cloud")
        press("read-service")
        press("read-service-groq")
        tag("where-text-goes")
            .assertTextEquals(
                "Nothing is read aloud until Groq has a key, is allowed and has a model."
            )
        press("key-add")
        tag("read-key-field").performTextInput("with space")
        press("ask-confirm")
        assertTrue(fake.calls.none { it.method == "readAloud.setKey" })
        tag("read-key-field").performTextInput("example")
        press("ask-confirm")
        assertEquals("example", call("setKey").getValue("key").jsonPrimitive.content)
        compose.onNodeWithText("Send answers to Groq?").assertExists()
        compose
            .onNodeWithText(
                "When you have something read aloud with Groq, office sends the text of the answer to Groq, with the key saved on office. Groq's own terms apply to what it receives, and it may charge you for it. No text is sent until you have something read, play a sample or hold a voice conversation."
            )
            .assertExists()
        press("ask-cancel")
        assertTrue(fake.calls.none { it.method == "readAloud.consent" })
        press("consent-allow")
        press("ask-confirm")
        assertEquals(JsonPrimitive(true), call("consent")["given"])
    }

    @Test
    fun aServiceOffersItsModelsAndVoices() = runTest {
        connected {
            cloud(
                mapOf(
                    "keySet" to JsonPrimitive(true),
                    "consented" to JsonPrimitive(true),
                    "keySharing" to JsonPrimitive("lent"),
                )
            )
        }
        fake.answers("readAloud.cloudModels") {
            buildJsonObject {
                putJsonArray("models") {
                    for (id in listOf("speech-1", "speech-2")) addJsonObject {
                        put("id", id)
                        put("name", id.uppercase())
                    }
                }
            }
        }
        fake.answers("readAloud.cloudVoices") { params ->
            buildJsonObject {
                putJsonArray("voices") {
                    addJsonObject {
                        put("id", params.getValue("model").jsonPrimitive.content + "-ann")
                        put("name", "Ann")
                    }
                }
            }
        }
        openPage()
        press("read-with")
        press("read-with-cloud")
        compose.onNodeWithText("Key saved on office. Dictation uses it too.").assertExists()
        press("cloud-model")
        press("cloud-model-speech-2")
        flush()
        assertEquals("speech-2", app.readAloudSettings.choice.models["groq"])
        assertEquals("speech-2-ann", app.readAloudSettings.choice.voices["groq"])
        press("key-remove")
        compose
            .onNodeWithText(
                "Dictation uses this key too. Without it, neither can use Groq on office."
            )
            .assertExists()
        press("ask-confirm")
        assertEquals("groq", call("removeKey").getValue("service").jsonPrimitive.content)
    }

    @Test
    fun aListThatCannotBeReadLetsTheNameBeTyped() = runTest {
        connected {
            cloud(mapOf("keySet" to JsonPrimitive(true), "consented" to JsonPrimitive(true)))
        }
        fake.failNext("readAloud.cloudModels", "internal", "Groq is busy.")
        fake.answers("readAloud.cloudVoices") {
            buildJsonObject { put("voices", JsonArray(emptyList())) }
        }
        openPage()
        press("read-with")
        press("read-with-cloud")
        compose.onNodeWithText("The list could not be read. You can type the name.").assertExists()
        tag("cloud-voice").reach().performTextReplacement("ann")
        flush()
        compose.onNodeWithText("Save").reach().performClick()
        flush()
        assertEquals("ann", app.readAloudSettings.choice.voices["groq"])
    }

    @Test
    fun anOlderServerSaysWhatToDo() = runTest {
        connected(able = false)
        openPage()
        tag("voice-unavailable")
            .assertTextEquals("The server is too old to read aloud with its voice.")
        tag("read-sample").reach().assertIsNotEnabled()
        press("read-with")
        press("read-with-device")
        tag("where-text-goes").assertTextEquals("Text goes to the voice you choose on this device.")
    }

    @Test
    fun aReadingCanChangeComputerWithoutPlayingAnything() = runTest {
        connected()
        app.readAloudSettings.choose { copy(modelComputer = "away") }
        openSession()
        press("read-aloud")
        awaitReading { shown(hasTestTag("read-computer-use")) }
        assertEquals(
            "The chosen computer is not connected. It runs the speech model.",
            player.failure,
        )
        assertEquals("away", app.readAloudSettings.choice.computer)
        press("read-computer-use")
        assertNull(player.phase)
        assertEquals("m", app.readAloudSettings.choice.computer)
        assertTrue(fake.params("readAloud.start").isEmpty())
    }

    @Test
    fun aMissingReadingKeyCanBeSetUpWithoutOfferingAShortcut() = runTest {
        connected { cloud() }
        app.readAloudSettings.choose {
            copy(with = ReadWith.CLOUD, cloudComputer = "away", service = "groq")
        }
        openPage()
        tag("read-computer-warning").assertTextContains("holds the key", substring = true)
        tag("read-computer-use").assertDoesNotExist()
        press("read-computer")
        tag("read-computer-m").assertTextContains("No service key").assertIsEnabled()
        tag("read-computer-away").assertIsSelected()
        press("read-computer-m")
        tag("key-add").assertExists()
    }

    @Test
    fun aComputerWithoutTheModelCanBeChosenToDownloadIt() = runTest {
        connected { state = JsonObject(state + ("model" to model("absent"))) }
        app.readAloudSettings.choose { copy(modelComputer = "away") }
        openPage()
        tag("read-computer-use").assertDoesNotExist()
        press("read-computer")
        press("read-computer-m")
        press("model-download")
        call("download")
        assertTrue(fake.params("readAloud.start").isEmpty())
    }

    private fun TestScope.openSession() {
        tap("session-s")
        flush()
        awaitTag("read-aloud")
    }

    private fun marked(words: String) =
        SemanticsMatcher("Reading $words") { node ->
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { text ->
                text.text == words &&
                    text.spanStyles.any {
                        it.item.background != androidx.compose.ui.graphics.Color.Unspecified
                    }
            }
        }

    @Test
    fun theParagraphRemainsMarkedThroughPauseAndReturningFromAnotherPage() = runTest {
        connected()
        openSession()
        press("read-aloud")
        awaitSound()
        awaitReading { shown(marked("Done")) }
        press("reading-pause")
        compose.onNode(marked("Done")).assertExists()
        press("reading-pause")
        systemBack()
        flush()
        tag("sessions").assertExists()
        assertEquals(ReadingPhase.PLAYING, player.phase)
        press("reading-words")
        awaitReading { shown(marked("Done")) }
        press("reading-stop")
        compose.onNode(marked("Done")).assertDoesNotExist()
    }

    @Test
    fun theLastAnswerOffersItAndTheBarGoesAlongToOtherPages() = runTest {
        connected()
        openSession()
        press("read-aloud")
        assertEquals("a2", player.target?.item)
        awaitSound()
        assertEquals(1, app.speakers.played.size)
        tag("read-aloud").assertContentDescriptionEquals("Stop reading")
        press("reading-pause")
        assertTrue(app.speakers.paused)
        compose.onNodeWithText("Paused").assertExists()
        press("reading-speed")
        press("speed-1.5")
        assertEquals(1.5, app.speakers.speed, 0.0)
        assertEquals(1.5, app.readAloudSettings.choice.speed, 0.0)
        tag("reading").assertExists()
        press("reading-stop")
        tag("reading").assertDoesNotExist()
        assertTrue(reads.open.isEmpty())
    }

    @Test
    fun anEarlierAnswerIsReadByAScreenReader() = runTest {
        connected()
        openSession()
        val action =
            compose
                .onAllNodes(
                    SemanticsMatcher("can be read aloud") { node ->
                        node.config.getOrNull(SemanticsActions.CustomActions).orEmpty().any {
                            it.label == "Read aloud"
                        }
                    }
                )
                .onFirst()
                .fetchSemanticsNode()
                .config[SemanticsActions.CustomActions]
                .single { it.label == "Read aloud" }
        compose.runOnUiThread { action.action() }
        awaitReading { shown(hasText("1 of 2")) }
        assertEquals("a1", player.target?.item)
        assertEquals(2, player.parts)
        awaitReading { shown(marked("The build passed.")) }
        press("reading-forward")
        awaitReading { shown(marked("Two tests were slow.")) }
        compose.onNode(marked("The build passed.")).assertDoesNotExist()
        compose.onNodeWithText("2 of 2").assertExists()
        press("reading-forward")
        tag("reading").assertDoesNotExist()
    }

    @Test
    fun withoutAVoiceItOpensTheSettings() = runTest {
        connected { state = JsonObject(state + ("model" to model("absent"))) }
        openSession()
        press("read-aloud")
        awaitReading { shown(hasTestTag("read-aloud-settings")) }
        assertNull(player.phase)
    }

    @Test
    fun aFailureStaysUntilItIsDismissed() = runTest {
        connected()
        openSession()
        fake.failNext("readAloud.start", "limit_reached", "Too many readings.")
        press("read-aloud")
        awaitReading { shown(hasText("Too many readings.")) }
        press("reading-retry")
        awaitSound()
        assertEquals(ReadingPhase.PLAYING, player.phase)
        press("reading-stop")
        tag("reading").assertDoesNotExist()
    }
}
