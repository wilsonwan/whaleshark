package io.github.wilsonwan.whaleshark

import android.Manifest
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

private const val MODEL_BYTES = 600_000_000L

private fun model(id: String, download: String, received: Int = 0) = buildJsonObject {
    put("id", id)
    put("name", id.replaceFirstChar(Char::uppercase))
    put("languages", if (id == "nano") "English" else "14 languages")
    put("licence", "test")
    put("bytes", MODEL_BYTES)
    put("wordList", true)
    put("liveText", true)
    putJsonObject("download") {
        put("state", download)
        put("received", received)
        put("total", MODEL_BYTES)
        put("code", "failed")
        put("message", "The disk is full")
    }
}

private fun provider(id: String, key: Boolean, consent: Boolean) = buildJsonObject {
    put("id", id)
    put("model", if (id == "custom") null else "whisper")
    put("keySet", key)
    put("consented", consent)
}

private fun JsonObject.with(vararg models: JsonObject, chosen: String = "nano") = changed {
    put("models", JsonArray(models.toList()))
    put("model", chosen)
}

private fun JsonObject.cloud(vararg providers: JsonObject) = changed {
    putJsonObject("cloud") {
        put("provider", "groq")
        put("cloudFallback", true)
        put("customAddress", JsonNull)
        put("providers", JsonArray(providers.toList()))
        putJsonObject("voiceDetection") { put("state", "absent") }
    }
}

private fun FakeMachine.speechFeatures(vararg more: String) {
    features = listOf("dictation", *more)
    for (method in listOf("configure", "setKey", "consent")) answers("dictation.$method") {
        JsonObject(emptyMap())
    }
}

@RunWith(RobolectricTestRunner::class)
class FirstTalkTest {
    private inner class Rig(val scope: TestScope) {
        val fake =
            FakeMachine(
                scope.backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s")),
            )
        val machine =
            MachineSessions(
                fake,
                "desk",
                scope.backgroundScope,
                MutableStateFlow(null),
                ComposerRulesTest.PausableWorker(StandardTestDispatcher(scope.testScheduler)),
                clock = scope.testScheduler.timeSource,
            )
        val voice = VoiceSettings()
        val mic = TestMicrophone()
        val speaker = SilentSpeaker()
        val owner
            get() = checkNotNull(machine.composer)

        val sheet
            get() = machine.dictation.firstTalk

        var begun: Speaker? = null

        fun run() =
            repeat(3) {
                Snapshot.sendApplyNotifications()
                scope.testScheduler.runCurrent()
            }

        suspend fun open(vararg features: String) {
            fake.speechFeatures(*features)
            fake.capabilities("files", "steer")
            machine.dictationEngine = { voice.engine("desk") }
            fake.connect()
            machine.selected.value = "s"
            run()
        }

        fun press() {
            machine.dictation.toggle(owner, checkNotNull(machine.connection), mic) { true }
            run()
        }

        val settings = ReadAloudSettings()
        var phone: String? = null

        fun talk(on: MachineSessions = machine) {
            val output = FakeSpeakers(quick = true)
            machine.speakers = { output }
            val entry =
                MachineEntry(on.machineId, "Office", "sam", listOf(Address("office.example", 22)))
            val computer = Machine(entry, "Office", null, on.project, on, null, null)
            val reading =
                ReadAloud(
                    settings,
                    MutableStateFlow(listOf(computer)),
                    ReadAloudPlayer(scope.backgroundScope, { output }, output.turn) { 1.0 },
                    { {} },
                    {
                        phone = settings.phoneVoice
                        object : Voice {
                            override fun say(text: String) =
                                object : Utterance {
                                    override suspend fun next(): Sound? = null
                                }
                        }
                    },
                    scope.backgroundScope,
                )
            machine.dictation.prepareConversation(
                owner,
                checkNotNull(machine.connection),
                speaker,
                reading,
                { true },
            ) {
                begun = it
            }
            run()
        }

        fun get(key: String? = null) {
            checkNotNull(sheet).get(voice, key)
            run()
        }

        suspend fun changed(state: JsonObject) {
            fake.dictation.state = state
            fake.emit(Event("dictation.changed", state))
            run()
        }

        fun ready(conversation: Boolean = false) = machine.dictation.takeReady(owner, conversation)
    }

    private fun test(block: suspend Rig.() -> Unit) = runTest { Rig(this).block() }

