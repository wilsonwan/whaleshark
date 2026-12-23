package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun assertReadAloud(raw: JsonObject, state: ReadAloudState) {
    val model = raw.obj("model")
    assertEquals(model.str("id"), state.model.id)
    assertEquals(model.str("name"), state.model.name)
    assertEquals(model.num("bytes"), state.model.bytes)
    assertEquals(model.str("licence"), state.model.licence)
    assertEquals(model.obj("download").str("state"), state.model.download.state)
    assertEquals(raw.objects("voices").map { it.str("id") }, state.voices.map { it.id })
    val services = raw["cloud"]?.jsonObject?.objects("services")
    assertEquals(services?.map { it.str("id") }, state.cloud?.services?.map { it.id })
    services.orEmpty().zip(state.cloud?.services.orEmpty()).forEach { (source, service) ->
        assertEquals(source.flag("keySet"), service.keySet)
        assertEquals(source.flag("consented"), service.consented)
        assertEquals(source.flag("hasModels"), service.hasModels)
        assertEquals(source["model"]?.jsonPrimitive?.contentOrNull, service.model)
        assertEquals(source["voice"]?.jsonPrimitive?.contentOrNull, service.voice)
        assertEquals(
            source["keySharing"]?.jsonPrimitive?.content,
            service.sharing?.name?.lowercase(),
        )
    }
}

class ReadAloudTest {
    private val methods = ExportedExamples.table("methods")
    private val states = ExportedExamples.table("events").objects("readAloud.changed")

    private fun read(raw: JsonObject) = SessionMethods.readAloudSubscribe.result(raw)

    private fun refused(work: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java) { work() }
    }

    private fun invalid(work: () -> Unit) {
        assertThrows(JsonReadException::class.java) { work() }
    }

    @Test
    fun aChangeHoldsTheWholeState() {
        for (raw in states) {
            val event = Event("readAloud.changed", raw)
            assertReadAloud(raw, checkNotNull(readReadAloudEvent(event)).state)
        }
        assertNull(readReadAloudEvent(Event("readAloud.later", JsonObject(emptyMap()))))
    }

    @Test
    fun aServiceThisAppDoesNotKnowIsLeftOut() {
        val raw = states.first { "cloud" in it }
        val cloud = raw.obj("cloud")
        val services = cloud.objects("services")
        val later = services + services.first().with("id", "later")
        val state = read(raw.with("cloud", cloud.with("services", JsonArray(later))))
        assertEquals(services.size, state.cloud?.services?.size)
    }

    @Test
    fun aFailedEngineAndDownloadSayWhy() {
        val raw = states.first()
        val failed = buildJsonObject {
            put("state", "failed")
            put("code", "offline")
            put("message", "No network.")
        }
        val state =
            read(
                raw.with("engine", failed).with("model", raw.obj("model").with("download", failed))
            )
        assertEquals("No network.", state.engineFailure)
        assertEquals("No network.", state.model.download.message)
    }

    @Test
    fun aPieceHoldsAudioWithinTheLimit() {
        val raw = methods.obj("readAloud.next").objects("result").first()
        fun piece(audio: String) = SessionMethods.readAloudNext.result(raw.with("audio", audio))
        val most = "A".repeat(ProtocolLimits.MAX_READ_ALOUD_AUDIO_LENGTH)
        assertEquals(most.length, piece(most).audio.length)
        assertEquals("", piece("").audio)
        for (bad in listOf(most + "AAAA", "AAA", "A*==", "A===")) invalid { piece(bad) }
        invalid { SessionMethods.readAloudNext.result(raw.with("piece", JsonPrimitive(-1))) }
    }

    @Test
    fun thePiecesLieWithinTheText() {
        val raw = methods.obj("readAloud.start").objects("result").first()
        fun started(start: Int, end: Int) =
            SessionMethods.readAloudStart.result(
                raw.with(
                    "pieces",
                    buildJsonArray {
                        addJsonObject {
                            put("start", start)
                            put("end", end)
                        }
                    },
                )
            )
        assertEquals(listOf(ReadingPiece(0, 20_000)), started(0, 20_000).pieces)
        invalid { started(5, 5) }
        invalid { started(0, 20_001) }
        invalid { SessionMethods.readAloudStart.result(raw.with("pieces", JsonArray(emptyList()))) }
    }

    @Test
    fun onlyWhatTheServerTakesIsSent() {
        val voice = ReadingVoice.Model("af_heart")
        startReading("x".repeat(20_000), voice)
        refused { startReading("x".repeat(20_001), voice) }
        refused { startReading(" \n", voice) }
        refused { startReading("Hello", ReadingVoice.Model("no such voice")) }
        refused { startReading("Hello", ReadingVoice.Cloud("later", null, null)) }
        refused { startReading("Hello", ReadingVoice.Cloud("xai", null, "a\nb")) }
        refused { startReading("Hello", ReadingVoice.Cloud("groq", "a model", "x")) }
        for (key in listOf("", "with space", "ключ", "x".repeat(1025))) {
            assertFalse(isCloudKey(key))
            refused { setReadAloudKey("xai", key) }
        }
        refused { removeReadAloudKey("later") }
        refused { readAloudCloudVoices("groq", "a model") }
        refused { nextPiece("not an id") }
    }
}
