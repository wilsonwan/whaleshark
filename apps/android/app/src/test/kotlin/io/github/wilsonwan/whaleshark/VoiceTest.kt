package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class DictationEngineTest {
    private fun state(vararg cloud: CloudProvider) =
        DictationState("base", emptyList(), false, null, "local", null, cloud.toList())

    @Test
    fun aCloudProviderIsUsedOnlyOnceItHasAKeyAndConsent() {
        val ready = CloudProvider("groq", null, keySet = true, consented = true)
        val keyless = CloudProvider("openai", null, keySet = false, consented = true)
        val unagreed = CloudProvider("xai", null, keySet = true, consented = false)
        val custom = CloudProvider("custom", null, keySet = true, consented = true)
        val all = state(ready, keyless, unagreed, custom)
        assertEquals("groq", dictationEngine("groq", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("openai", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("xai", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("custom", all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine("groq", state(), engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine(null, all, engines = true))
        assertNull(dictationEngine("groq", all, engines = false))
        assertEquals("groq", dictationEngine(FIRST_PROVIDER, all, engines = true))
        assertEquals(LOCAL_ENGINE, dictationEngine(FIRST_PROVIDER, state(), engines = true))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class VoiceSettingsTest {
    @Test
    fun oneChoiceHoldsForEveryComputerAndTheServiceIsKept() {
        val app = RuntimeEnvironment.getApplication()
        val storage = StandardTestDispatcher()
        val voice = VoiceSettings(CoroutineScope(storage), app, storage)
        voice.chooseCloud("groq")
        assertEquals("groq", voice.engine("m1"))
        assertEquals("groq", voice.engine("m2"))
        voice.chooseModel()
        assertEquals(LOCAL_ENGINE, voice.engine("m1"))
        storage.scheduler.advanceUntilIdle()
        val again = VoiceSettings(null, app)
        runBlocking { again.load() }
        assertEquals(DictateWith.MODEL, again.kind)
        assertEquals("groq", again.service)
    }

    @Test
    fun whatAnEarlierVersionKeptForEachComputerHoldsUntilAChoiceAndStaysStored() {
        val app = RuntimeEnvironment.getApplication()
        val stored = app.getSharedPreferences("voice", 0)
        stored
            .edit()
            .putString("engine.m1", "groq")
            .putString("engine.m2", LOCAL_ENGINE)
            .putString("engine.m4", "elsewhere")
            .commit()
        val storage = StandardTestDispatcher()
        val voice = VoiceSettings(CoroutineScope(storage), app, storage)
        val loading = CoroutineScope(storage).launch { voice.load() }
        storage.scheduler.advanceUntilIdle()
        assertTrue(loading.isCompleted)
        assertEquals("groq", voice.engine("m1"))
        assertEquals(LOCAL_ENGINE, voice.engine("m2"))
        assertEquals(LOCAL_ENGINE, voice.engine("m3"))
        voice.chooseModel()
        storage.scheduler.advanceUntilIdle()
        assertEquals(LOCAL_ENGINE, voice.engine("m1"))
        assertEquals("groq", stored.getString("engine.m1", null))
        assertEquals("elsewhere", stored.getString("engine.m4", null))
    }

    @Test
    fun aDesktopAppsChoiceIsUsedAndADictationSaysOnceWhereSpeechGoesNow() = runTest {
        val app = RuntimeEnvironment.getApplication()
        val shared = sharedSettings(backgroundScope)
        val voice = VoiceSettings(null, app, shared = shared)
        val kiln = FakeMachine(backgroundScope)
        kiln.keepsSettings()
        kiln.savedSettings.keep("dictation.cloud/s1", JsonPrimitive(true), 1)
        voice.load()
        shared.follow("kiln", kiln)
        kiln.connect()
        testScheduler.runCurrent()
        assertEquals(FIRST_PROVIDER, voice.engine("s1"))
        assertEquals(LOCAL_ENGINE, voice.engine("s2"))
        assertNull(voice.movedSpeech(LOCAL_ENGINE, "Kiln"))
        suspend fun choose(name: String, value: String, at: Long) {
            kiln.savedSettings.keep(name, JsonPrimitive(value), at)
            kiln.emit(kiln.savedSettings.changed(name))
            testScheduler.runCurrent()
        }
        choose("dictation.service", "groq", 2)
        choose("dictation.with", "cloud", 2)
        assertEquals("groq", voice.engine("s2"))
        assertEquals(
            "Speech now goes to Groq through Kiln, as chosen on another device.",
            voice.movedSpeech("groq", "Kiln"),
        )
        assertNull(voice.movedSpeech("groq", "Kiln"))
        voice.chooseCloud("xai")
        assertNull(voice.movedSpeech("xai", "Kiln"))
        choose("dictation.with", "model", System.currentTimeMillis() + 60_000)
        assertEquals(
            "Speech now goes to Kiln, as chosen on another device.",
            voice.movedSpeech(LOCAL_ENGINE, "Kiln"),
        )
    }

    @Test
    fun aRenamedComputerKeepsItsEngineAlsoBeforeTheLoad() = runTest {
        val app = RuntimeEnvironment.getApplication()
        val stored = app.getSharedPreferences("voice", 0)
        stored.edit().putString("engine.m1", "groq").putString("engine.x", "openai").commit()
        val voice = VoiceSettings(backgroundScope, app)
        voice.rename("m1", "x")
        runBlocking { voice.load() }
        assertEquals(mapOf("x" to "groq"), voice.engines)
        val deadline = System.currentTimeMillis() + 5000
        while ("engine.m1" in stored.all && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertEquals(mapOf("engine.x" to "groq"), stored.all)
        voice.rename("x", "y")
        assertEquals("groq", voice.engine("y"))
        assertEquals(LOCAL_ENGINE, voice.engine("x"))
    }
}

class DictationPageTest : ShellFixture() {
    private fun cloud(vararg ready: String) = buildJsonObject {
        put("provider", "local")
        put("cloudFallback", false)
        put("customAddress", JsonNull)
        putJsonObject("voiceDetection") { put("state", "ready") }
        putJsonArray("providers") {
            for (id in cloudProviders) addJsonObject {
                put("id", id)
                put("model", JsonNull)
                put("keySet", id in ready)
                put("consented", id in ready)
            }
        }
    }

    private fun TestScope.press(tag: String) {
        tag(tag).performScrollTo().performClick()
        flush()
    }

    private fun TestScope.choose(row: String, pick: String) {
        press(row)
        press("$row-$pick")
    }

    @Test
    fun aConnectionOnItsWayIsNotCalledMissing() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.disconnect(MachineState.Connecting(person = false))
        supply(fake)
        openSavedMachine()
        openSettings("dictation")
        compose.onNodeWithText("Connecting…").assertExists()
        fake.disconnect(MachineState.Idle)
        flush()
        compose
            .onNodeWithText("Connect to a server that dictates to choose how it does.")
            .assertExists()
    }

    @Test
    fun oneChoiceIsMadeForEveryComputerAndEachSaysWhatItUses() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = listOf("dictation", "dictation-engines")
        fake.dictation.state = JsonObject(fake.dictation.state + ("cloud" to cloud("groq")))
        fake.connect()
        supply(fake)
        openSavedMachine()
        openSettings("dictation")
        flush()
        tag("dictate-with").assertTextContains("A model on a computer")
        tag("speech-model").assertTextContains("Nano")
        tag("dictates-m").assertDoesNotExist()
        choose("dictate-with", "cloud")
        tag("service").assertTextContains("OpenAI")
        val name = shell.machines.value!!.single().name
        tag("dictates-m")
            .assertTextEquals(
                "OpenAI has no key on $name yet. Until it has one, the model on $name is used."
            )
        tag("cloud-key").assertExists()
        tag("speech-model").assertExists()
        choose("service", "groq")
        tag("dictates-m").assertDoesNotExist()
        tag("speech-model").assertDoesNotExist()
        tag("cloud-key").assertDoesNotExist()
        assertEquals("groq", app.voice.engine("any"))
        choose("dictate-with", "model")
        tag("service").assertDoesNotExist()
        assertEquals(LOCAL_ENGINE, app.voice.engine("any"))
        assertEquals("groq", app.voice.service)
    }

    @Test
    fun aKeyFromReadAloudIsUsedAfterConsentAndASeparateOneCanBeAdded() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = listOf("dictation", "dictation-engines")
        val providers =
            cloud("groq")["providers"]!!.jsonArray.map {
                val entry = it.jsonObject
                if (entry["id"]!!.jsonPrimitive.content != "groq") entry
                else
                    JsonObject(
                        entry +
                            mapOf(
                                "keySharing" to JsonPrimitive("borrowed"),
                                "consented" to JsonPrimitive(false),
                            )
                    )
            }
        val shared = JsonObject(cloud() + ("providers" to JsonArray(providers)))
        fake.dictation.state = JsonObject(fake.dictation.state + ("cloud" to shared))
        fake.connect()
        supply(fake)
        openSavedMachine()
        openSettings("dictation")
        flush()
        choose("dictate-with", "cloud")
        choose("service", "groq")
        val name = shell.machines.value!!.single().name
        tag("dictates-m")
            .assertTextEquals(
                "You have not allowed sending what you dictate to Groq yet. Until you do, the model on $name is used."
            )
        tag("borrowed-key").assertTextEquals("Uses the key from read aloud.")
        tag("cloud-key").assertDoesNotExist()
        tag("cloud-save").assertIsNotEnabled()
        tag("separate-key-add").performScrollTo().performClick()
        flush()
        tag("separate-key").performScrollTo().performTextInput("example")
        flush()
        tag("separate-key-save").performScrollTo().performClick()
        flush()
        val call = fake.calls.last { it.method == "dictation.setKey" }
        assertEquals("groq", call.params.jsonObject["provider"]!!.jsonPrimitive.content)
        assertEquals("example", call.params.jsonObject["key"]!!.jsonPrimitive.content)
    }

    @Test
    fun withoutAServerThatDictatesThePageSaysWhatToDo() {
        openSettings("dictation")
        awaitTag("dictation-settings")
        compose
            .onNodeWithText("Connect to a server that dictates to choose how it does.")
            .assertExists()
    }
}
