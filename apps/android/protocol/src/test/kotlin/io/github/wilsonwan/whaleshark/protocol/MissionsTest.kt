package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class MissionsTest {
    private val methods = ExportedExamples.table("methods")
    private val whole = results("missions.get").first()
    private val id = whole.obj("mission").str("id")

    private fun results(method: String) = methods.obj(method).objects("result")

    private fun params(method: String) = methods.obj(method).objects("params")

    private fun detail(json: JsonObject = whole) = Missions.get(id).method.result(json)

    private fun entity(kind: String, data: JsonObject) =
        readDirectorySubscribeResult(
                Fields(
                    buildJsonObject {
                        put("epoch", "e")
                        put("seq", 1)
                        put("reset", true)
                        putJsonArray("entities") {
                            addJsonObject {
                                put("kind", kind)
                                put("id", id)
                                put("seq", 1)
                                put("data", data)
                            }
                        }
                    },
                    "result",
                )
            )
            .entities
            .singleOrNull()
            ?.data

    private val directory =
        ExportedExamples.table("events").getValue("directory.changed").jsonArray.flatMap {
            it.jsonObject.objects("entities")
        }

    @Test
    fun aProjectIsReadWhole() {
        val read = detail()
        val raw = whole.obj("mission")
        assertEquals(raw.str("title"), read.mission.plan.title)
        assertEquals(raw.str("goal"), read.mission.plan.goal)
        assertEquals(
            raw.getValue("folders").jsonArray.map { it.jsonPrimitive.content },
            read.mission.plan.folders,
        )
        assertEquals(MissionAgent("claudecode", "opus", "high"), read.mission.plan.coordinator)
        assertNull(read.mission.reached)
        assertEquals(PartState.CHECKING, read.parts.single().state)
        assertEquals(listOf(12L), read.parts.single().pulls)
        assertTrue(read.decisions.single().differs)
        assertEquals(listOf(false, true), read.asks.map { it.look })
        assertEquals(listOf("Yes", "Wait a week"), read.asks.first().choices)
        assertEquals(MISSION_INDEX, read.files.single().name)

        val reached = detail(results("missions.get").last()).mission
        assertEquals(listOf("Pictures of the products"), reached.reached?.next)
        assertNull(reached.session)
        assertNotNull(reached.archivedAt)
    }

    @Test
    fun whatALaterServerSendsDoesNoHarm() {
        val part = whole.objects("parts").single()
        val ask = whole.objects("asks").first()
        val later =
            whole
                .with("later", JsonPrimitive(1))
                .with(
                    "parts",
                    JsonArray(
                        listOf(
                            part.with("state", "blocked").with("later", "x"),
                            JsonObject(mapOf()),
                        )
                    ),
                )
                .with("asks", JsonArray(listOf(ask.with("kind", "vote"))))
                .with("mission", whole.obj("mission").with("state", "paused"))
        val read = detail(later)
        assertEquals(PartState.NEXT, read.parts.single().state)
        assertFalse(read.asks.single().look)

        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        val short = entity("mission", data.with("state", "paused").with("later", JsonPrimitive(1)))
        assertFalse((short as EntityData.Mission).reached)
        assertNull(entity("mission", data.with("done", "many")))
    }

    @Test
    fun theDirectoryHasItInShortAndSessionsNameIt() {
        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        val short = entity("mission", data) as EntityData.Mission
        assertEquals(
            listOf(3L, 7L, 1L, 2L),
            short.run { listOf(done, total, needsYou, newDecisions) },
        )
        assertTrue((entity("mission", data.with("state", "reached")) as EntityData.Mission).reached)

        val session = directory.first { it.str("kind") == "session" && "mission" in it.obj("data") }
        val own = (entity("session", session.obj("data")) as EntityData.Session).mission
        assertEquals(id, own?.id)
        assertNotNull(own?.part)
        val coordinator = session.obj("data").with("mission", buildJsonObject { put("id", id) })
        assertEquals(
            SessionMission(id),
            (entity("session", coordinator) as EntityData.Session).mission,
        )
    }

    @Test
    fun checkedEditsSendOnlyTheOriginalValuesThatChanged() {
        val plan = detail().mission.plan
        val next = plan.copy(goal = "New goal")
        val edit = Missions.change(id, plan, next, checkOriginal = true)!!
        assertEquals(buildJsonObject { put("goal", plan.goal) }, edit.params["ifUnchanged"])
        assertNull(Missions.change(id, plan, plan, checkOriginal = true))
    }

    @Test
    fun theCallsAreThoseOfTheDesktop() {
        val sent = params("missions.create").first()
        val mission = detail().mission
        assertEquals(sent, Missions.create(mission.plan.copy(mode = PermissionMode.AUTO)).params)

        val plan = mission.plan
        assertNull(Missions.change(id, plan, plan.copy(coordinator = MissionAgent("other"))))
        assertEquals(
            params("missions.update"),
            listOf(
                    plan.copy(rules = "- Decide by yourself."),
                    plan.copy(
                        title = "Shop",
                        icon = "",
                        folders = plan.folders.take(1),
                        maxSessions = 2,
                    ),
                    plan.copy(goal = "The shop is quick.", endless = true),
                )
                .mapIndexed { index, next ->
                    val from = if (index < 2) plan else plan.copy(worker = MissionAgent("other"))
                    Missions.change(id, from, next)?.params
                },
        )
        assertEquals(
            params("missions.archive"),
            listOf(true, false).map { Missions.archive(id, it).params },
        )
        val (ask, look) = detail().asks
        assertEquals(
            params("missions.answer"),
            listOf(
                Missions.answer(id, ask.id, "Yes").params,
                Missions.answer(id, look.id, null).params,
            ),
        )
        val decision = detail().decisions.single()
        assertEquals(
            params("missions.keepDecision").single(),
            Missions.keep(id, decision.id).params,
        )
        assertEquals(
            params("missions.seen").single(),
            Missions.seen(id, decision.at).params,
        )
        assertEquals(
            params("missions.readFile").single(),
            Missions.readFile(id, MISSION_INDEX).params,
        )
        assertEquals(
            params("missions.writeFile"),
            listOf(
                Missions.writeFile(id, "shop.md", "Notes", null).params,
                Missions.writeFile(id, "shop.md", null, 1766048450000).params,
            ),
        )
        assertThrows(IllegalArgumentException::class.java) { Missions.get("other") }
    }

    @Test
    fun everyResultIsRead() {
        for (method in Missions.methods) for (result in results(method.name)) method.result(result)
        val file =
            Missions.readFile(id, MISSION_INDEX)
                .method
                .result(results("missions.readFile").single())
        assertEquals("The shop uses the API.", file.text)
    }

    @Test
    fun aNoticeCanBeAboutAnAsk() {
        fun notice(request: String) =
            readNotice(
                Fields(
                    buildJsonObject {
                        put("id", "n")
                        put("session", "s")
                        put("cause", "needs-you")
                        putJsonObject("request") {
                            put("id", request)
                            put("kind", "question")
                        }
                        put("at", 1)
                    },
                    "notice",
                )
            )
        assertEquals("a_b-_".padEnd(22, 'x'), notice("a_b-_".padEnd(22, 'x')).request?.id)
        assertThrows(JsonReadException::class.java) { notice("a_b") }
    }
}
