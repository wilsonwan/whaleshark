package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.DictationDownload
import io.github.wilsonwan.whaleshark.protocol.DictationModel
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ListedAddress
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.ModelMeasures
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class SpeechModelsTest {
    private fun model(
        id: String,
        wordErrors: Double,
        speed: Double,
        languages: String = "English",
    ) =
        DictationModel(
            id,
            id,
            503_000_000,
            languages,
            DictationDownload("ready"),
            measured = ModelMeasures(wordErrors, speed, speed * 10),
        )

    private fun String.plain() = replace('\u00A0', ' ')

    @Test
    fun aModelTellsItsFactsInOneLine() {
        val model = model("a", 4.0, 25.0, "14 languages")
        assertEquals(
            "96% of words · 30 s in 1.2 s · 503 MB · 14 languages",
            model.facts(false).plain(),
        )
        assertEquals(
            "96% of words · 30 s in 0.1 s · 503 MB · 14 languages",
            model.facts(true).plain(),
        )
        assertEquals("503 MB · 14 languages", model.copy(measured = null).facts(false).plain())
    }

    @Test
    fun theBestAreMarkedAndTheOneThatIsGoodAtBothComesFirst() {
        val slow = model("slow", 3.0, 2.0)
        val both = model("both", 3.5, 25.0)
        val fast = model("fast", 6.0, 30.0)
        val unknown = model("unknown", 1.0, 1.0).copy(measured = null)
        val all = listOf(unknown, slow, fast, both)
        assertEquals(
            mapOf("slow" to "Most accurate", "fast" to "Fastest"),
            modelMarks(all, onGpu = false),
        )
        assertEquals(
            listOf("both", "slow", "fast", "unknown"),
            suggestedModels(all, onGpu = false).map { it.id },
        )
        assertEquals(emptyMap<String, String>(), modelMarks(listOf(unknown), onGpu = false))
    }

    @Test
    fun piecesAreJoinedAsWords() {
        assertEquals("Hello, world. Bye", joinPieces(listOf("Hello", ", world", " ", ".", "Bye ")))
    }
}

class VoicePagesTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private val microphone = TestMicrophone()

    private suspend fun TestScope.open(
        page: String,
        state: JsonObject? = null,
        writer: JsonObject? = null,
        options: Boolean = true,
    ) {
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        fake =
            FakeMachine(
                backgroundScope,
                listOfNotNull(
                    FakeMachine.project(),
                    writer?.let { FakeMachine.settings("dictationWriter" to it) },
                ),
            )
        fake.features =
            listOf("dictation", "dictation-engines", "checked-word-edits") +
                if (options) listOf("dictation-options") else emptyList()
        if (writer != null)
            fake.features = fake.features + listOf("dictation-corrections", "short-text-writers")
        if (state != null) fake.dictation.state = JsonObject(fake.dictation.state + state)
        fake.answers("dictation.wordList") { params ->
            JsonObject(params + mapOf("terms" to JsonArray(terms), "limit" to JsonPrimitive(500)))
        }
        for (method in listOf("addTerm", "updateTerm")) fake.answers("dictation.$method") {
            term("new", "Minke")
        }
        for (method in listOf("removeTerm", "deleteModel", "configure", "unload")) fake.answers(
            "dictation.$method"
        ) {
            JsonObject(emptyMap())
        }
        fake.connect()
        supply(fake)
        openSavedMachine()
        shell.machines.value!!.single().sessions!!.microphone = microphone
        openSettings(page)
        flush()
    }

    @Test
    fun thisPhoneWorksWithNoComputersAndKeepsBothRemoteDestinations() = runTest {
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        app.recognition.installed = true
        app.voice.chooseComputer(false, "desk")
        app.voice.chooseCloud("groq")
        app.voice.chooseComputer(true, "studio")
        openSettings("dictation")
        flush()
        press("dictate-with")
        press("dictate-with-phone")
        tag("dictate-with").assertTextContains("This phone")
        tag("phone-recognition").assertTextEquals(app.recognition.readiness)
        tag("service").assertDoesNotExist()
        tag("dictation-computer").assertDoesNotExist()
        tag("fallback-computer").assertDoesNotExist()
        tag("speech-model").assertDoesNotExist()
        tag("try-dictation").assertDoesNotExist()
        assertEquals("cloud", app.shared[Settings.dictationWith])
        assertEquals("groq", app.shared[Settings.dictationService])
        assertEquals("desk", app.voice.computer(false))
        assertEquals("studio", app.voice.computer(true))
        systemBack()
        flush()
        tag("speech-dictation").assertTextContains("This phone").performClick()
        flush()
        press("dictate-with")
        press("dictate-with-cloud")
        assertFalse(app.phone.dictateOnPhone)
        tag("service").assertTextContains("Groq")
        assertEquals("studio", app.voice.computer(true))
        press("dictate-with")
        press("dictate-with-phone")
        press("dictate-with")
        press("dictate-with-model")
        assertEquals("desk", app.voice.computer(false))
        assertEquals("groq", app.voice.service)
        assertFalse(app.phone.dictateOnPhone)
    }

    @Test
    fun phoneRecognitionCanBeUnavailableWithoutHidingTheChoice() = runTest {
        app.phone.dictateOnPhone(true)
        openSettings("dictation")
        flush()
        tag("phone-recognition").assertTextEquals(NO_RECOGNITION)
        tag("dictate-with").assertTextContains("This phone")
        press("dictate-with")
        tag("dictate-with-phone").assertIsSelected()
        press("dictate-with-model")
        tag("phone-recognition").assertDoesNotExist()
        assertFalse(app.phone.dictateOnPhone)
    }

    @Test
    fun checkingThePhoneDoesNotAskAConnectedComputerToDictate() = runTest {
        app.recognition.installed = true
        app.recognition.readiness = "The phone’s speech language is not installed for offline use."
        app.phone.dictateOnPhone(true)
        open("dictation")
        tag("phone-recognition").assertTextEquals(app.recognition.readiness)
        tag("try-dictation").assertDoesNotExist()
        tag("clean-up-m").assertDoesNotExist()
        assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        assertTrue(app.recognition.attempts.isEmpty())
    }

    @Test
    fun phoneSettingsOfferTheMicrophoneBeforeListening() = runTest {
        shadowOf(app).denyPermissions(android.Manifest.permission.RECORD_AUDIO)
        app.recognition.installed = true
        app.phone.dictateOnPhone(true)
        openSettings("dictation")
        flush()
        tag("allow-microphone").assertIsEnabled().performClick()
        awaitPermission(android.Manifest.permission.RECORD_AUDIO)
        assertTrue(app.recognition.attempts.isEmpty())
    }

    @Config(
        qualifiers = "w400dp-h900dp-notnight-mdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    @Test
    fun missingComputer() = runTest {
        open("dictation")
        app.voice.chooseModel()
        val kiln = "22222222-2222-4222-8222-222222222222"
        app.shared.computers.saw(
            ListedComputer(
                kiln,
                "Kiln",
                user = "sam",
                addresses = listOf(ListedAddress("kiln.example", 22)),
                hostKeys = emptyList(),
            )
        )
        app.shared[Settings.dictationModelComputer] = kiln
        flush()
        tag("dictation-computer-warning")
            .assertTextEquals("Kiln is not connected. It runs the speech model.")
        tag("dictation-computer-use").assertTextContains("Use office")
        assertEquals(kiln, app.voice.computer(false))
        assertEquals(0, microphone.starts)
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        java.io.File("build/dictation.png").outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        systemBack()
        flush()
        tag("speech-dictation").assertTextContains("Model on Kiln").performClick()
        flush()
        press("dictation-computer-connect")
        tag("save").assertExists()
    }

    @Test
    fun aChoiceWithoutANameCanBeReplacedWithoutRecording() = runTest {
        open("dictation")
        app.voice.chooseModel()
        app.voice.chooseComputer(false, "away")
        flush()
        tag("dictation-computer-connect").assertTextContains("Open Connections")
        tag("dictation-computer-explanation").assertDoesNotExist()
        press("dictation-computer-help")
        tag("dictation-computer-explanation").assertExists()
        press("dictation-computer-use")
        assertEquals("m", app.voice.computer(false))
        tag("dictation-computer-warning").assertDoesNotExist()
        assertEquals(0, microphone.starts)
        press("try-dictation")
        assertEquals(1, microphone.starts)
    }

    private var terms = emptyList<JsonObject>()

    @Test
    fun disclosureNamesTheSelectedWriterAndTheNearbyText() = runTest {
        open(
            "dictation",
            buildJsonObject {
                put("cleanUpInstructions", "")
                put("correctionPhrase", "instead")
            },
            buildJsonObject {
                put("api", true)
                put("model", "swift")
            },
        )
        compose
            .onNodeWithText(
                "swift. This writer receives dictated text and nearby draft text, never audio, and may charge for usage.",
                substring = true,
            )
            .assertExists()
        compose.onNode(isToggleable() and hasText("Clean-up by model")).assertIsOff()
    }

    @Test
    fun olderServersKeepTheSwitchAndTheirOriginalScope() = runTest {
        open("dictation")
        compose
            .onNodeWithText(
                "Follows Written by · Session agent. This writer receives dictated text, never audio",
                substring = true,
            )
            .assertExists()
        compose.onNodeWithText("Correction phrase").assertDoesNotExist()
    }

    private fun term(id: String, term: String, vararg heardAs: String) = buildJsonObject {
        put("id", id)
        put("term", term)
        putJsonArray("heardAs") { for (heard in heardAs) add(heard) }
        put("updated", 1)
    }

    private fun TestScope.press(tag: String) {
        tag(tag).performScrollTo().performClick()
        flush()
    }

    private fun TestScope.listed(vararg entries: JsonObject) {
        terms = entries.toList()
        val event = Event("dictation.wordListChanged", buildJsonObject { put("project", JsonNull) })
        backgroundScope.launch { fake.emit(event) }
        flush()
    }

    private fun model(id: String, download: String, wordErrors: Double) = buildJsonObject {
        put("id", id)
        put("name", id.replaceFirstChar(Char::uppercase))
        put("languages", "14 languages")
        put("licence", "test")
        put("bytes", 503_000_000)
        put("wordList", true)
        put("liveText", true)
        putJsonObject("download") { put("state", download) }
        putJsonObject("measured") {
            put("wordErrors", wordErrors)
            put("cpuSpeed", 25)
            put("gpuSpeed", 250)
        }
    }

    private fun models(vararg models: JsonObject) =
        JsonObject(mapOf("models" to JsonArray(models.toList())))

    @Test
    fun anUnavailableSharedSpeechComputerDoesNotClaimToBeUsedHere() = runTest {
        open("dictation")
        val other = FakeMachine(backgroundScope)
        other.keepsSettings()
        other.savedSettings.keep("dictation.with", JsonPrimitive("model"), 5)
        other.savedSettings.keep("dictation.modelComputer", JsonPrimitive("other"), 6)
        other.connect()
        compose.runOnIdle { app.shared.follow("other", other) }
        flush()
        compose.onNodeWithText("From another device · Not connected here").assertExists()
    }

    @Test
    fun disablingDictationStopsTheTrialAndKeepsTheComputerChoice() = runTest {
        open("dictation")
        app.voice.chooseModel()
        val computer = app.shared[Settings.dictationModelComputer]
        press("try-dictation")
        assertEquals(1, microphone.starts)
        press("enable-dictation")
        tag("try-dictation").assertDoesNotExist()
        assertFalse(app.phone.dictationEnabled)
        assertEquals(1, microphone.releases)
        assertEquals(1, fake.params("dictation.cancel").size)
        press("enable-dictation")
        tag("try-dictation").assertExists()
        assertTrue(app.phone.dictationEnabled)
        assertEquals(computer, app.shared[Settings.dictationModelComputer])
        assertEquals(1, microphone.starts)
    }

    @Test
    fun dictationIsTriedOnItsPageAndGoesIntoNoMessage() = runTest {
        open("dictation")
        tag("trial-words").assertTextEquals("Tap and say something to try it")
        press("try-dictation")
        assertEquals(1, microphone.starts)
        assertNull(fake.params("dictation.begin").single()["project"])
        tag("trial-words").assertTextEquals("Listening…")
        backgroundScope.launch { fake.piece("The build is green") }
        flush()
        tag("trial-words").assertTextEquals("The build is green")
        press("try-dictation")
        assertEquals(1, microphone.releases)
        assertEquals(1, fake.params("dictation.finish").size)
        backgroundScope.launch { fake.ended() }
        flush()
        tag("trial-words").assertTextEquals("The build is green")
        tag("try-dictation").assertContentDescriptionEquals("Try dictation")
    }

    @Test
    fun leavingThePageTurnsTheMicrophoneOff() = runTest {
        open("dictation")
        press("try-dictation")
        tap("back")
        flush()
        assertEquals(1, microphone.releases)
        assertEquals(1, fake.params("dictation.cancel").size)
    }

    @Test
    fun aTrialWithoutItsModelSaysWhatToDownload() = runTest {
        open("dictation", models(model("nano", "absent", 4.0)))
        press("try-dictation")
        tag("trial-words").assertTextEquals("Download Nano to try it.")
        assertEquals(0, microphone.starts)
        tag("speech-model").assertTextContains("Not downloaded")
    }

    @Test
    fun settingsFollowTheComputerAndConfirmChangesThroughItsSubscription() = runTest {
        val multilingual =
            JsonObject(
                model("nano", "ready", 4.0) +
                    buildJsonObject {
                        putJsonArray("languageCodes") {
                            add("en")
                            add("fr")
                        }
                        put("canTranslateToEnglish", true)
                    }
            )
        open("dictation", models(multilingual))
        app.voice.chooseComputer(false, "m")
        flush()
        tag("spoken-language").assertTextContains("Automatic")
        tag("filter-silence").assertDoesNotExist()
        press("spoken-language")
        press("spoken-language-fr")
        assertEquals("fr", fake.params("dictation.configure").single().string("language"))
        tag("spoken-language").assertTextContains("Automatic")
        press("dictation-advanced")
        tag("translate").assertIsOff()
        press("translate")
        assertEquals(
            JsonPrimitive(true),
            fake.params("dictation.configure").last()["translateToEnglish"],
        )
        tag("translate").assertIsOff()
        tag("filter-silence").assertIsOn()
        tag("remove-fillers").assertIsOn()
        tag("remove-fillers")
            .assertTextContains("Removes “um” and “uh” when the speech is clearly English.")
        tag("live-text").assertIsOn()
        tag("model-device").assertTextContains("Auto")
        tag("unload-after").assertTextContains("15 minutes")
        press("model-device")
        press("model-device-cpu")
        assertEquals("cpu", fake.params("dictation.configure").last().string("device"))
        press("unload-after")
        tag("unload-after-list").performScrollToNode(hasTestTag("unload-after-never"))
        tag("unload-after-never").performClick()
        flush()
        assertEquals(JsonNull, fake.params("dictation.configure").last()["unloadAfterMinutes"])
        val latest =
            JsonObject(
                fake.dictation.state +
                    buildJsonObject {
                        put("language", "fr")
                        put("device", "cpu")
                        put("filterSilence", false)
                        put("unloadAfterMinutes", JsonNull)
                        put("dictating", true)
                    }
            )
        backgroundScope.launch { fake.emit(Event("dictation.changed", latest)) }
        flush()
        tag("spoken-language").assertTextContains("French")
        tag("model-device").assertTextContains("CPU")
        tag("filter-silence").assertIsOff()
        tag("unload-after").assertTextContains("Never")
        tag("unload-now").assertIsNotEnabled().assertTextContains("Model in use.")
        backgroundScope.launch { fake.emit(Event("dictation.changed", fake.dictation.state)) }
        flush()
        press("unload-now")
        assertEquals(1, fake.params("dictation.unload").size)
        fake.failNext("dictation.configure", "invalid_params", "Could not save.")
        press("filter-silence")
        tag("filter-silence").assertIsOn()
        tag("recognition-error-filter-silence").assertExists()
    }

    @Test
    fun fixedModelExplainsUnavailableChoices() = runTest {
        open("dictation")
        tag("spoken-language")
            .assertIsNotEnabled()
            .assertTextContains("English")
            .assertTextContains("This model recognises only English.")
        press("dictation-advanced")
        tag("translate")
            .assertIsNotEnabled()
            .assertTextContains("This model cannot translate speech into English.")
    }

    @Test
    fun oldServerKeepsItsHardwarePickerButGetsNoNewCalls() = runTest {
        open("dictation", options = false)
        tag("spoken-language")
            .assertIsNotEnabled()
            .assertTextContains("Update the server", substring = true)
        press("dictation-advanced")
        tag("remove-fillers").assertIsNotEnabled()
        tag("unload-now").assertIsNotEnabled()
        tag("model-device").assertIsEnabled()
        assertTrue(fake.params("dictation.unload").isEmpty())
        assertTrue(fake.params("dictation.configure").isEmpty())
    }

    @Test
    fun aSpeechModelIsChosenDownloadedAndDeletedInItsSheet() = runTest {
        open(
            "dictation",
            models(model("nano", "ready", 4.0), model("large", "absent", 3.0)),
        )
        press("speech-model")
        tag("speech-model-nano")
            .assertIsSelected()
            .assertTextContains("503\u00A0MB", substring = true)
        tag("speech-model-large").assertTextContains("Most accurate")
        press("speech-get-large")
        assertEquals("large", fake.params("dictation.download").single().string("model"))
        press("speech-get-nano")
        assertEquals("nano", fake.params("dictation.deleteModel").single().string("model"))
        press("speech-model-large")
        assertEquals("large", fake.params("dictation.configure").single().string("model"))
    }

    @Test
    fun aVoiceConversationHasItsOwnPage() = runTest {
        open("conversation")
        tag("conversation-pause").assertTextContains("0.9 seconds")
        press("conversation-pause")
        press("conversation-pause-1200")
        assertEquals(1200, app.voice.pauseMs)
        press("conversation-read")
        press("conversation-read-first-part")
        assertTrue(app.voice.firstPart)
        tag("conversation-read").assertTextContains("Only the first part")
    }

    @Test
    fun aConflictClosesAnOpenWordAndLeavesOtherWordsEditable() = runTest {
        val mars = term("shared", "Mars")
        val earth = term("unique", "Earth")
        terms = listOf(mars, earth)
        open("word-list")
        press("word-shared")
        tag("delete-word").assertExists()
        listed(term("shared", "Venus"), mars, earth)
        tag("delete-word").assertDoesNotExist()
        press("word-unique")
        press("delete-word")
        assertEquals("unique", fake.params("dictation.removeTerm").single().string("id"))
    }

    @Test
    fun duplicateWordIdsFromAnOlderServerCannotBeEdited() = runTest {
        terms = listOf(term("shared", "Mars"), term("shared", "Venus"))
        open("word-list")
        compose.onNodeWithText("Update the server to edit these words.").assertExists()
        tag("word-shared").assertDoesNotExist()
    }

    @Test
    fun aWordIsAddedOnlyWhenTheServerCanTakeIt() = runTest {
        open("word-list")
        compose.onNodeWithText("No words yet.").assertExists()
        tap("add-word")
        press("save-word")
        compose.onNodeWithText("Use 1 to 64 characters.").assertExists()
        tag("word").performTextInput(" Minke ")
        press("add-heard-as")
        tag("heard-as-0").performTextInput("minke")
        press("save-word")
        compose.onNodeWithText("Use something other than the word itself.").assertExists()
        assertTrue(fake.params("dictation.addTerm").isEmpty())
        tag("heard-as-0").performTextReplacement("min key")
        compose.activityRule.scenario.recreate()
        flush()
        tag("word").assertTextContains(" Minke ")
        tag("heard-as-0").assertTextContains("min key")
        press("save-word")
        val sent = fake.params("dictation.addTerm").single()
        assertEquals(JsonNull, sent["project"])
        assertEquals("Minke", sent.string("term"))
        assertEquals(
            listOf("min key"),
            sent["heardAs"]!!.jsonArray.map { it.jsonPrimitive.content },
        )
        tag("save-word").assertDoesNotExist()
        listed(term("t", "Minke", "min key"))
        tag("word-t").assertTextContains("Heard as “min key”")
    }

    @Test
    fun aNewProjectWordStaysOpenAcrossReconnect() = runTest {
        open("word-list")
        press("words-list")
        press("words-list-p")
        tap("add-word")
        editAcrossDrop()
        press("save-word")
        assertEquals("p", fake.params("dictation.addTerm").single().string("project"))
    }

    @Test
    fun anEditStaysOnItsComputerAcrossReconnect() = runTest {
        terms = listOf(term("t", "Minke"))
        open("word-list")
        val other = FakeMachine(backgroundScope, emptyList())
        other.features = fake.features
        other.connect()
        supply(other)
        val first = shell.machines.value!!.single().entry
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(listOf(first, first.copy(id = "second", name = "Desk")))
        shell.load()
        flush()
        tag("words-computer").assertExists()
        press("word-t")
        editAcrossDrop()
        press("save-word")
        assertEquals("t", fake.params("dictation.updateTerm").single().string("id"))
        assertTrue(other.params("dictation.updateTerm").isEmpty())
    }

    private suspend fun TestScope.editAcrossDrop() {
        tag("word").performTextReplacement("Beluga")
        press("add-heard-as")
        tag("heard-as-0").performTextInput("blue ga")
        press("add-heard-as")
        tag("heard-as-1").performTextInput("bell uga")
        fun checkDraft() {
            tag("word").assertTextContains("Beluga")
            tag("heard-as-0").assertTextContains("blue ga")
            tag("heard-as-1").assertTextContains("bell uga")
        }
        fake.drop()
        flush()
        checkDraft()
        tag("save-word").assertIsNotEnabled()
        if (terms.isNotEmpty()) tag("delete-word").assertIsNotEnabled()
        fake.connect()
        flush()
        checkDraft()
        tag("save-word").assertIsEnabled()
        if (terms.isNotEmpty()) tag("delete-word").assertIsEnabled()
    }

    @Test
    fun savingAWordSurvivesRotation() = runTest {
        open("word-list")
        val held = fake.hold("dictation.addTerm")
        tap("add-word")
        tag("word").performTextInput("Minke")
        press("save-word")
        tag("save-word").assertIsNotEnabled()
        compose.activityRule.scenario.recreate()
        flush()
        tag("save-word").assertIsNotEnabled()
        held.complete(Unit)
        flush()
        tag("save-word").assertDoesNotExist()
        assertEquals(1, fake.params("dictation.addTerm").size)
    }

    @Test
    fun editingAWordSurvivesRotation() = runTest {
        terms = listOf(term("t", "Minke", "min key"))
        open("word-list")
        press("word-t")
        tag("word").performTextReplacement("Beluga")
        tag("heard-as-0").performTextReplacement("blue ga")
        press("add-heard-as")
        tag("heard-as-1").performTextInput("bell uga")
        compose.activityRule.scenario.recreate()
        flush()
        tag("word").assertTextContains("Beluga")
        tag("heard-as-0").assertTextContains("blue ga")
        tag("heard-as-1").assertTextContains("bell uga")
        press("save-word")
        val sent = fake.params("dictation.updateTerm").single()
        assertEquals("t", sent.string("id"))
        assertEquals("Beluga", sent.string("term"))
        assertEquals(JsonObject(terms.first() - "id" - "updated"), sent["original"])
        assertEquals(
            listOf("blue ga", "bell uga"),
            sent["heardAs"]!!.jsonArray.map { it.jsonPrimitive.content },
        )
    }

    @Test
    fun aWordThatExistsIsRefusedInItsSheet() = runTest {
        open("word-list")
        fake.failNext("dictation.addTerm", "term_exists", "The term exists")
        tap("add-word")
        tag("word").performTextInput("Minke")
        press("save-word")
        compose.onNodeWithText("This word is already in this list").assertExists()
        tag("word").assertExists()
        compose.activityRule.scenario.recreate()
        flush()
        tag("word").assertTextContains("Minke")
        compose.onNodeWithText("This word is already in this list").assertExists()
    }

    @Test
    fun aDeletedWordCanBePutBack() = runTest {
        terms = listOf(term("t", "Minke", "min key"), term("u", "Beluga"))
        open("word-list")
        press("word-t")
        press("delete-word")
        val sent = fake.params("dictation.removeTerm").single()
        assertEquals("t", sent.string("id"))
        assertEquals(JsonObject(terms.first() - "id" - "updated"), sent["original"])
        listed(term("u", "Beluga"))
        tag("word-t").assertDoesNotExist()
        tap("undo-word")
        flush()
        assertEquals("Minke", fake.params("dictation.addTerm").single().string("term"))
        tag("undo-word").assertDoesNotExist()
    }

    @Test
    fun theListOfAProjectIsReadAndSearched() = runTest {
        terms = listOf(term("t", "Minke", "min key"), term("u", "Beluga"))
        open("word-list")
        tap("words-search-open")
        tag("words-search").performTextInput("KEY")
        flush()
        tag("word-t").assertExists()
        tag("word-u").assertDoesNotExist()
        tag("words-search").performTextReplacement("x")
        flush()
        compose.onNodeWithText("No word matches.").assertExists()
    }

    private fun JsonObject.string(name: String) = getValue(name).jsonPrimitive.content
}