    @Test
    fun theModelForThePersonsLanguagesIsChosenAndDownloadedAndThenItStarts() = test {
        fake.dictation.state =
            fake.dictation.state.with(model("nano", "absent"), model("wide", "absent"))
        fake.answers("dictation.recommend") { buildJsonObject { put("model", "wide") } }
        open(SPEECH_RECOMMENDATION)
        press()
        val asked = fake.params("dictation.recommend").single().getValue("languages").jsonArray
        assertEquals(spokenLanguages(), asked.map { it.jsonPrimitive.content })
        assertEquals("wide", sheet?.model?.id)
        assertTrue(checkNotNull(sheet).recommended)
        assertNull(sheet?.downloading)
        get()
        assertEquals(
            "wide",
            fake.params("dictation.configure").single().getValue("model").jsonPrimitive.content,
        )
        assertEquals(downloadDictation("wide").params, fake.params("dictation.download").single())
        fun state(wide: JsonObject) =
            fake.dictation.state.with(model("nano", "absent"), wide, chosen = "wide")
        changed(state(model("wide", "downloading", 250)))
        assertEquals(Arriving(250, MODEL_BYTES), sheet?.downloading)
        assertFalse(ready())
        changed(state(model("wide", "ready")))
        assertNull(sheet)
        assertTrue(ready())
        assertFalse(ready())
        press()
        assertEquals(1, mic.starts)
    }

    @Test
    fun anOlderServerOffersTheModelItHas() = test {
        fake.dictation.state = fake.dictation.state.with(model("nano", "absent"))
        open()
        press()
        assertEquals("nano", sheet?.model?.id)
        assertEquals(emptyList<CloudProvider>(), sheet?.services)
        assertTrue(fake.params("dictation.recommend").isEmpty())
    }

    @Test
    fun aDownloadThatRunsIsJoinedAndCanBeCancelled() = test {
        val state = fake.dictation.state
        fake.dictation.state = state.with(model("nano", "downloading", 100))
        open()
        press()
        assertEquals(Arriving(100, MODEL_BYTES), sheet?.downloading)
        sheet?.cancel()
        run()
        assertEquals(1, fake.params("dictation.cancelDownload").size)
        assertNull(sheet?.downloading)
        changed(state.with(model("nano", "absent")))
        assertNotNull(sheet)
        assertFalse(ready())
    }

    @Test
    fun aFailedDownloadSaysWhyAndCanBeTriedAgain() = test {
        val state = fake.dictation.state
        fake.dictation.state = state.with(model("nano", "absent"))
        open()
        press()
        fake.failNext("dictation.download", "internal", "No network")
        get()
        assertEquals("No network", sheet?.failure)
        assertNull(sheet?.downloading)
        get()
        assertNull(sheet?.failure)
        changed(state.with(model("nano", "downloading", 1)))
        changed(state.with(model("nano", "failed")))
        assertEquals("The disk is full", sheet?.failure)
        get()
        assertEquals(3, fake.params("dictation.download").size)
        changed(state.with(model("nano", "ready")))
        assertTrue(ready())
    }

    @Test
    fun aClosedSheetNeverStartsAnythingAndItsDownloadGoesOn() = test {
        val state = fake.dictation.state
        fake.dictation.state = state.with(model("nano", "absent"))
        open()
        press()
        get()
        changed(state.with(model("nano", "downloading", 1)))
        machine.dictation.closeFirstTalk(owner)
        changed(state.with(model("nano", "ready")))
        assertFalse(ready())
        assertTrue(fake.params("dictation.cancelDownload").isEmpty())
        assertEquals(0, mic.starts)
    }

    @Test
    fun aComputerThatIsTooSlowForAModelOffersTheCloudFirst() = test {
        val state =
            fake.dictation.state
                .with(model("nano", "absent"))
                .cloud(provider("groq", key = false, consent = false))
        fake.dictation.state = state
        fake.answers("dictation.recommend") { buildJsonObject { put("model", JsonNull) } }
        open(SPEECH_RECOMMENDATION, "dictation-engines")
        press()
        assertTrue(checkNotNull(sheet).cloudFirst)
        assertEquals(DictateWith.CLOUD, sheet?.way)
        assertFalse(checkNotNull(sheet).downloads)
        get("secret")
        assertEquals(
            setDictationKey("groq", "secret").params,
            fake.params("dictation.setKey").single(),
        )
        assertEquals(1, fake.params("dictation.consent").size)
        assertTrue(fake.params("dictation.download").isEmpty())
        assertEquals("groq", voice.engine("desk"))
        assertFalse(ready())
        changed(state.cloud(provider("groq", key = true, consent = true)))
        assertTrue(ready())
    }

