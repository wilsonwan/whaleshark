package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.RESTART_AGENT
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val LAMP = "8c3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5"

class AwaySubagentTest : ConversationFixture() {
    private val opened = mutableListOf<String>()

    private fun subagent(
        seq: Int,
        status: String = "running",
        change: JsonObjectBuilder.() -> Unit = {},
    ) =
        example(if (status == "running") 81 else 82).changed {
            put("id", "i$seq")
            put("seq", seq)
            put("rev", seq)
            put("time", 1)
            put("name", "Try it on Lamp")
            put("description", "fake")
            putJsonObject("on") {
                put("computer", LAMP)
                put("name", "Lamp")
                put("session", "there")
            }
            change()
        }

    /** The conversation, in an app that also knows Lamp with [sessions]. */
    private suspend fun TestScope.openBeside(
        vararg sessions: String,
        rowAt: (Int) -> JsonObject = { subagent(it) },
        count: Int = 1,
        offlineFirst: Boolean = false,
    ): FakeMachine {
        suspend fun link(id: String): Pair<FakeMachine, Machine> {
            val lamp =
                FakeMachine(
                    backgroundScope,
                    listOf(FakeMachine.project()) + sessions.map { FakeMachine.session(it) },
                )
            lamp.connect()
            val machine =
                Machine(
                    MachineEntry(id, "Lamp", "sam", listOf(Address("lamp.example", 22))),
                    "Lamp",
                    null,
                    MutableStateFlow(null),
                    MachineSessions(
                        lamp,
                        "Lamp",
                        backgroundScope,
                        MutableStateFlow(null),
                        StandardTestDispatcher(testScheduler),
                        machineId = id,
                        clock = testScheduler.timeSource,
                    ),
                    null,
                    null,
                    MachineIcon.SERVER,
                    LAMP,
                )
            return lamp to machine
        }
        val (lamp, machine) = link("l")
        val servers =
            if (offlineFirst) {
                val (old, other) = link("old")
                old.drop()
                listOf(other, machine)
            } else listOf(machine)
        val doors =
            ProjectDoors(
                { _, _ -> },
                { connection, id -> opened += "$connection/$id" },
                { _, _, _ -> },
            )
        around = { content ->
            CompositionLocalProvider(
                LocalServers provides servers,
                LocalProjectDoors provides doors,
            ) {
                content()
            }
        }
        open(count, rowAt)
        settle()
        return lamp
    }

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun press(name: String) {
        tag(name).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }

    @Test
    fun moveLinesOpenEvenAnArchivedSessionAndExplainWhenDisconnected() = runTest {
        val lamp =
            openBeside(
                rowAt = { seq ->
                    example(87).changed {
                        put("seq", seq)
                        put("rev", seq)
                        put("computer", LAMP)
                        put("name", "Lamp")
                        put("session", "there")
                    }
                }
            )
        tag("move-line").assertTextContains("Moved from Lamp · Code didn’t come along")
        press("move-line")
        assertEquals(listOf("l/there"), opened)
        lamp.drop()
        settle()
        press("move-line")
        compose.onNodeWithText("Lamp is not connected.").assertExists()
        assertEquals(1, opened.size)
    }

    private fun report(seq: Int) =
        row(seq).changed {
            put("text", "It works.")
            putJsonObject("from") { put("session", "away-for:$LAMP:there") }
        }

    @Test
    fun aMessageOfASessionThereNamesAndOpensIt() = runTest {
        openBeside("there", rowAt = ::report)
        await(hasContentDescription("From New session: It works."))
        press("message-from")
        assertEquals(listOf("l/there"), opened)
    }

    @Test
    fun aMessageOfAnUnknownSessionThereOpensNothing() = runTest {
        openBeside("another", rowAt = ::report)
        await(hasContentDescription("From a session on another computer: It works."))
        tag("message-from").assertHasNoClickAction()
    }

