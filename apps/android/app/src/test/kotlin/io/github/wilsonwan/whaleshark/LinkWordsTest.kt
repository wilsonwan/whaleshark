package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.checks
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.layer
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.pull
import io.github.wilsonwan.whaleshark.sessions.ScriptedLinks.Companion.stack
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LinkWordsTest {
    private fun links(
        pulls: List<JsonObject>,
        stacks: List<JsonObject> = emptyList(),
    ) =
        SessionLinks.list.result(
            buildJsonObject {
                put("pulls", JsonArray(pulls))
                put(
                    "issues",
                    JsonArray(
                        listOf(ScriptedLinks.issue(206), ScriptedLinks.issue(203, state = "closed"))
                    ),
                )
                put("stacks", JsonArray(stacks))
            }
        )

    private fun status(state: String = "open", block: JsonObjectBuilder.() -> Unit = {}) =
        links(listOf(pull(1, state = state, block = block))).pulls.single().status()

    @Test
    fun aLinkHasTheToneOfWhereItStands() {
        fun check(words: String, tone: LinkTone, status: LinkStatus) {
            assertEquals(words, status.words)
            assertEquals(words, tone, status.tone)
        }
        check("Merged", LinkTone.MERGED, status("merged") { checks("failed") })
        check("Closed", LinkTone.CLOSED, status("closed"))
        check("Checks failed", LinkTone.FAILED, status { checks("failed") })
        check(
            "Waits for your yes",
            LinkTone.WAITING,
            status {
                putJsonObject("checks") {
                    put("summary", "failed")
                    put("held", 1)
                    putJsonObject("counts") {
                        put("failed", 1)
                        put("passed", 0)
                        put("pending", 0)
                        put("skipped", 0)
                    }
                }
            },
        )
        assertEquals("Waits for your yes", checksWords("failed", CheckCounts(0, 1, 0, 0), 1))
        check("Conflicts", LinkTone.FAILED, status { put("conflict", true) })
        check("Waits for your review", LinkTone.WAITING, status { put("reviewRequested", true) })
        check(
            "Changes requested",
            LinkTone.WAITING,
            status { put("review", "changes-requested") },
        )
        check("Ready to merge", LinkTone.READY, status { put("ready", true) })
        check("Draft", LinkTone.QUIET, status("draft"))
        check("Checks running", LinkTone.QUIET, status { checks("pending") })
        check("Open", LinkTone.QUIET, status { put("review", "later") })
        check("Open", LinkTone.QUIET, status("later"))
        assertEquals(
            listOf("Open", "Closed"),
            links(emptyList()).issues.map { it.status().words },
        )
    }

    @Test
    fun theMarkOfASessionIsGreenPurpleOrRedAsOnTheDesktop() {
        fun tone(state: LinkState?, only: String? = null, ready: Boolean = false, pulls: Long = 1) =
            Linked(pulls, 0, state, ready, only).tone
        assertEquals(LinkTone.READY, tone(LinkState.OPEN, "open", ready = true))
        assertEquals(LinkTone.QUIET, tone(LinkState.OPEN, "open"))
        assertEquals(LinkTone.QUIET, tone(LinkState.RUNNING, "draft"))
        assertEquals(LinkTone.MERGED, tone(LinkState.DONE, "merged"))
        assertEquals(LinkTone.CLOSED, tone(LinkState.DONE, "closed"))
        assertEquals(LinkTone.MERGED, tone(LinkState.DONE, pulls = 2))
        assertEquals(LinkTone.FAILED, tone(LinkState.FAILED, "open"))
        assertEquals(LinkTone.WAITING, tone(LinkState.ATTENTION, "open"))
        assertEquals(LinkTone.QUIET, Linked(0, 2, null).tone)
        assertEquals("2 pull requests, ready to merge", Linked(2, 0, LinkState.OPEN, true).label)
    }

    @Test
    fun aStackIsShownWithItsBottomLayerLastAndItsRealSize() {
        val groups =
            links(
                    listOf(
                        pull(9),
                        pull(1) { layer("a", 1, 3) },
                        pull(3) { layer("a", 3, 3) },
                        pull(5) { layer("b", 1, 2) },
                        pull(6) { layer("b", 2, 2) },
                    ),
                    listOf(stack("a", 3, 1, 3), stack("b", 2, 5, 6)),
                )
                .pullGroups()
        assertEquals(3, groups.size)
        assertEquals(9, (groups[0] as PullGroup.Single).pull.number)
        val first = groups[1] as PullGroup.Stack
        assertEquals("Stack of 3 on main", first.heading)
        assertEquals(listOf(3, 1), first.pulls.map { it.number })
        assertEquals("Layer 3 of 3 on main, counted from the bottom", first.place(first.pulls[0]))
        assertEquals(listOf(6, 5), (groups[2] as PullGroup.Stack).pulls.map { it.number })
    }

    @Test
    fun aRowSaysTheCountAndTheState() = runTest {
        fun label(block: JsonObjectBuilder.() -> Unit): String {
            val session = FakeMachine.session("s").sessionData(block)
            val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session))
            backgroundScope.launch { fake.connect() }
            testScheduler.runCurrent()
            return fake.directory.snapshot.value.sessions().single().label("Agent")
        }
        fun links(pulls: Int, issues: Int, state: String?): String = label {
            putJsonObject("links") {
                put("pulls", pulls)
                if (state == "open") put("ready", true)
                put("issues", issues)
                put("state", state)
            }
        }
        assertTrue(links(1, 0, "open").endsWith("1 pull request, ready to merge"))
        assertTrue(links(3, 2, "failed").endsWith(", 3 pull requests, failed"))
        assertTrue(links(50, 0, "attention").endsWith(", 50 pull requests, needs you"))
        assertTrue(links(2, 0, "later").endsWith(", 2 pull requests"))
        assertTrue(links(1, 0, null).endsWith(", 1 pull request"))
        assertFalse("issue" in links(0, 2, "open"))
        assertFalse("pull" in label {})
    }
}