    @Test
    fun aKeyThatIsRefusedGivesNoConsentAndKeepsTheChoice() = test {
        fake.dictation.state =
            fake.dictation.state
                .with(model("nano", "absent"))
                .cloud(provider("groq", key = false, consent = false))
        open("dictation-engines")
        press()
        assertEquals(DictateWith.MODEL, sheet?.way)
        sheet?.choose(DictateWith.CLOUD)
        fake.failNext("dictation.setKey", "internal", "Not saved")
        get("secret")
        assertEquals("Not saved", sheet?.failure)
        assertTrue(fake.params("dictation.consent").isEmpty())
        assertEquals(LOCAL_ENGINE, voice.engine("desk"))
    }

    @Test
    fun aConversationGetsItsModelAndItsVoiceInOneStep() = test {
        speaker.speaks = false
        val state = fake.dictation.state
        fake.dictation.state = state.with(model("nano", "absent"))
        open()
        val reading = FakeReadAloud(fake)
        fun voice(download: String) {
            reading.state =
                reading.state.changed {
                    put(
                        "model",
                        reading.state.getValue("model").jsonObject.changed {
                            putJsonObject("download") {
                                put("state", download)
                                put("received", 3_000_000)
                                put("total", 103_000_000)
                            }
                        },
                    )
                }
        }
        voice("absent")
        fake.drop()
        fake.connect()
        run()
        talk()
        assertNull(begun)
        assertTrue(speaker.closed)
        assertEquals(TalkNeeds.BOTH, sheet?.needs)
        get()
        assertEquals(1, fake.params("dictation.download").size)
        assertEquals(1, fake.params("readAloud.download").size)
        changed(state.with(model("nano", "ready")))
        assertNotNull(sheet)
        voice("downloading")
        reading.changed()
        run()
        assertEquals(
            Arriving(MODEL_BYTES + 3_000_000, MODEL_BYTES + 103_000_000),
            sheet?.downloading,
        )
        voice("ready")
        reading.changed()
        run()
        assertFalse(ready())
        assertTrue(ready(conversation = true))
        talk()
        assertTrue(begun is ComputerSpeaker)
    }

    @Test
    fun losingTheSeparateCloudConnectionClosesSetupAndAllowsAnotherTry() = test {
        val remote = Rig(scope)
        remote.fake.dictation.state =
            remote.fake.dictation.state.cloud(provider("groq", true, false))
        remote.open("dictation-engines")
        fake.dictation.state = fake.dictation.state.with(model("nano", "absent"))
        open("dictation-engines")
        voice.chooseCloud("groq")
        remote.machine.dictationEngine = { voice.engine("remote") }
        machine.dictationMachine = { cloud -> if (cloud) remote.machine else machine }
        press()
        assertEquals("groq", sheet?.service?.id)
        remote.fake.drop()
        remote.fake.connect()
        run()
        assertNull(sheet)
        assertTrue(owner.failure.orEmpty().contains("Lost the connection"))
        press()
        get()
        assertEquals(1, remote.fake.params("dictation.consent").size)
    }

    @Test
    fun cloudSetupUsesTheCloudComputerWhenTheFallbackModelIsMissing() = test {
        val other = Rig(scope)
        other.fake.dictation.state =
            other.fake.dictation.state
                .with(model("nano", "absent"))
                .cloud(provider("xai", false, false))
        other.open("dictation-engines")
        other.machine.dictationEngine = { voice.engine("other") }
        fake.dictation.state = fake.dictation.state.cloud(provider("groq", false, false))
        open("dictation-engines")
        voice.chooseCloud("groq")
        machine.dictationMachine = { cloud -> if (cloud) machine else other.machine }
        press()
        assertEquals("groq", sheet?.service?.id)
        get("secret")
        assertEquals(1, fake.params("dictation.setKey").size)
        assertEquals(1, fake.params("dictation.consent").size)
        assertTrue(other.fake.params("dictation.consent").isEmpty())
        changed(fake.dictation.state.cloud(provider("groq", true, true)))
        assertTrue(ready())
        press()
        assertEquals(JsonPrimitive("groq"), fake.params("dictation.begin").single()["engine"])
        machine.dictation.cancel(owner)
    }

    @Test
    fun aCloudServiceWithoutConsentFallsBackToTheChosenModelComputer() = test {
        val other = Rig(scope)
        other.open("dictation-engines")
        fake.dictation.state = fake.dictation.state.cloud(provider("groq", true, false))
        open("dictation-engines")
        voice.chooseCloud("groq")
        machine.dictationMachine = { cloud -> if (cloud) machine else other.machine }
        press()
        assertTrue(fake.params("dictation.begin").isEmpty())
        assertEquals(
            JsonPrimitive("local"),
            other.fake.params("dictation.begin").single()["engine"],
        )
        machine.dictation.cancel(owner)
    }