    @Test
    fun questionRecordsFollowTheOtherComputerEvenWhenSessionIdsMatch() = runTest {
        val lamp =
            openBeside(
                count = 2,
                rowAt = { seq ->
                    if (seq == 1) questionRecord(45, seq, "away-from:$LAMP:s")
                    else questionRecord(47, seq, "away-for:$LAMP:s")
                },
            )
        fun record(who: String): SemanticsNodeInteraction {
            val line = hasContentDescription("$who · Which test runner should the package use?")
            await(line)
            return compose.onNode(line)
        }
        record("Answered by an agent").performClick()
        text("Answered by an agent").assertHasNoClickAction()
        val there = FakeMachine.session("s")
        lamp.change(there.sessionData { put("title", "s") })
        settle()
        text("Answered by an agent").assertHasClickAction()
        lamp.change(there.sessionData { put("title", "Design review") })
        settle()
        record("Answered by Design review").assertExists()
        val link = text("Answered by Design review").performScrollTo()
        assertEquals(
            "Open session",
            link.fetchSemanticsNode().config[SemanticsActions.OnClick].label,
        )
        link.performClick()
        tag("record-sheet").assertDoesNotExist()
        assertEquals(listOf("l/s"), opened)

        record("Dismissed by Design review").performClick()
        lamp.removeSession("s")
        settle()
        record("Dismissed by an agent").assertExists()
        text("Dismissed by an agent").assertHasNoClickAction()
        lamp.change(there.sessionData { put("title", "Final review") })
        settle()
        text("Dismissed by Final review").performScrollTo().performClick()
        tag("record-sheet").assertDoesNotExist()
        assertEquals(listOf("l/s", "l/s"), opened)
        assertTrue(openedSessions.isEmpty())
    }

    @Test
    fun restartWaitsForTheRemoteRunEvenWithoutAConnectionToThatComputer() = runTest {
        val fake =
            open(1, { subagent(it) }) {
                drop()
                features += RESTART_AGENT
                connect()
            }
        settle()
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Wait for subagents to finish.")
        fake.publish("s", subagent(1, "done") { put("rev", 2) })
        settle()
        tag("menu-restart-agent").assertIsEnabled()
        assertTrue(fake.params("sessions.restartAgent").isEmpty())
    }

    @Test
    fun theLineNamesTheComputerAndOpensTheSessionThere() = runTest {
        openBeside("there")
        tag("subagents").assertContentDescriptionEquals("Subagent: Try it on Lamp, Lamp, Running")
        press("subagents")
        assertEquals(listOf("l/there"), opened)
        tag("subagent-detail").assertDoesNotExist()
        assertTrue(openedSessions.isEmpty())
    }

    @Test
    fun theLineOfARunningOneSaysThatItsComputerIsAway() = runTest {
        val lamp = openBeside("there")
        lamp.drop()
        settle()
        tag("subagents")
            .assertContentDescriptionEquals("Subagent: Try it on Lamp, Lamp is away, Running")
            .assertHasClickAction()
    }

    @Test
    fun oneThatEndedDoesNotSayThatItsComputerIsAway() = runTest {
        val lamp = openBeside("there", rowAt = { subagent(it, "done") })
        lamp.drop()
        settle()
        tag("subagents").assertContentDescriptionEquals("Subagent: Try it on Lamp, Lamp")
    }

    @Test
    fun theLineIsPlainWithoutTheSession() = runTest {
        openBeside("another")
        tag("subagents")
            .assertContentDescriptionEquals("Subagent: Try it on Lamp, Lamp, Running")
            .assertHasNoClickAction()
    }

    @Test
    fun eachOnAnotherComputerHasALineOfItsOwn() = runTest {
        openBeside("there", count = 3)
        compose.onAllNodesWithTag("subagents").assertCountEquals(3)
    }

    @Test
    fun theListShowsItsNameAndStopsAndOpensItThere() = runTest {
        val lamp = openBeside("there")
        compose.onNodeWithContentDescription("Menu").performClick()
        press("menu-subagents")
        tag("subagent-i1")
            .assert(hasText("Try it on Lamp") or hasAnyDescendant(hasText("Try it on Lamp")))
        press("stop-i1")
        press("confirm-stop")
        settle()
        assertEquals(
            JsonPrimitive("there"),
            lamp.calls.single { it.method == "sessions.stop" }.params.jsonObject["session"],
        )
        press("subagent-i1")
        press("open-subagent")
        assertEquals(listOf("l/there"), opened)
    }

    @Test
    fun aSecondConnectionCanStopTheSubagentWhenTheFirstIsAway() = runTest {
        openBeside("there", offlineFirst = true)
        compose.onNodeWithContentDescription("Menu").performClick()
        press("menu-subagents")
        tag("stop-i1").assertExists()
    }

    @Test
    fun theListOffersNoStopWhileTheComputerIsAway() = runTest {
        openBeside("there").drop()
        settle()
        compose.onNodeWithContentDescription("Menu").performClick()
        press("menu-subagents")
        tag("subagent-i1").assertExists()
        tag("stop-i1").assertDoesNotExist()
    }
}
