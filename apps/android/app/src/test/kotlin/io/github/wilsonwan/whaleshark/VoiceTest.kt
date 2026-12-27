package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.saved.Settings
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
    fun choosingTheComputerKeepsTheEarlierChoiceForTheOtherWay() {
        val shared = sharedSettings()
        val voice = VoiceSettings(shared = shared)
        shared[Settings.dictationComputer] = "kiln"
        voice.chooseComputer(false, "desk")
        assertEquals("desk", voice.computer(false))
        assertEquals("kiln", voice.computer(true))
        assertEquals("kiln", shared[Settings.dictationComputer])
        voice.chooseCloud("groq")
        voice.chooseComputer(true, SESSION_COMPUTER)
        assertNull(voice.computer(true))
        assertEquals("desk", voice.computer(false))
        assertEquals("groq", voice.engine("office"))
    }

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
        voice.chooseComputer(true, "m2", voice.engine("m1"))
        val state =
            DictationState(
                "base",
                emptyList(),
                false,
                null,
                "local",
                null,
                listOf(
                    CloudProvider("openai", null, true, true),
                    CloudProvider("groq", null, true, true),
                ),
            )
        assertEquals("groq", dictationEngine(voice.engine("m2"), state, true))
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
        choose("dictation.modelComputer", "forge", System.currentTimeMillis() + 70_000)
        assertEquals(
            "Speech now goes to Forge, as chosen on another device.",
            voice.movedSpeech(LOCAL_ENGINE, "Forge"),
        )
        assertNull(voice.movedSpeech(LOCAL_ENGINE, "Forge"))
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

class DictationPageTest : ComputersFixture() {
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

    private fun TestScope.pressRow(tag: String) {
        tag(tag).performScrollTo().performClick()
        flush()
    }

