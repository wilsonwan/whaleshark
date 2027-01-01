package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ModelRulesTest {
    @Test
    fun copilotChoicesAreBoundedAndResetIsDifferentFromOmission() {
        val tier = buildJsonObject {
            put("id", "standard")
            put("tokens", 200000)
            put("extraCost", JsonNull)
        }
        val offered =
            model
                .with("contextTiers", JsonArray(listOf(tier)))
                .with("defaultContextTier", "standard")
        assertNull(read(offered).single().contextTiers.orEmpty().single().extraCost)
        broken { read(offered.with("contextTiers", JsonArray(listOf(tier, tier)))) }
        broken { read(offered.with("defaultContextTier", "other")) }
        broken { read(offered.with("retirementDate", "2025-02-29")) }
        val id = "b".repeat(64)
        val call =
            startSession("p", "copilot", model = "a", contextTier = "standard", copilotAgent = id)
        assertEquals(id, call.params.str("copilotAgent"))
        assertEquals("standard", call.params.str("contextTier"))
        assertFalse("contextTier" in setModel("s", "a", null).params)
        assertEquals(
            JsonNull,
            setModel("s", "a", null, resetContextTier = true).params["contextTier"],
        )
        refused { startSession("p", "copilot", copilotAgent = "/x.md") }
    }

    private val methods = ExportedExamples.table("methods")
    private val result = methods.obj("agents.models").objects("result").first()
    private val model = result.objects("models").last()
    private val level = model.objects("thinkingLevels").first()
    private val session = methods.obj("sessions.start").objects("result").first().obj("session")
    private val data = session.obj("data")

    private fun read(vararg models: JsonObject) =
        SessionMethods.models.result(result.with("models", JsonArray(models.toList())))

    private fun start(fields: JsonObject) =
        SessionMethods.start
            .result(buildJsonObject { put("session", session.with("data", fields)) })
            .data

    private fun broken(action: () -> Unit) {
        assertThrows(JsonReadException::class.java, action)
    }

    private fun refused(action: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, action)
    }

    private fun levels(vararg values: JsonObject) =
        model
            .with("thinkingLevels", JsonArray(values.toList()))
            .with("defaultThinkingLevel", JsonNull)

    @Test
    fun idsArePrintableInEveryDirection() {
        val printable = ('!'..'~').filter { it != '"' && it != '\\' }.joinToString("")
        for (char in printable) {
            val id = char.toString()
            assertEquals(id, read(levels(level.with("id", id)).with("id", id)).single().id)
            assertEquals(id, start(data.with("model", id).with("thinkingLevel", id)).thinkingLevel)
            setModel("s", id, id)
            startSession("p", "fake", model = id, thinkingLevel = id)
        }
        for (bad in
            listOf(
                "",
                " ",
                "a b",
                "\"",
                "\\",
                "é",
                "🐋",
                "x\n",
                "\u007f",
                "\u0000",
                "x".repeat(101),
            )) {
            broken { read(model.with("id", bad)) }
            broken { start(data.with("model", bad)) }
            refused { setModel("s", bad, null) }
            refused { startSession("p", "fake", model = bad) }
        }
        for (bad in listOf("", " ", "\"", "\\", "🐋", "x".repeat(33))) {
            broken { read(levels(level.with("id", bad))) }
            broken { start(data.with("thinkingLevel", bad)) }
            refused { setModel("s", "m", bad) }
            refused { startSession("p", "fake", model = "m", thinkingLevel = bad) }
        }
        val m = "m".repeat(100)
        val l = "l".repeat(32)
        assertEquals(m, start(data.with("model", m).with("thinkingLevel", l)).model)
        assertEquals(l, setModel("s", m, l).params.str("thinkingLevel"))
        assertEquals(m, startSession("p", "fake", model = m, thinkingLevel = l).params.str("model"))
        refused { setModel("s", null, "low") }
        refused { startSession("p", "fake", thinkingLevel = "low") }
        for (id in listOf("", "a".repeat(65), "Fake")) refused { listModels(id) }
        listModels("a".repeat(64))
        for (id in listOf("", "🐋".repeat(201))) {
            refused { compactSession(id) }
            refused { setModel(id, null, null) }
        }
        compactSession("🐋".repeat(200))
        setModel("🐋".repeat(200), null, null)
    }

    @Test
    fun modelsAndLevelsAreUniqueWithConsistentDefaults() {
        for (key in model.keys - "provider" - "fast") broken { read(JsonObject(model - key)) }
        for (key in level.keys) broken { read(levels(JsonObject(level - key))) }
        broken { read(model.with("default", "true")) }
        broken { read(model.with("defaultThinkingLevel", "other")) }
        broken { read(levels(level, level)) }
        broken { read(model, model.with("default", JsonPrimitive(false))) }
        broken { read(model, model.with("id", "another")) }
        assertEquals("medium", read(model.with("later", "unknown")).single().defaultThinkingLevel)
        assertNull(read(levels()).single().defaultThinkingLevel)
        assertEquals("Moon", read(model.with("provider", "Moon")).single().provider)
        assertNull(read(JsonObject(model - "provider")).single().provider)
    }

    @Test
    fun aModelAddedByAPersonIsMarked() {
        assertEquals(true, read(model.with("added", JsonPrimitive(true))).single().added)
        assertEquals(false, read(model).single().added)
        broken { read(model.with("added", "yes")) }
    }

    @Test
    fun fastModeIsReadAndSentOnlyWithAModel() {
        assertEquals(true, read(model.with("fast", JsonPrimitive(true))).single().fast)
        assertEquals(false, read(JsonObject(model - "fast")).single().fast)
        broken { read(model.with("fast", "true")) }
        assertEquals(JsonPrimitive(true), setModel("s", "m", null, true).params["fast"])
        assertEquals(JsonPrimitive(false), setModel("s", null, null, false).params["fast"])
        assertNull(setModel("s", "m", null).params["fast"])
        assertEquals(
            JsonPrimitive(true),
            startSession("p", "fake", model = "m", fast = true).params["fast"],
        )
        assertNull(startSession("p", "fake", model = "m").params["fast"])
        refused { setModel("s", null, null, true) }
        refused { startSession("p", "fake", fast = true) }
    }

    @Test
    fun namesAndDescriptionsCountCodePoints() {
        fun bound(max: Int, field: (String) -> JsonObject) {
            for (n in listOf(1, max)) read(field("🐋".repeat(n)))
            for (n in listOf(0, max + 1)) broken { read(field("🐋".repeat(n))) }
        }
        bound(200) { model.with("name", it) }
        bound(200) { model.with("provider", it) }
        bound(1000) { model.with("description", it) }
        bound(100) { levels(level.with("name", it)) }
    }

    @Test
    fun maximumListAndFirstMessageFit() {
        val levels =
            List(10) {
                level.with("name", "\u0001".repeat(100)).with("id", it.toString().padStart(32, 'x'))
            }
        val full =
            model
                .with("name", "\u0001".repeat(200))
                .with("description", "\u0001".repeat(1000))
                .with("thinkingLevels", JsonArray(levels))
                .with("defaultThinkingLevel", levels.first().str("id"))
                .with("default", JsonPrimitive(false))
        val models = List(100) { full.with("id", it.toString().padStart(100, 'x')) }
        val raw = result.with("models", JsonArray(models))
        assertEquals(100, SessionMethods.models.result(raw).size)
        assertTrue(raw.compactBytes().size < 2 * 1024 * 1024)
        assertTrue(
            sendMessage("🐋".repeat(200), "\u0001".repeat(100000)).params.compactBytes().size <
                640 * 1024
        )
        broken { read(*(models + full).toTypedArray()) }
        broken { read(full.with("thinkingLevels", JsonArray(levels + level))) }
    }

    @Test
    fun contextIsOptionalAndSafeEvenAboveTheLimit() {
        val absent = start(JsonObject(data - "model" - "thinkingLevel" - "context"))
        assertNull(absent.model)
        assertNull(absent.thinkingLevel)
        assertNull(absent.context)
        assertEquals(
            absent,
            start(
                data
                    .with("model", JsonNull)
                    .with("thinkingLevel", JsonNull)
                    .with("context", JsonNull)
            ),
        )
        fun usage(used: Long, limit: Long) = buildJsonObject {
            put("used", used)
            put("limit", limit)
        }
        fun context(value: JsonElement) = start(data.with("context", value)).context
        assertEquals(SessionContext(0, MAX_SAFE_INTEGER), context(usage(0, MAX_SAFE_INTEGER)))
        assertEquals(SessionContext(MAX_SAFE_INTEGER, 1), context(usage(MAX_SAFE_INTEGER, 1)))
        broken { context(usage(0, 0)) }
        broken { context(JsonPrimitive(false)) }
        for (key in listOf("used", "limit")) {
            broken { context(JsonObject(usage(1, 1) - key)) }
            for (value in
                listOf(
                    JsonPrimitive(-1),
                    JsonPrimitive(MAX_SAFE_INTEGER + 1),
                    JsonPrimitive(1.5),
                    JsonNull,
                )) broken { context(usage(1, 1).with(key, value)) }
        }
    }

    @Test
    fun anInvalidCompactionOnlyReplacesItsOwnItem() {
        fun unknown(raw: JsonObject) = assertEquals(ItemContent.Unknown, raw.item().content)
        val rows = itemExamples.filter { it.str("kind") == "compaction" }
        for (row in rows) {
            for (key in listOf("trigger", "status", "tokensBefore", "tokensAfter")) {
                unknown(JsonObject(row - key))
                unknown(row.with(key, "future"))
            }
            for (key in listOf("tokensBefore", "tokensAfter")) {
                for (count in
                    listOf(JsonPrimitive(0), JsonPrimitive(MAX_SAFE_INTEGER), JsonNull)) assertTrue(
                    row.with(key, count).item().content is ItemContent.Compaction
                )
                for (count in
                    listOf(
                        JsonPrimitive(-1),
                        JsonPrimitive(1.5),
                        JsonPrimitive(MAX_SAFE_INTEGER + 1),
                    )) unknown(row.with(key, count))
            }
            unknown(row.with("error", JsonNull))
            if (row.str("status") == "failed") {
                unknown(JsonObject(row - "error"))
                for (size in listOf(0, 1, 4000, 4001)) {
                    val item = row.with("error", "🐋".repeat(size)).item()
                    assertEquals(size in 1..4000, item.content is ItemContent.Compaction)
                }
            } else unknown(row.with("error", "x"))
        }
    }
}
