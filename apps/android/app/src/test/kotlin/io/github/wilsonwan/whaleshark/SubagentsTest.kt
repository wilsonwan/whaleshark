package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.protocol.SessionState.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

private fun content(
    description: String = "Check the build",
    status: SubagentStatus = SubagentStatus.DONE,
    name: String? = "general-purpose",
) =
    ItemContent.Subagent(
        name,
        description,
        status,
        progress = null,
        result = null,
        resultCut = false,
        error = if (status == SubagentStatus.FAILED) "No log" else null,
        duration = null,
        depth = 1,
    )

private fun item(seq: Long, content: ItemContent) =
    TimelineItem("i$seq", seq, seq, seq, content, encodedBytes = 1)

private fun run(seq: Long, content: ItemContent.Subagent) =
    Subagent.Task(item(seq, content), content)

class SubagentsTest {
    private val project = "project" to EntityData.Project("demo", "/demo", null)

    private fun child(
        parent: String,
        state: SessionState = DONE,
        at: Long = 0,
        title: String = "",
    ) = session(state, at, title = title).copy(parent = parent)

    @Test
    fun aSessionKnowsAllThatItAndItsSubagentsStarted() {
        val directory =
            snapshot(
                project,
                "top" to session(WORKING),
                "other" to session(DONE),
                "a" to child("top", at = 1),
                "deep" to child("a", at = 3),
                "b" to child("top", at = 2),
                "elsewhere" to child("other"),
                "ring" to child("ring-2"),
                "ring-2" to child("ring"),
            )
        assertEquals(listOf("deep", "b", "a"), directory.subagents("top").map { it.id })
        assertEquals(listOf("deep"), directory.subagents("a").map { it.id })
        assertTrue(directory.subagents("ring").isEmpty())
    }

    @Test
    fun theListShowsWhoWaitsThenWhoRunsThenTheRest() {
        val directory =
            snapshot(
                project,
                "top" to session(WORKING),
                "done" to child("top"),
                "asks" to child("top", NEEDS_YOU),
                "held" to child("top").copy(hold = SessionHold("Tests run", 9)),
            )
        val runs =
            listOf(
                run(1, content(status = SubagentStatus.RUNNING)),
                run(2, content(status = SubagentStatus.FAILED)),
                run(3, content(status = SubagentStatus.STOPPED)),
            )
        val list = subagentList("top", directory.subagents("top"), runs)
        assertEquals(listOf("asks", "held", "i1", "done", "i3", "i2"), list.map { it.key })
        fun words(from: Int) = pillWords(backgroundRows(emptyList(), list.drop(from)) { it.key })
        assertEquals(PillWords("1 needs you", asks = true), words(0))
        assertEquals(PillWords("2 running", asks = false), words(1))
        assertEquals(PillWords("1 running", asks = false), words(2))
        assertNull(words(3))
    }

    @Test
    fun aRunOfAListedSessionIsNotListedAgain() {
        val directory =
            snapshot(project, "top" to session(WORKING), "a" to child("top", title = "Check tides"))
        val own = run(1, content("agent", name = "Check tides"))
        val other = run(2, content("agent", name = "Check winds"))
        val list = subagentList("top", directory.subagents("top"), listOf(own, other))
        assertEquals(listOf("a", "i2"), list.map { it.key })
        assertEquals("Check tides", own.content.title(setOf("agent")))
        assertEquals("Check the build", content().title(setOf("agent")))
        assertEquals("general-purpose", content("").title(emptySet()))
        assertEquals("Subagent", content("", name = null).title(emptySet()))
    }

    @Test
    fun onlyAUniqueShortenedTitleCanStandForARun() {
        val prefix = "a".repeat(ProtocolLimits.MAX_SUBAGENT_NAME_LENGTH - 1)
        val children =
            snapshot(
                    project,
                    "top" to session(WORKING),
                    "first" to child("top", at = 1, title = "${prefix}BC"),
                    "second" to child("top", at = 2, title = "${prefix}DE"),
                )
                .subagents("top")
        val task = run(1, content("agent", name = "$prefix…"))
        assertTrue(subagentList("top", children, listOf(task)).contains(task))
        assertFalse(subagentList("top", children.take(1), listOf(task)).contains(task))
    }

    @Test
    fun aRenamedChildStillAppearsOnce() {
        val directory =
            snapshot(project, "top" to session(WORKING), "a" to child("top", title = "New"))
        val data =
            Json.parseToJsonElement(
                """{"session":"top","epoch":"e","previous":0,"seq":1,"items":[
                {"id":"run","seq":1,"rev":1,"time":1,"kind":"subagent","name":"Old",
                "description":"agent","child":"a","status":"done","progress":null,
                "result":null,"resultCut":false,"duration":1,"depth":1}]}"""
            )
        val own = readTimelineChange(data.jsonObject).items.single().content as ItemContent.Subagent
        val list =
            subagentList("top", directory.subagents("top"), listOf(run(1, own), run(2, content())))
        assertEquals(listOf("a", "i2"), list.map { it.key })
    }

    @Test
    fun subagentsStartedTogetherShareALine() {
        val items =
            listOf(
                item(1, ItemContent.User("Go")),
                item(2, content()),
                item(3, content()),
                item(4, ItemContent.Agent("a", null, "Both are done", false)),
                item(5, content()),
            )
        val rows = conversationRows(items)
        assertEquals(
            listOf(RowPart.ITEM, RowPart.SUBAGENTS, RowPart.ITEM, RowPart.SUBAGENTS),
            rows.map { it.part },
        )
        assertEquals(listOf("i2", "i3"), rows[1].steps.map { it.id })
        val earlier = listOf(item(0, content())) + items.drop(1)
        assertEquals(rows[1].key, conversationRows(earlier, setOf(rows[1].key)).first().key)
    }

    @Test
    fun theHomeListKeepsSubagentsUnderTheirParentUntilTheyNeedThePerson() {
        val list =
            snapshot(
                project,
                "top" to session(DONE, 5),
                "a" to child("top", WORKING, title = "Tides"),
                "deep" to child("a", WORKING),
                "asks" to child("top", NEEDS_YOU),
                "gone" to session(DONE).copy(archivedAt = 1),
                "orphan" to child("gone"),
                "lost" to child("unknown"),
                "ring" to child("ring-2"),
                "ring-2" to child("ring"),
            )
        val rows = list.sessions().map { HomeRow("m", it) }
        val home = homeList(rows, 0, across = SessionsAcross(mapOf("m" to list)))
        assertEquals(listOf("asks"), home.waiting.map { it.row.id })
        assertEquals(
            listOf("top", "lost", "orphan", "ring", "ring-2"),
            home.recent.map { it.row.id },
        )
        val top = home.recent.first().row
        assertEquals("2 subagents running", top.sentence)
        assertEquals(RowMark.WORKING, top.mark)
        assertTrue(top.label("agent").contains(", 2 subagents running"))
        assertEquals(listOf("a"), homeList(rows, 0, "tides").all.map { it.row.id })
        assertEquals("a", rows.filter { it.row.id == "a" }.nested().single().row.id)
        assertEquals(
            listOf("top"),
            recentSessions(listOf("m" to list), 9).map { it.id },
        )
    }

    @Test
    fun aParentWithRunningSubagentsIsNotAmongTheEarlierOnes() {
        val old = 48 * 60 * 60 * 1000L
        val list = snapshot(project, "top" to session(DONE), "a" to child("top", WORKING))
        assertEquals(listOf("top"), list.home(old).recent.map { it.row.id })
    }
}
