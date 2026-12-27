package io.github.wilsonwan.whaleshark

import android.media.AudioFormat
import android.speech.tts.Voice as InstalledVoice
import io.github.wilsonwan.whaleshark.protocol.DictationDownload
import io.github.wilsonwan.whaleshark.protocol.ReadAloudCloud
import io.github.wilsonwan.whaleshark.protocol.ReadAloudModel
import io.github.wilsonwan.whaleshark.protocol.ReadAloudService
import io.github.wilsonwan.whaleshark.protocol.ReadAloudState
import io.github.wilsonwan.whaleshark.protocol.ReadAloudVoice
import io.github.wilsonwan.whaleshark.protocol.ReadingVoice
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.FakeReadAloud
import java.util.Locale
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class ReadAloudVoicesTest {
    private lateinit var fake: FakeMachine
    private lateinit var reads: FakeReadAloud

    private suspend fun TestScope.voice(of: ReadingVoice = ReadingVoice.Model("heart")): Voice {
        fake = FakeMachine(backgroundScope)
        reads = FakeReadAloud(fake)
        fake.connect()
        val sessions =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        testScheduler.runCurrent()
        return ServerVoice(sessions, of)
    }

    private fun asked(method: String) =
        fake.calls.filter { it.method == "readAloud.$method" }.map { it.params.jsonObject }

    private suspend fun failure(work: suspend () -> Unit): String {
        try {
            work()
        } catch (e: ReadingFailed) {
            return e.message
        }
        throw AssertionError("It did not fail")
    }

    @Test
    fun aTextComesPieceByPieceAndEndsByItself() = runTest {
        val said = voice().say("One. Two")
        assertArrayEquals(shortArrayOf(1, 2), said.next()?.samples)
        assertEquals(24_000, said.next()?.rate)
        assertNull(said.next())
        assertTrue(reads.open.isEmpty())
        assertEquals("1", asked("start").single().getValue("speed").jsonPrimitive.content)
        said.close()
        assertTrue(asked("stop").isEmpty())
    }

    @Test
    fun aTextLeftEarlyIsEndedOnTheServer() = runTest {
        val said = voice().say("One. Two")
        said.next()
        said.close()
        assertEquals(1, asked("stop").size)
        assertTrue(reads.open.isEmpty())
    }

    @Test
    fun aThirdTextWaitsUntilTheServerHasRoom() = runTest {
        val voice = voice()
        val first = voice.say("One. Two").also { it.next() }
        voice.say("One. Two").next()
        val third = backgroundScope.async { voice.say("Three. Four").next() }
        testScheduler.runCurrent()
        assertFalse(third.isCompleted)
        assertEquals(2, asked("start").size)
        first.close()
        assertNotNull(third.await())
    }

    @Test
    fun aReadingTheServerEndedGoesOnWhereItWas() = runTest {
        val said = voice().say("One. Two. Three")
        said.next()
        fake.failNext("readAloud.next", "not_found", "gone")
        assertNotNull(said.next())
        assertEquals("Two. Three", asked("start").last().getValue("text").jsonPrimitive.content)
    }

    @Test
    fun aLostConnectionMayComeBack() = runTest {
        val said = voice().say("One. Two. Three")
        said.next()
        fake.drop()
        val next = backgroundScope.async { said.next() }
        testScheduler.advanceTimeBy(5_000)
        assertFalse(next.isCompleted)
        fake.connect()
        assertNotNull(next.await())
        fake.drop()
        assertEquals("Lost the connection to office.", failure { said.next() })
    }

    @Test
    fun aRefusalSaysWhyAndMayBeTriedAgain() = runTest {
        val said = voice().say("One")
        fake.failNext("readAloud.start", "model_missing", "The voice is not downloaded.")
        assertEquals("The voice is not downloaded.", failure { said.next() })
        assertNotNull(said.next())
    }

    @Test
    fun leavingWhileItStartsEndsItOnTheServer() = runTest {
        val voice = voice()
        val gate = fake.hold("readAloud.start")
        val part = SpokenPart("One. Two", voice, backgroundScope)
        val waiting = backgroundScope.launch { part.piece(0) }
        testScheduler.runCurrent()
        waiting.cancel()
        part.close(backgroundScope)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, asked("start").size)
        assertTrue(reads.open.isEmpty())
    }

    @Test
    fun aCloudVoiceIsNamedWithItsServiceAndModel() = runTest {
        voice(ReadingVoice.Cloud("groq", "speech-1", null)).say("One").next()
        val params = asked("start").single()
        assertFalse("voice" in params)
        val cloud = params.getValue("cloud").jsonObject
        assertEquals("groq", cloud.getValue("service").jsonPrimitive.content)
        assertEquals("speech-1", cloud.getValue("model").jsonPrimitive.content)
    }

    private fun installed(name: String, tag: String, online: Boolean = false) =
        InstalledVoice(name, Locale.forLanguageTag(tag), 300, 300, online, emptySet())

    private val voices =
        listOf(
            installed("fr-1", "fr-FR"),
            installed("us-net", "en-US", online = true),
            installed("us-b", "en-US"),
            installed("us-a", "en-US"),
            installed("gb-1", "en-GB"),
        )

    @Test
    fun thePhonesVoicesBeginWithItsLanguage() {
        assertEquals(
            listOf(
                "English (United States) 1",
                "English (United States) 2",
                "English (United States) 3",
                "English (United Kingdom)",
                "French (France)",
            ),
            phoneVoices(voices, Locale.US).map { it.label },
        )
        assertEquals(
            listOf("us-net"),
            phoneVoices(voices, Locale.US).filter { it.online }.map { it.name },
        )
    }

    @Test
    fun aVoiceThatNeedsTheNetworkIsUsedOnlyWhenChosen() {
        assertEquals("us-a", phoneVoice(voices, Locale.US, null))
        assertEquals("us-net", phoneVoice(voices, Locale.US, "us-net"))
        assertEquals("us-a", phoneVoice(voices, Locale.US, "removed"))
        assertNull(phoneVoice(listOf(voices[1]), Locale.US, null))
        assertNull(phoneVoice(emptyList(), Locale.US, null))
    }

    @Test
    fun everyKindOfSampleBecomes16Bits() {
        assertArrayEquals(
            shortArrayOf(1, -1),
            samples(byteArrayOf(1, 0, -1, -1), AudioFormat.ENCODING_PCM_16BIT),
        )
        assertArrayEquals(
            shortArrayOf(-32768, 0),
            samples(byteArrayOf(0, -128), AudioFormat.ENCODING_PCM_8BIT),
        )
        assertArrayEquals(
            shortArrayOf(32767),
            samples(byteArrayOf(0, 0, 0, 64), AudioFormat.ENCODING_PCM_FLOAT),
        )
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class ReadAloudChoiceTest {
    private fun service(id: String, key: Boolean = false, consent: Boolean = false) =
        ReadAloudService(id, key, null, consent, id != "xai", null, "first")

    private val cloud =
        ReadAloudCloud(null, listOf(service("xai"), service("groq", key = true, consent = true)))

    @Test
    fun onlyAReadyVoiceOnTheRequestedServiceCanBeOffered() {
        val model = ReadAloudModel("voice", "Voice", 1, "test", DictationDownload("ready"))
        val state = ReadAloudState(model, listOf(ReadAloudVoice("a", "A", "English")), null, cloud)
        val local = ReadAloudChoice()
        assertNull(state.readingReason(local))
        assertEquals("No voices", state.copy(voices = emptyList()).readingReason(local))
        assertEquals("Failed", state.copy(engineFailure = "Failed").readingReason(local))
        assertEquals(
            "Download Voice",
            state
                .copy(model = model.copy(download = DictationDownload("absent")))
                .readingReason(local),
        )
        val choice = ReadAloudChoice(ReadWith.CLOUD, service = "groq")
        assertEquals("No service model", state.readingReason(choice))
        assertEquals("Service unavailable", state.readingReason(choice.copy(service = "custom")))
        assertEquals("No service key", state.readingReason(choice.copy(service = "xai")))
        assertEquals(
            "Service not allowed",
            state
                .copy(cloud = ReadAloudCloud(null, listOf(service("groq", true))))
                .readingReason(choice),
        )
        assertNull(state.readingReason(choice.copy(models = mapOf("groq" to "speech-2"))))
    }

    @Test
    fun theServiceShownIsTheChosenOneOrTheFirstWithAKey() {
        assertEquals("groq", ReadAloudChoice().shown(cloud)?.id)
        assertEquals("xai", ReadAloudChoice(service = "xai").shown(cloud)?.id)
        assertEquals("groq", ReadAloudChoice(service = "elevenlabs").shown(cloud)?.id)
        assertNull(ReadAloudChoice().shown(ReadAloudCloud(null, emptyList())))
    }

    @Test
    fun aServiceNeedsAKeyConsentAndAModel() {
        val groq = cloud.services.last()
        assertFalse(ReadAloudChoice().ready(groq))
        val chosen = ReadAloudChoice(models = mapOf("groq" to "speech-2"))
        assertTrue(chosen.ready(groq))
        assertFalse(chosen.ready(groq.copy(consented = false)))
        assertFalse(chosen.ready(groq.copy(keySet = false)))
        assertEquals(ReadingVoice.Cloud("groq", "speech-2", null), chosen.voice(groq))
        assertEquals("first", ReadAloudChoice().voice(groq).voice)
    }

    @Test
    fun whatAnEarlierDesktopChoseHoldsUntilAChoiceIsMade() {
        val shared = sharedSettings()
        val settings = ReadAloudSettings(shared = shared)
        shared[Settings.readAloudFrom] = "server-1"
        assertEquals("server-1", settings.choice.modelComputer)
        shared[Settings.readAloudFrom] = "device"
        assertEquals(ReadWith.DEVICE, settings.choice.with)
        shared[Settings.readAloudFrom] = "local"
        assertNull(settings.choice.modelComputer)
        shared[Settings.readAloudFrom] = "server-1"
        settings.choose { copy(with = ReadWith.CLOUD) }
        assertEquals("cloud", shared[Settings.readAloudWith])
        assertEquals("server-1", shared[Settings.readAloudCloudComputer])
        assertEquals("server-1", settings.choice.computer)
        shared[Settings.readAloudCloudComputer] = "session"
        assertNull(settings.choice.computer)
        settings.choose { copy(service = "groq") }
        assertEquals("session", shared[Settings.readAloudCloudComputer])
    }

    @Test
    fun changingServiceLeavesTheModelComputerAndAnUnsetCloudComputerAlone() {
        val shared = sharedSettings()
        val settings = ReadAloudSettings(shared = shared)
        shared[Settings.readAloudWith] = "cloud"
        shared[Settings.readAloudModelComputer] = "session"
        val changes = mutableListOf<String>()
        shared.onChange { changes.add(it) }
        settings.choose { copy(service = "groq") }
        assertEquals(listOf(Settings.readAloudService.name), changes)
    }

    @Test
    fun anotherModelLosesTheVoiceOfTheLast() {
        val settings = ReadAloudSettings()
        settings.chooseModel("groq", "speech-1")
        settings.chooseVoice("groq", "eve")
        settings.chooseModel("groq", "speech-2")
        assertEquals(mapOf("groq" to "speech-2"), settings.choice.models)
        assertTrue(settings.choice.voices.isEmpty())
        settings.chooseModel("xai", "none")
        assertFalse("xai" in settings.choice.models)
    }

    @Test
    fun speedsAreShownAsOnTheDesktop() {
        assertEquals(
            listOf("0.75×", "1×", "1.25×", "1.5×", "1.75×", "2×"),
            readingSpeeds.map(::speedLabel),
        )
    }
}