    @Test
    fun theChosenCloudVoiceSpeaksEvenWhenThePhoneCan() = test {
        FakeReadAloud(fake)
            .cloud(mapOf("keySet" to JsonPrimitive(true), "consented" to JsonPrimitive(true)))
        open(READ_ALOUD)
        settings.choose { copy(with = ReadWith.CLOUD, service = "groq") }
        talk()
        assertTrue(checkNotNull(begun).say("Hello"))
        assertEquals(
            startReading("Hello", ReadingVoice.Cloud("groq", "speech-1", "eve")).params,
            fake.params("readAloud.start").singleOrNull(),
        )
    }

    @Test
    fun theChosenModelSpeaksOnAnotherComputer() = test {
        open()
        val other = FakeMachine(scope.backgroundScope)
        FakeReadAloud(other)
        val kiln =
            MachineSessions(
                other,
                "kiln",
                scope.backgroundScope,
                MutableStateFlow(null),
                machine.worker,
            )
        other.connect()
        settings.choose { copy(with = ReadWith.MODEL, modelComputer = "kiln") }
        settings.chooseModelVoice("michael")
        talk(kiln)
        assertTrue(checkNotNull(begun).say("Hello"))
        assertEquals(
            startReading("Hello", ReadingVoice.Model("michael")).params,
            other.params("readAloud.start").singleOrNull(),
        )
        assertTrue(fake.params("readAloud.subscribe").isEmpty())
    }

    @Test
    fun theChosenPhoneVoiceSpeaks() = test {
        open()
        settings.choose { copy(with = ReadWith.DEVICE) }
        settings.choosePhoneVoice("second")
        talk()
        assertTrue(checkNotNull(begun).say("Hello"))
        assertEquals("second", phone)
    }

    @Test
    fun anUnavailableChoiceDoesNotUseThePhoneInstead() = test {
        open()
        settings.choose { copy(with = ReadWith.MODEL, modelComputer = "away") }
        talk()
        assertNull(begun)
        assertEquals(
            "The chosen computer is not connected. It runs the speech model.",
            owner.failure,
        )
    }

    @Test
    fun aPhoneWithAVoiceOfItsOwnNeedsNoOther() = test {
        open()
        talk()
        assertSame(speaker, begun)
        assertFalse(speaker.closed)
        assertNull(sheet)
    }
}

@RunWith(RobolectricTestRunner::class)
class ComputerSpeakerTest {
    private val output = FakeSpeakers()

    private inner class Lines(val fails: Boolean = false) : Voice {
        var closed = 0

        override fun say(text: String) =
            object : Utterance {
                private var left = 2

                override suspend fun next(): Sound? {
                    if (fails) throw ReadingFailed("No sound")
                    return if (left-- > 0) Sound(ShortArray(2), 24_000) else null
                }

                override suspend fun close() {
                    closed++
                }
            }
    }

    @Test
    fun aLongAnswerIsSpokenInOrderWithinTheComputerLimit() = runTest {
        val fake = FakeMachine(backgroundScope)
        FakeReadAloud(fake)
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "desk",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        testScheduler.runCurrent()
        val speaker = ComputerSpeaker(ServerVoice(machine, ReadingVoice.Model("heart")), output)
        output.quick = true
        val answer = "a".repeat(20_000) + "b"
        assertTrue(speaker.say(answer))
        val parts = fake.params("readAloud.start").map { it.getValue("text").jsonPrimitive.content }
        assertTrue(parts.all { it.length <= ProtocolLimits.MAX_READ_ALOUD_TEXT_LENGTH })
        assertEquals(answer, parts.joinToString(""))
        assertEquals(parts.size, output.played.size)
    }

    @Test
    fun stoppingALongAnswerSkipsTheRemainingParts() = runTest {
        val voice = Lines()
        val speaker = ComputerSpeaker(voice, output)
        val reading = launch { speaker.say("a".repeat(20_001)) }
        testScheduler.runCurrent()
        assertEquals(1, output.played.size)
        speaker.stop()
        reading.join()
        assertEquals(1, voice.closed)
        assertEquals(listOf("play", "flush"), output.said)
    }

