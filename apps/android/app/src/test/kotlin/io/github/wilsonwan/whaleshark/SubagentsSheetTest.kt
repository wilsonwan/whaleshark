package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SubagentsSheetTest : ConversationFixture() {
    private val running = 81
    private val done = 82
    private val failed = 83

    private fun subagent(seq: Int, kind: Int, change: JsonObjectBuilder.() -> Unit = {}) =
        JsonObject(example(kind) - "on").changed {
            put("id", "i$seq")
            put("seq", seq)
            put("rev", seq)
            put("time", 1)
            change()
        }

    private fun child(id: String, state: String, title: String) =
        FakeMachine.session(id).let { entity ->
            JsonObject(
                entity +
                    ("data" to
                        entity.getValue("data").jsonObject.changed {
                            put("parent", "s")
                            put("state", state)
                            put("title", title)
                        })
            )
        }

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun press(name: String) {
        tag(name).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }

    private fun openMenuList() {
        compose.onNodeWithContentDescription("Menu").performClick()
        press("menu-subagents")
    }

    @Test
    fun aLineOpensOneSubagentWithItsReport() = runTest {
        open(2, { if (it == 1) row(1) else subagent(2, done) })
        settle()
        tag("subagents").assertContentDescriptionEquals("Subagent: Check the build")
        tag("show-background").assertDoesNotExist()
        press("subagents")
        compose.onAllNodesWithText("Check the build").assertCountEquals(2)
        text("Done 0s").assertExists()
        text("general-purpose · 3 tools · 540 tokens").assertExists()
        await(hasText("The build passed."))
        tag("stop-subagent").assertDoesNotExist()
        text("Report cut short").assertDoesNotExist()
        press("close-subagent")
        tag("subagent-detail").assertDoesNotExist()
    }

    @Test
    fun severalOpenTheirListAndBackReturnsToIt() = runTest {
        open(2, { subagent(it, if (it == 1) done else failed) })
        settle()
        tag("subagents").assertContentDescriptionEquals("2 subagents, 1 failed")
        press("subagents")
        press("subagent-i2")
        text("The build log was missing").assertExists()
        press("subagent-back")
        tag("subagent-i1").assertExists()
        press("close-subagents")
        tag("subagent-list").assertDoesNotExist()
    }

    @Test
    fun aRunningOneIsFoundFromTheMenuAndStops() = runTest {
        val machine = open(1, { subagent(1, running) }) { capabilities("stopSubagent") }
        settle()
        openMenuList()
        press("stop-i1")
        text("Check the build stops where it is. What it has already changed stays.").assertExists()
        press("cancel-stop")
        settle()
        assertFalse(machine.calls.any { it.method == "sessions.stopSubagent" })
        press("stop-i1")
        press("confirm-stop")
        settle()
        tag("stop-i1").assertDoesNotExist()
        tag("subagent-i1")
            .assert(hasAnyDescendant(hasText("Stopped", true)) or hasText("Stopped", true))
        tag("show-background").assertDoesNotExist()
    }

    @Test
    fun aStopThatFailsSaysWhy() = runTest {
        val machine = open(1, { subagent(1, running) }) { capabilities("stopSubagent") }
        machine.failNext("sessions.stopSubagent", "timed_out", "The agent did not confirm")
        settle()
        openMenuList()
        press("stop-i1")
        press("confirm-stop")
        settle()
        text("The agent did not confirm").assertExists()
        tag("stop-i1").assertExists()
    }

    @Test
    fun anAgentThatCannotStopOneOffersNoStop() = runTest {
        open(1, { subagent(1, running) })
        settle()
        openMenuList()
        tag("subagent-i1").assertExists()
        tag("stop-i1").assertDoesNotExist()
    }

    @Test
    fun oneWithItsOwnSessionOpensItAndStopsIt() = runTest {
        val machine =
            open(
                1,
                {
                    subagent(1, running) {
                        put("name", "Tides")
                        put("description", "fake")
                    }
                },
            ) {
                change(child("c", "working", "Tides"))
            }
        settle()
        text("1 running").assertExists()
        tag("subagents").assertContentDescriptionEquals("Subagent: Tides, Running")
        openMenuList()
        tag("subagent-i1").assertDoesNotExist()
        press("stop-c")
        press("confirm-stop")
        settle()
        assertEquals(
            JsonPrimitive("c"),
            machine.calls.last { it.method == "sessions.stop" }.params.jsonObject["session"],
        )
        press("subagent-c")
        assertEquals(listOf("c"), openedSessions)
        press("subagents")
        press("open-subagent")
        assertEquals(listOf("c", "c"), openedSessions)
    }

    @Test
    fun aReportSaysWhichSubagentItIsFrom() = runTest {
        open(
            1,
            {
                row(1).changed {
                    put("text", "All tides are right.")
                    putJsonObject("from") { put("session", "c") }
                }
            },
        ) {
            change(child("c", "done", "Tides"))
        }
        settle()
        await(hasContentDescription("From Tides: All tides are right."))
        tag("message-from").assertExists()
    }

    @Test
    fun aSubagentsSessionLeadsToItsParent() = runTest {
        val machine = open(1)
        machine.change(FakeMachine.session("top"))
        machine.change(
            FakeMachine.session("s").let { entity ->
                JsonObject(
                    entity +
                        ("data" to
                            entity.getValue("data").jsonObject.changed { put("parent", "top") })
                )
            }
        )
        settle()
        text("Subagent of New session").assertExists()
        press("open-parent")
        assertEquals(listOf("top"), openedSessions)
    }

    @Test
    fun lookingFurtherBackFindsTheOlderOnes() = runTest {
        open(900, { if (it in setOf(3, 890)) subagent(it, done) else row(it) })
        settle()
        openMenuList()
        tag("subagent-i3").assertDoesNotExist()
        repeat(4) {
            if (compose.onAllNodesWithTag("look-back").fetchSemanticsNodes().isNotEmpty()) {
                press("look-back")
                settle()
            }
        }
        tag("subagent-i3").assertExists()
        tag("look-back").assertDoesNotExist()
        tag("subagent-i890").assertExists()
    }
}