    private fun TestScope.choose(row: String, pick: String) {
        pressRow(row)
        pressRow("$row-$pick")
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
    fun theSheetExplainsOldServersEvenWhenNoneCanDictate() = runTest {
        computers("desk" to listOf(FakeMachine.project()))
        app.voice.chooseModel()
        app.voice.chooseComputer(false, "away")
        openSettings("dictation")
        settle()
        tag("dictation-computer-use").assertDoesNotExist()
        pressRow("dictation-computer")
        tag("dictation-computer-away").assertIsSelected()
        tag("dictation-computer-desk")
            .assertIsNotEnabled()
            .assertTextContains("Update the server for dictation")
    }

    @Test
    fun twoReadyComputersNeedAChoiceAndAnOfflineOneCanReturn() = runTest {
        val machines = pair()
        app.voice.chooseModel()
        app.voice.chooseComputer(false, "away")
        openSettings("dictation")
        settle()
        tag("dictation-computer-use").assertDoesNotExist()
        choose("dictation-computer", "kiln")
        assertEquals("kiln", app.voice.computer(false))
        tag("trial-words").assertTextContains("on kiln", substring = true)
        val kiln = machines.getValue("kiln")
        kiln.disconnect(MachineState.Connecting(person = false))
        settle()
        tag("dictation-computer-warning").assertTextEquals("Connecting to kiln…")
        tag("dictation-computer-connect").assertDoesNotExist()
        kiln.drop()
        settle()
        tag("dictation-computer-warning")
            .assertTextEquals("kiln is not connected. It runs the speech model.")
        tag("dictation-computer-use").assertTextContains("Use desk")
        assertEquals("kiln", app.voice.computer(false))
        kiln.connect()
        settle()
        tag("dictation-computer-warning").assertDoesNotExist()
        tag("dictation-computer-use").assertDoesNotExist()
        choose("dictation-computer", "session")
        assertNull(app.voice.computer(false))
    }

    @Test
    fun onlyTheComputerWithPermissionForTheChosenServiceIsOffered() = runTest {
        val machines = pair()
        val kiln = machines.getValue("kiln")
        kiln.dictation.state = kiln.dictation.state.changed { put("cloud", cloud("groq")) }
        app.voice.chooseModel()
        app.voice.chooseComputer(false, "desk")
        app.voice.chooseCloud("groq")
        app.voice.chooseComputer(true, "away")
        openSettings("dictation")
        settle()
        tag("dictation-computer-warning").assertTextContains("holds the key", substring = true)
        tag("dictation-computer-use").assertTextContains("Use kiln")
        pressRow("dictation-computer")
        tag("dictation-computer-desk").assertTextContains("No service key").assertIsNotEnabled()
        pressRow("dictation-computer-kiln")
        assertEquals("kiln", app.voice.computer(true))
        assertEquals("desk", app.voice.computer(false))
        assertEquals("groq", app.voice.service)
        tag("dictation-computer-warning").assertDoesNotExist()
    }

    @Test
    fun aBusyComputerAndAnOlderServerAreNotShortcuts() = runTest {
        var number = 0
        computers(
            "desk" to listOf(FakeMachine.project()),
            "old" to emptyList(),
            "busy" to emptyList(),
            "kiln" to emptyList(),
            "shed" to emptyList(),
            off = setOf("kiln"),
        ) {
            features += "dictation"
            number++
            if (number != 2) features += "dictation-engines"
            if (number == 3) dictation.state = dictation.state.changed { put("dictating", true) }
            if (number == 5) dictation.state = dictation.state.changed { putJsonArray("models") {} }
        }
        app.voice.chooseModel()
        app.voice.chooseComputer(false, "kiln")
        openSettings("dictation")
        settle()
        tag("dictation-computer-use").assertTextContains("Use desk")
        pressRow("dictation-computer")
        tag("dictation-computer-kiln").assertIsSelected().assertTextContains("Not connected")
        tag("dictation-computer-old")
            .assertIsNotEnabled()
            .assertTextContains("Update the server to choose this computer")
        tag("dictation-computer-busy").assertIsNotEnabled().assertTextContains("Already dictating")
        tag("dictation-computer-shed").assertIsNotEnabled().assertTextContains("No speech model")
    }

    private suspend fun TestScope.pair() =
        computers("desk" to listOf(FakeMachine.project()), "kiln" to emptyList()) {
            features += listOf("dictation", "dictation-engines")
            dictation.state = dictation.state.changed { put("cloud", cloud()) }
        }

    private suspend fun TestScope.sharedDestination(kind: String) {
        val other = FakeMachine(backgroundScope)
        other.keepsSettings()
        other.savedSettings.keep("dictation.with", JsonPrimitive(kind), 5)
        other.savedSettings.keep("dictation.${kind}Computer", JsonPrimitive("kiln"), 6)
        other.connect()
        compose.runOnIdle { app.shared.follow("other", other) }
        settle()
        openSettings("dictation")
        settle()
    }

    @Test
    fun anOlderComputerCannotDictateForDesk() = runTest {
        val kiln = pair().getValue("kiln")
        kiln.drop()
        kiln.features = listOf("dictation")
        kiln.connect()
        sharedDestination("model")
        compose.onNodeWithText("From another device · Update the server on kiln").assertExists()
        tag("try-dictation").assertDoesNotExist()
    }

    @Test
    fun fallingBackToDeskStillNamesTheSourceOfTheCloudChoice() = runTest {
        pair()
        sharedDestination("cloud")
        compose.onNodeWithText("From another device · Using desk").assertExists()
        tag("trial-words").assertTextContains("on desk", substring = true)
    }

    @Test
    fun differentEarlierChoicesAreShownUntilOneIsChosenForAll() = runTest {
        pair()
        val kiln = shell.machines.value!!.single { it.entry.id == "kiln" }
        app.getSharedPreferences("voice", 0)
            .edit()
            .putString("engine.${kiln.computer}", "groq")
            .commit()
        app.voice.load()
        openSettings("speech")
        settle()
        tag("speech-dictation").assertTextContains("Varies by computer")
        app.voice.chooseModel()
        settle()
        tag("speech-dictation").assertTextContains("Model on the session’s computer")
    }

    @Test
    fun theTrialStopsBeingOfferedWhenTheSessionComputerDisconnects() = runTest {
        val machines = pair()
        app.voice.chooseModel()
        openSettings("dictation")
        settle()
        tag("trial-words").assertTextContains("on desk", substring = true)
        machines.getValue("desk").drop()
        settle()
        tag("try-dictation").assertDoesNotExist()
    }

    @Test
    fun theFallbackModelCanBeChangedEvenWhenItsComputerHasCloudAccess() = runTest {
        val kiln = pair().getValue("kiln")
        val model = kiln.dictation.state.getValue("models").jsonArray.first().jsonObject
        kiln.dictation.state =
            kiln.dictation.state.changed {
                put("cloud", cloud("groq"))
                putJsonArray("models") { add(model.changed { put("name", "Kiln model") }) }
            }
        app.voice.chooseCloud("groq")
        app.shared[Settings.dictationModelComputer] = "kiln"
        openSettings("dictation")
        settle()
        tag("dictates-desk").assertTextContains("the model on kiln is used.", substring = true)
        tag("speech-model").assertTextContains("Kiln model")
    }

    @Test
    fun theSettingsNameTheChosenComputer() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = listOf("dictation", "dictation-engines")
        fake.connect()
        supply(fake)
        openSavedMachine()
        app.voice.chooseModel()
        app.shared[Settings.dictationModelComputer] = "m"
        openSettings("dictation")
        flush()
        val name = shell.machines.value!!.single().name
        tag("dictate-with").assertTextContains("Sound goes to $name and no further.")
        app.shared[Settings.dictationCloudComputer] = "m"
        app.voice.chooseCloud("groq")
        flush()
        tag("dictate-with")
            .assertTextContains("Sound goes to $name, and from there to the service.")
        app.shared[Settings.dictationModelComputer] = "away"
        flush()
        tag("fallback-computer-warning")
            .assertTextContains("runs the speech model", substring = true)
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
