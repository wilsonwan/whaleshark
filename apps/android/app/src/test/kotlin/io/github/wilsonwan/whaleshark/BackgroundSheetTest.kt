package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class BackgroundSheetTest : ConversationFixture() {
    private val dev = "b0a1c2d3-0001-4000-8000-000000000001"
    private val tests = "b0a1c2d3-0001-4000-8000-000000000002"

    private fun entry(id: String, text: String, end: String? = null, canStop: Boolean = true) =
        buildJsonObject {
            put("id", id)
            put("kind", "command")
            put("text", text)
            put("since", 1)
            put("canStop", canStop)
            if (end != null)
                putJsonObject("end") {
                    put("at", 65_001)
                    put("how", end)
                }
        }

    private fun running(vararg entries: JsonObject) =
        FakeMachine.session("s").let { entity ->
            JsonObject(
                entity +
                    ("data" to
                        entity.getValue("data").jsonObject.changed {
                            put("background", JsonArray(entries.toList()))
                        })
            )
        }

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun press(name: String) {
        tag(name).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }

    private suspend fun TestScope.show(machine: FakeMachine, vararg entries: JsonObject) {
        machine.change(running(*entries))
        settle()
    }

    @Test
    fun thePillStandsOnlyWhileSomethingRuns() = runTest {
        val machine = open(1)
        settle()
        tag("show-background").assertDoesNotExist()
        show(machine, entry(dev, "pnpm dev"), entry(tests, "pnpm test --watch"))
        text("2 running").assertExists()
        show(machine, entry(dev, "pnpm dev", "done"))
        tag("show-background").assertDoesNotExist()
    }

    @Test
    fun theSheetNamesAnIdleShellAndFollowsItsForegroundWithoutCreatingOrAttaching() = runTest {
        val machine =
            open(1) {
                features = listOf(SESSION_PORTS, SESSION_SERVERS, PORT_STREAMS)
                terminals.offer()
                terminals.add("a", "Terminal 2", title = "Shop", session = "s")
                terminals.add("b", "Another session")
                answers("ports.list") { buildJsonObject { putJsonArray("ports") {} } }
                restart()
            }
        settle()
        assertTrue(machine.calls.none { it.method == "ports.list" })
        press("show-background")
        settle()
        tag("background-terminal-a")
            .assertTextContains("Terminal 2")
            .assertTextContains("Ready · Shop")
        tag("background-terminal-b").assertDoesNotExist()
        machine.terminals.foreground("a", "runner")
        settle()
        tag("background-terminal-a").assertTextContains("Running · runner")
        press("background-terminal-a")
        assertEquals("a", sessions.shownTerminals["s"])
        tag("background-list").assertDoesNotExist()
        machine.terminals.exited("a", 0)
        settle()
        press("show-background")
        settle()
        tag("background-terminal-a").assertTextContains("Ended", substring = true)
        assertTrue(
            machine.calls.none {
                it.method in setOf("terminals.create", "terminals.attach", "terminals.close")
            }
        )
    }

    @Test
    fun stoppingAServerLeavesTheSheetAndTheCommandAloneAndRefreshesAllPorts() = runTest {
        var serving = true
        val machine =
            open(1) {
                features = listOf(SESSION_PORTS, SESSION_SERVERS, PORT_STREAMS)
                terminals.offer()
                answers("ports.list") {
                    buildJsonObject {
                        putJsonArray("ports") {
                            if (serving) {
                                for (number in listOf(4321, 4322)) addJsonObject {
                                    put("port", number)
                                    put("program", "site")
                                    put("source", "agent")
                                    put("background", dev)
                                    put("stopToken", "listener-$number")
                                }
                            }
                        }
                    }
                }
                answers("ports.stop") { JsonObject(emptyMap()) }
                restart()
            }
        val held = machine.hold("ports.stop")
        show(machine, entry(dev, "serve"))
        press("show-background")
        settle()
        tag("port-4321").assertTextContains("localhost:4321").assertTextContains("Agent · site")
        tag("stop-server-4321").assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        press("stop-server-4321")
        settle()
        tag("stop-server-4321").assertTextContains("Stopping…").assertIsNotEnabled()
        tag("stop-$dev").assertIsEnabled()
        assertEquals(
            JsonPrimitive("listener-4321"),
            machine.calls.single { it.method == "ports.stop" }.params.jsonObject["stopToken"],
        )
        serving = false
        held.complete(Unit)
        settle()
        tag("port-4321").assertDoesNotExist()
        tag("port-4322").assertDoesNotExist()
        tag("server-status").assertTextContains("Pages will appear", substring = true)
        tag("background-$dev").assertExists()
        assertEquals(2, machine.calls.count { it.method == "ports.list" })
        assertTrue(machine.calls.none { it.method == "sessions.stopBackground" })
    }

    @Test
    @Config(fontScale = 2f)
    fun thePillNeverMovesTheMessageBoxOrCoversTheEnd() = runTest {
        val machine = open(60)
        settle()
        fun box() = tag("message").getUnclippedBoundsInRoot()
        val before = box()
        show(machine, entry(dev, "pnpm dev"))
        assertEquals(before, box())
        val pill = tag("show-background").getUnclippedBoundsInRoot()
        assertTrue(pill.bottom <= before.top)
        assertTrue(text("message 60").getUnclippedBoundsInRoot().bottom <= pill.top)
        tag("jump-latest").assertDoesNotExist()
        show(machine)
        assertEquals(before, box())
    }

    @Test
    fun whatEndsInTheOpenListStaysWithHowItEnded() = runTest {
        val machine = open(1)
        show(machine, entry(dev, "pnpm dev"), entry(tests, "pnpm test --watch"))
        press("show-background")
        show(machine, entry(dev, "pnpm dev"), entry(tests, "pnpm test --watch", "failed"))
        text("Failed 1m 05s").assertExists()
        tag("stop-$tests").assertDoesNotExist()
        press("close-background")
        press("show-background")
        tag("background-$tests").assertDoesNotExist()
        tag("background-$dev").assertExists()
    }

    @Test
    fun stoppingOneAsksNothingAndSaysSoAtOnce() = runTest {
        val machine = open(1)
        machine.answers("sessions.stopBackground") { JsonObject(emptyMap()) }
        val answer = machine.hold("sessions.stopBackground")
        show(machine, entry(dev, "pnpm dev"), entry(tests, "sleep 9", canStop = false))
        press("show-background")
        tag("stop-$tests").assertDoesNotExist()
        press("stop-$dev")
        text("Stopping…").assertExists()
        answer.complete(Unit)
        settle()
        val params = machine.calls.single { it.method == "sessions.stopBackground" }.params
        assertEquals(JsonPrimitive(dev), params.jsonObject["id"])
    }

    @Test
    fun aStopThatFailsSaysWhy() = runTest {
        val machine = open(1)
        machine.failNext("sessions.stopBackground", "timed_out", "The agent did not confirm")
        show(machine, entry(dev, "pnpm dev"))
        press("show-background")
        press("stop-$dev")
        settle()
        text("The agent did not confirm").assertExists()
        tag("stop-$dev").assertExists()
    }

    @Test
    fun aPortOfACommandStandsAtItsRow() = runTest {
        val machine =
            open(1) {
                features = listOf(SESSION_PORTS, PORT_STREAMS)
                restart()
            }
        machine.answers("ports.list") {
            buildJsonObject {
                putJsonArray("ports") {
                    addJsonObject {
                        put("port", 5173)
                        put("background", dev)
                    }
                    addJsonObject { put("port", 8080) }
                }
            }
        }
        show(machine, entry(dev, "pnpm dev"))
        assertTrue(machine.calls.none { it.method == "ports.list" })
        press("show-background")
        settle()
        tag("port-5173").assertExists()
        tag("port-8080").assertDoesNotExist()
        assertEquals(1, machine.calls.count { it.method == "ports.list" })
        press("port-5173")
        tag("background-list").assertDoesNotExist()
    }
}