    @Test
    fun itReturnsOnceEverythingWasSaid() = runTest {
        val voice = Lines()
        val speaker = ComputerSpeaker(voice, output)
        var said: Boolean? = null
        launch { said = speaker.say("One. Two.") }
        testScheduler.runCurrent()
        assertEquals(1, output.played.size)
        output.next()
        testScheduler.runCurrent()
        assertNull(said)
        output.next()
        testScheduler.runCurrent()
        assertEquals(true, said)
        assertEquals(1, voice.closed)
    }

    @Test
    fun stoppingItOrSayingSomethingElseEndsWhatIsSaid() = runTest {
        val voice = Lines()
        val speaker = ComputerSpeaker(voice, output)
        val said = mutableListOf<Boolean>()
        launch { said += speaker.say("One.") }
        testScheduler.runCurrent()
        launch { said += speaker.say("Two.") }
        testScheduler.runCurrent()
        assertEquals(listOf(true), said)
        assertEquals("flush", output.said[1])
        speaker.stop()
        testScheduler.runCurrent()
        assertEquals(listOf(true, true), said)
        assertEquals(2, voice.closed)
    }

    @Test
    fun aVoiceThatFailsSaysWhy() = runTest {
        val speaker = ComputerSpeaker(Lines(fails = true), output)
        assertFalse(speaker.say("One."))
        assertEquals("No sound", speaker.problem)
    }
}

class FirstTalkSheetTest : ConversationFixture() {
    private val mic = TestMicrophone()

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private suspend fun TestScope.show(
        vararg features: String,
        change: JsonObject.() -> JsonObject = { this },
    ): FakeMachine {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val fake =
            open(0) {
                drop()
                speechFeatures(*features)
                dictation.state = dictation.state.with(model("nano", "absent")).change()
                connect()
            }
        sessions.microphone = mic
        sessions.speaker = ::SilentSpeaker
        await(hasTestTag("dictate"))
        return fake
    }

    private suspend fun TestScope.arrive(fake: FakeMachine, download: String) {
        fake.emit(
            Event(
                "dictation.changed",
                fake.dictation.state.with(model("nano", download, 300_000_000)),
            )
        )
        settle()
        settle()
    }

    @Test
    fun oneButtonDownloadsAndDictationStartsByItself() = runTest {
        val fake = show()
        tag("dictate").performClick()
        settle()
        text("Talk instead of typing").assertExists()
        text("What you say becomes text in the message box. It happens on test.").assertExists()
        text("Recommended · 600 MB · English").assertExists()
        tag("first-talk-cloud").assertDoesNotExist()
        tag("choose-speech-model").assertTextEquals("Choose another local speech model")
        tag("download").assertTextEquals("Download and start").performClick()
        settle()
        arrive(fake, "downloading")
        text("It starts by itself when the download is done.").assertExists()
        text("50% of 600 MB").assertExists()
        assertEquals(0, mic.starts)
        arrive(fake, "ready")
        tag("first-talk").assertDoesNotExist()
        assertEquals(1, mic.starts)
        assertTrue(sessions.dictation.locked(checkNotNull(sessions.composer)))
    }

    @Test
    fun aConversationStartsByItself() = runTest {
        val fake = show()
        tag("talk").performClick()
        settle()
        text("Talk with the agent").assertExists()
        assertNull(sessions.composer?.conversation)
        tag("download").performClick()
        settle()
        arrive(fake, "downloading")
        arrive(fake, "ready")
        assertNotNull(sessions.composer?.conversation)
        tag("conversation-phase").assertTextEquals("Listening")
        assertEquals(1, mic.starts)
    }

    @Test
    fun theCloudAsksForAKeyAndNamesWhatIsAllowed() = runTest {
        val fake =
            show("dictation-engines") {
                cloud(
                    provider("openai", key = false, consent = false),
                    provider("groq", key = true, consent = false),
                )
            }
        tag("dictate").performClick()
        settle()
        tag("first-talk-model").assertIsSelected()
        tag("first-talk-cloud").performClick()
        settle()
        tag("first-talk-key").assertDoesNotExist()
        tag("first-talk-openai").performClick()
        settle()
        tag("first-talk-key").performTextInput("with space")
        tag("download").assertTextEquals("Allow and start").performScrollTo().performClick()
        settle()
        text("Use up to 1,024 plain characters without spaces.").assertExists()
        assertTrue(fake.params("dictation.setKey").isEmpty())
        tag("first-talk-key").performTextReplacement("secret")
        tag("download").performScrollTo().performClick()
        settle()
        assertEquals(
            setDictationKey("openai", "secret").params,
            fake.params("dictation.setKey").single(),
        )
    }
}
