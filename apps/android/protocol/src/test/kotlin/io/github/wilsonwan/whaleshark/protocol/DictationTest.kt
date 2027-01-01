package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class DictationTest {
    private val events = ExportedExamples.table("events")

    private fun example(type: String) = events.objects("dictation.$type").first()

    private fun read(type: String, data: JsonObject) =
        readDictationEvent(Event("dictation.$type", data))

    private fun invalid(block: () -> Unit) {
        assertThrows(JsonReadException::class.java, block)
    }

    private fun refused(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    @Test
    fun recognitionOptionsAndUnload() {
        val original = example("changed")
        fun parse(value: JsonObject) = SessionMethods.dictationSubscribe.result(value)
        val old = parse(original)
        assertNull(old.language)
        assertFalse(old.translateToEnglish)
        assertTrue(old.filterSilence && old.removeFillers && old.liveText)
        assertEquals(15, old.unloadAfterMinutes)
        val change =
            DictationChange(
                language = "fr",
                translateToEnglish = true,
                filterSilence = false,
                removeFillers = false,
                liveText = false,
                neverUnload = true,
            )
        val options = configureDictation(change).params
        val model =
            original
                .getValue("models")
                .jsonArray
                .first()
                .jsonObject
                .with("languageCodes", JsonArray(listOf(JsonPrimitive("fr"), JsonPrimitive("en"))))
                .with("canTranslateToEnglish", JsonPrimitive(true))
        val updated = JsonObject(original + options).with("models", JsonArray(listOf(model)))
        val current = parse(updated)
        assertEquals(current, (read("changed", updated) as DictationEvent.Changed).state)
        assertEquals("fr", current.language)
        assertTrue(current.translateToEnglish && current.models.single().canTranslateToEnglish)
        assertEquals(listOf("fr", "en"), current.models.single().languageCodes)
        assertFalse(current.filterSilence || current.removeFillers || current.liveText)
        assertNull(current.unloadAfterMinutes)
        assertEquals(
            buildJsonObject {
                put("language", JsonNull)
                put("translateToEnglish", false)
                put("unloadAfterMinutes", 0)
            },
            configureDictation(
                    DictationChange(
                        automaticLanguage = true,
                        translateToEnglish = false,
                        unloadAfterMinutes = 0,
                    )
                )
                .params,
        )
        invalid { parse(original.with("language", "FR")) }
        invalid { parse(original.with("liveText", JsonNull)) }
        invalid { parse(original.with("unloadAfterMinutes", JsonPrimitive(4))) }
        refused { configureDictation(DictationChange(unloadAfterMinutes = 4)) }
        refused { configureDictation(DictationChange(language = "en-US")) }
        val call = unloadDictation()
        assertEquals("dictation.unload", call.method.name)
        assertTrue(call.params.isEmpty())
        assertEquals(Unit, call.method.result(JsonObject(emptyMap())))
    }

    @Test
    fun allRecordingEventsReachTheConnectionAndUnknownEventsPassBy() {
        val server = FakeServer().apply { accept() }
        val received = mutableListOf<KnownEvent>()
        server.connection.addEventListener { received.add(it) }
        val future = Event("dictation.future", JsonObject(emptyMap()))
        server.receive(encodeMessage(future))
        assertNull(readDictationEvent(future))
        assertTrue(received.isEmpty())
        for (type in
            listOf("changed", "text", "cleaning", "revised", "preview", "notice", "ended")) {
            val name = "dictation.$type"
            for (raw in events.objects(name)) {
                val event = Event(name, raw.with("unknown", "future"))
                server.receive(encodeMessage(event))
                val result = received.single() as DictationEvent
                assertEquals(readDictationEvent(event), result)
                if (result is DictationEvent.Recording)
                    assertEquals(raw.str("dictation"), result.dictation)
                when (result) {
                    is DictationEvent.Changed ->
                        assertEquals(SessionMethods.dictationSubscribe.result(raw), result.state)
                    is DictationEvent.Text -> {
                        assertEquals("text", type)
                        assertEquals(raw.num("piece"), result.piece)
                        assertEquals(raw.str("text"), result.text)
                    }
                    is DictationEvent.Cleaning -> assertEquals("cleaning", type)
                    is DictationEvent.Revised -> {
                        assertEquals("revised", type)
                        assertEquals(raw.num("piece"), result.piece)
                        assertEquals(raw.str("text"), result.text)
                    }
                    is DictationEvent.Preview -> {
                        assertEquals(raw.num("piece"), result.piece)
                        assertEquals(raw.str("committed"), result.committed)
                        assertEquals(raw.str("tentative"), result.tentative)
                    }
                    is DictationEvent.Notice -> assertEquals(raw.str("text"), result.text)
                    is DictationEvent.Ended -> {
                        assertEquals(raw.str("reason"), result.reason)
                        assertEquals(raw["message"]?.jsonPrimitive?.contentOrNull, result.message)
                        val summary = raw["cleanUp"] as? JsonObject
                        assertEquals(
                            summary?.let {
                                DictationCleanUp(
                                    it.num("revised"),
                                    it.num("unchanged"),
                                    it.num("discarded"),
                                    it.num("skipped"),
                                    it["failure"]?.jsonPrimitive?.contentOrNull,
                                )
                            },
                            result.cleanUp,
                        )
                    }
                }
                received.clear()
            }
            assertEventLeftOut(name, JsonObject(emptyMap()))
        }
    }

    @Test
    fun recordingAndModelIdsAndTheOptionalAgentUseTheirOwnAlphabets() {
        val begin =
            ExportedExamples.table("methods").obj("dictation.begin").objects("result").first()
        val project = "🐋".repeat(200)
        val agent = "a" + "0".repeat(63)
        assertEquals(project, beginDictation(project, agent).params.str("project"))
        assertFalse("agent" in beginDictation(project, null).params)
        for (bad in listOf("", project + "x")) refused { beginDictation(bad, agent) }
        for (bad in listOf("", agent + "1", "x-Y", "0a", "X", "ä")) refused {
            beginDictation(project, bad)
        }
        for (id in listOf("a", "A-a0".repeat(16))) {
            assertEquals(id, finishDictation(id).params.str("dictation"))
            assertEquals(
                id,
                SessionMethods.dictationBegin.result(begin.with("dictation", id)).dictation,
            )
        }
        for (id in listOf("", "a".repeat(65), "a.", "X_", "🐋")) {
            refused { cancelDictation(id) }
            refused { finishDictation(id) }
            refused { dictationAudio(id, 0, "AAA=") }
            invalid { SessionMethods.dictationBegin.result(begin.with("dictation", id)) }
            invalid { read("cleaning", example("cleaning").with("dictation", id)) }
            invalid { read("ended", example("ended").with("dictation", id)) }
        }
        val model = "a.-0".repeat(16)
        assertEquals(model, downloadDictation(model).params.str("model"))
        assertEquals(model, SessionMethods.dictationBegin.result(begin.with("model", model)).model)
        for (id in listOf("", model + "a", "A", "0a", "-x", "a_b", "à")) {
            refused { downloadDictation(id) }
            refused { cancelDictationDownload(id) }
            invalid { SessionMethods.dictationBegin.result(begin.with("model", id)) }
        }
        invalid { SessionMethods.dictationBegin.result(begin.with("liveText", "true")) }
    }

    @Test
    fun pcmMustBePaddedBase64OfWholeSamples() {
        fun encoded(bytes: Int) = Base64.getEncoder().encodeToString(ByteArray(bytes))
        for ((samples, length) in mapOf(1 to 4, 3200 to 8536, 16000 to 42668)) {
            val pcm = encoded(samples * 2)
            val params = dictationAudio("d", MAX_SAFE_INTEGER, pcm).params
            assertEquals(length, params.str("pcm").length)
            assertEquals(MAX_SAFE_INTEGER, params.num("seq"))
        }
        for (pcm in
            listOf(
                "",
                "AA",
                "AAA",
                "A===",
                "A==A",
                "AA*=",
                "AA =",
                encoded(1),
                encoded(3),
                encoded(32001),
                encoded(32002),
            )) {
            refused { dictationAudio("d", 0, pcm) }
        }
        for (seq in listOf(-1L, MAX_SAFE_INTEGER + 1)) refused { dictationAudio("d", seq, "AAA=") }
    }

    private fun lengths(min: Int, max: Int, read: (String) -> Unit) {
        for (length in listOf(0, 1, max, max + 1)) {
            val text = "🐋".repeat(length)
            if (length in min..max) read(text) else invalid { read(text) }
        }
    }

    @Test
    fun piecesAndNoticesCountCodePointsAndSafeIntegers() {
        for (type in listOf("text", "revised", "preview")) {
            val source = example(type)
            for (piece in listOf(0L, MAX_SAFE_INTEGER)) assertNotNull(
                read(type, source.with("piece", JsonPrimitive(piece)))
            )
            for (bad in listOf(-1L, MAX_SAFE_INTEGER + 1, 0.5)) invalid {
                read(type, source.with("piece", JsonPrimitive(bad)))
            }
            if (type == "preview") {
                lengths(0, 4000) { read(type, source.with("committed", it)) }
                lengths(0, 1000) { read(type, source.with("tentative", it)) }
            } else lengths(1, 4000) { read(type, source.with("text", it)) }
        }
        lengths(1, 300) { read("notice", example("notice").with("text", it)) }
        val revision =
            example("revised")
                .with("dictation", "d".repeat(64))
                .with("piece", JsonPrimitive(MAX_SAFE_INTEGER))
                .with("text", "\u0001".repeat(4000))
        assertTrue(encodeMessage(Event("dictation.revised", revision)).size < 25 * 1024)
    }

    @Test
    fun endMessagesAndCleanUp() {
        fun end(data: JsonObject) = read("ended", data) as DictationEvent.Ended
        val success = example("ended")
        lengths(1, 4000) { assertEquals(it, end(success.with("replacement", it)).replacement) }
        val failure = success.with("reason", "failed")
        val future = success.with("reason", "new".repeat(1000))
        assertEquals("failed", end(future).reason)
        assertEquals("Dictation failed.", end(future).message)
        assertEquals("Dictation failed.", end(future.with("message", "x".repeat(301))).message)
        assertEquals("Busy", end(future.with("message", "Busy")).message)
        assertNull(end(JsonObject(success - "cleanUp")).cleanUp)
        assertNull(end(success.with("cleanUp", JsonNull)).cleanUp)
        invalid { end(success.with("message", "oops")) }
        invalid { end(failure) }
        lengths(1, 300) { end(failure.with("message", it)) }
        val summary = success.obj("cleanUp")
        fun checkSummary(raw: JsonObject) = checkNotNull(end(success.with("cleanUp", raw)).cleanUp)
        invalid { checkSummary(JsonObject(summary - "failure")) }
        lengths(1, 300) { checkSummary(summary.with("failure", it)) }
        for (name in listOf("revised", "unchanged", "discarded", "skipped")) {
            invalid { checkSummary(JsonObject(summary - name)) }
            for (count in listOf(0L, MAX_SAFE_INTEGER)) checkSummary(
                summary.with(name, JsonPrimitive(count))
            )
            for (count in listOf(-1L, MAX_SAFE_INTEGER + 1)) invalid {
                checkSummary(summary.with(name, JsonPrimitive(count)))
            }
        }
    }

    @Test
    fun stateValidatesOptionalFieldsAndDownloadAndEngineLimits() {
        val state = example("changed")
        fun parse(raw: JsonObject) = SessionMethods.dictationSubscribe.result(raw)
        val old = parse(JsonObject(state - "cleanUp"))
        assertNull(old.cleanUp)
        assertEquals("local", old.provider)
        for (key in listOf("cloud", "dictating", "cleanUp", "engine", "gpu", "device")) invalid {
            parse(state.with(key, JsonNull))
        }
        invalid { parse(state.with("using", "auto")) }
        val engine = buildJsonObject { put("state", "failed") }
        for (key in listOf("engine", "gpu")) {
            invalid { parse(state.with(key, engine)) }
            invalid { parse(state.with(key, engine.with("state", "wrong"))) }
            lengths(0, 500) { parse(state.with(key, engine.with("message", it))) }
        }
        val model = state.objects("models").first()
        fun checkModel(raw: JsonObject) = parse(state.with("models", JsonArray(listOf(raw))))
        for (key in listOf("name", "licence", "languages")) lengths(1, 100) {
            checkModel(model.with(key, it))
        }
        invalid { checkModel(model.with("bytes", JsonPrimitive(-1))) }
        invalid { checkModel(model.with("id", "Uppercase")) }
        fun download(raw: JsonObject) = checkModel(model.with("download", raw))
        val failed = engine.with("code", "failed").with("message", "")
        lengths(1, 64) { download(failed.with("code", it)) }
        lengths(0, 300) { download(failed.with("message", it)) }
        invalid { download(failed.with("state", "unknown")) }
        val progress =
            failed
                .with("state", "downloading")
                .with("received", JsonPrimitive(0))
                .with("total", JsonPrimitive(MAX_SAFE_INTEGER))
        download(progress)
        for (key in listOf("received", "total")) invalid {
            download(progress.with(key, JsonPrimitive(-1)))
        }
    }

    @Test
    fun maximumStateFitsOneFrame() {
        val state = events.objects("dictation.changed").first { "cloud" in it }
        val cloud = state.obj("cloud")
        val providers = cloud.objects("providers")
        val provider = providers.first()
        fun checkCloud(raw: JsonObject) = read("changed", state.with("cloud", raw))
        fun checkProvider(raw: JsonObject) =
            checkCloud(cloud.with("providers", JsonArray(listOf(raw))))
        invalid { checkCloud(cloud.with("providers", JsonArray(providers + provider))) }
        invalid { checkCloud(cloud.with("provider", "unknown")) }
        invalid { checkProvider(provider.with("id", "local")) }
        invalid { checkProvider(provider.with("model", "bad model")) }
        invalid { checkProvider(provider.with("model", "x".repeat(201))) }
        lengths(1, 2048) { checkCloud(cloud.with("customAddress", it)) }
        val failed = buildJsonObject {
            put("state", "failed")
            put("message", "\u0001".repeat(300))
            put("code", "\u0001".repeat(64))
        }
        val model =
            state
                .objects("models")
                .first()
                .with("id", "m".repeat(64))
                .with("name", "\u0001".repeat(100))
                .with("licence", "\u0001".repeat(100))
                .with("languages", "\u0001".repeat(100))
                .with("bytes", JsonPrimitive(MAX_SAFE_INTEGER))
                .with("download", failed)
        val fullCloud =
            cloud
                .with("providers", JsonArray(providers.map { it.with("model", "x".repeat(200)) }))
                .with("customAddress", "\u0001".repeat(2048))
                .with("voiceDetection", failed)
        val failedEngine = failed.with("message", "\u0001".repeat(500))
        val full =
            state
                .with("cloud", fullCloud)
                .with("engine", failedEngine)
                .with("gpu", failedEngine)
                .with("model", "m".repeat(64))
                .with("models", JsonArray(List(64) { model }))
        assertEquals(64, SessionMethods.dictationSubscribe.result(full).models.size)
        assertTrue(encodeMessage(Reply.Success(MAX_SAFE_INTEGER, full)).size < 512 * 1024)
        assertTrue(encodeMessage(Event("dictation.changed", full)).size < 512 * 1024)
        invalid { read("changed", full.with("models", JsonArray(List(65) { model }))) }
    }
}
