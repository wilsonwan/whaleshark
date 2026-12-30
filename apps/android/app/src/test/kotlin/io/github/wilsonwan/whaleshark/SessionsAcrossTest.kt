package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.RESTART_AGENT
import io.github.wilsonwan.whaleshark.protocol.SessionState.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val KILN = "1f0e2d3c-4b5a-4968-8778-695a4b3c2d1e"
private const val LAMP = "8c3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5"
private const val ATTIC = "9d3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5"

class SessionsAcrossTest {
    private val automation = "automation" to EntityData.Schedule(true, null, 0, null)
    private val run = session(DONE).copy(schedule = "automation")

    /** The list of the person with these sessions on Kiln, on Lamp and on Attic. */
    private fun list(
        kiln: List<Pair<String, EntityData>>,
        lamp: List<Pair<String, EntityData>>,
        attic: List<Pair<String, EntityData>> = emptyList(),
        now: Long = 100,
        search: String = "",
        hidden: Set<String> = emptySet(),
        ids: Map<String, String> = mapOf("k" to KILN, "l" to LAMP, "a" to ATTIC),
    ): HomeList {
        val directories =
            mapOf("k" to kiln, "l" to lamp, "a" to attic).mapValues { (_, all) ->
                snapshot(*all.toTypedArray())
            }
        val rows =
            (directories - hidden).flatMap { (connection, directory) ->
                directory.sessions(all = search.isNotEmpty()).map { HomeRow(connection, it) }
            }
        return homeList(rows, now, search, SessionsAcross(directories, ids))
    }

    private fun EntityData.Session.by(computer: String, session: String) =
        copy(startedBy = "away-from:$computer:$session")

    private fun List<HomeRow>.told() = map { it.key to it.starter }

    @Test
    fun aStarterVisibleThroughTwoConnectionsUsesTheConnectedOne() {
        val top = snapshot("top" to session(DONE))
        val old = HomeSource("old", "Kiln", MachineIcon.SERVER, null, top, computer = KILN)
        val live = old.copy(id = "live", state = connected)
        val child = snapshot("child" to session(WORKING).by(KILN, "top"))
        val lamp = HomeSource("l", "Lamp", MachineIcon.SERVER, connected, child, computer = LAMP)
        val across = listOf(old, live, lamp).across()
        assertEquals(listOf(SessionAt("live", "top")), across.above(SessionAt("l", "child")))
    }

    @Test
    fun aRowStandsBelowTheOneThatStartedItOnAnotherComputer() {
        val kiln = listOf("top" to session(DONE, 5, title = "Top"), "other" to session(DONE, 9))
        val lamp =
            listOf(
                "old" to session(DONE, 20).by(KILN, "top"),
                "new" to session(WORKING, 30, title = "On top").by(KILN, "top"),
                "own" to session(DONE, 7),
            )
        assertEquals(
            listOf(
                "k/other" to null,
                "l/own" to null,
                "k/top" to null,
                "l/new" to "Top",
                "l/old" to "Top",
            ),
            list(kiln, lamp).recent.told(),
        )
        assertTrue(list(kiln, lamp, ids = emptyMap()).all.all { it.starter == null })
        assertEquals(
            listOf("l/new" to null, "k/top" to null),
            list(kiln, lamp, search = "top").all.told(),
        )
    }

    @Test
    fun aRowWhoseStarterIsNotListedStandsByItself() {
        val kiln = listOf("gone" to session(DONE).copy(archivedAt = 1), "top" to session(DONE))
        val lamp =
            listOf(
                "a" to session(DONE, 5).by(KILN, "gone"),
                "b" to session(DONE, 4).by(KILN, "unknown"),
                "c" to session(DONE, 3).by("00000000-0000-4000-8000-000000000000", "top"),
                "d" to session(DONE, 2).by(LAMP, "a"),
                "e" to session(DONE, 1).copy(startedBy = "a"),
                "f" to session(DONE, 0).by(KILN, "top"),
            )
        assertTrue("l/a" to null in list(kiln, lamp).recent.told())
        val recent = list(kiln, lamp, hidden = setOf("k")).all.filter { it.connection == "l" }
        assertEquals(listOf("a", "b", "c", "d", "e", "f"), recent.map { it.row.id })
        assertTrue(recent.all { it.starter == null })
    }

    @Test
    fun snoozingTheRemoteSessionMovesOnlyThatSessionUntilItWakes() {
        val kiln = listOf("top" to session(DONE, title = "Top"))
        val lamp = listOf("away" to session(DONE).by(KILN, "top").copy(snoozedUntil = 200))
        val asleep = list(kiln, lamp)
        assertEquals(listOf("l/away" to null), asleep.snoozed.told())
        assertEquals(listOf("k/top" to null), asleep.recent.told())
        assertEquals(
            listOf("k/top" to null, "l/away" to "Top"),
            list(kiln, lamp, now = 200).recent.told(),
        )
    }

    @Test
    fun snoozingTheStarterLeavesTheRemoteSessionInRecent() {
        val top = session(DONE, title = "Top")
        val lamp = listOf("away" to session(WORKING).by(KILN, "top"))
        val asleep = list(listOf("top" to top.copy(snoozedUntil = 200)), lamp)
        assertEquals(listOf("l/away" to null), asleep.recent.told())
        assertEquals(listOf("k/top" to null), asleep.snoozed.told())
        assertEquals(
            listOf("k/top" to null, "l/away" to "Top"),
            list(listOf("top" to top), lamp).recent.told(),
        )
    }

    @Test
    fun rowsThatStartedEachOtherAllStay() {
        val list =
            list(
                listOf(automation, "a" to run.copy(kept = true).by(LAMP, "b")),
                listOf(automation, "b" to run.copy(kept = true).by(KILN, "a")),
            )
        assertEquals(setOf("k/a" to null, "l/b" to null), list.recent.told().toSet())
    }

    @Test
    fun oneThatASubagentStartedStandsBelowTheListedSessionAboveIt() {
        val list =
            list(
                listOf(
                    "top" to session(DONE, title = "Top"),
                    "sub" to session(DONE).copy(parent = "top"),
                ),
                listOf("away" to session(WORKING).by(KILN, "sub")),
            )
        assertEquals(listOf("k/top" to null, "l/away" to "Top"), list.recent.told())
        assertEquals(0, list.recent.first().row.subagents)
    }

    @Test
    fun oneThatNeedsThePersonIsAmongThoseThatDo() {
        val list =
            list(
                listOf("top" to session(DONE)),
                listOf("asks" to session(NEEDS_YOU).by(KILN, "top")),
            )
        assertEquals(listOf("l/asks" to null), list.waiting.told())
        assertEquals(listOf("k/top" to null), list.recent.told())
    }

    @Test
    fun aStarterIsNotEarlierWhileOneBelowItIsNot() {
        fun list(state: EntityData.Session) =
            list(
                listOf("top" to session(DONE)),
                listOf("away" to state.by(KILN, "top")),
                now = 48 * 60 * 60 * 1000L,
            )
        assertEquals(listOf("k/top", "l/away"), list(session(WORKING)).recent.map { it.key })
        assertEquals(listOf("k/top", "l/away"), list(session(DONE)).earlier.map { it.key })
    }

    @Test
    fun whatARunStartedOnAnotherComputerIsNotAmongThePersonsOwn() {
        val kiln = listOf(automation, "run" to run, "helper" to session(DONE).copy(parent = "run"))
        val lamp =
            listOf(
                "direct" to session(WORKING, title = "Direct").by(KILN, "run"),
                "below" to session(DONE).copy(parent = "direct"),
                "helped" to session(DONE).by(KILN, "helper"),
                "mine" to session(DONE),
            )
        val attic = listOf("further" to session(DONE).by(LAMP, "below"))
        assertEquals(listOf("l/mine"), list(kiln, lamp, attic).all.map { it.key })
        assertEquals(
            listOf("l/mine"),
            list(kiln, lamp, attic, hidden = setOf("k")).all.map { it.key },
        )
        assertEquals(
            listOf("l/direct"),
            list(kiln, lamp, attic, search = "direct").all.map { it.key },
        )
    }

    @Test
    fun whatAKeptRunStartedIsThePersonsOwnToo() {
        val list =
            list(
                listOf(automation, "run" to run.copy(kept = true)),
                listOf("away" to session(DONE).by(KILN, "run")),
                listOf("further" to session(DONE).by(LAMP, "away")),
            )
        assertEquals(listOf("k/run", "l/away", "a/further"), list.recent.map { it.key })
    }

    @Test
    fun oneOfARunStaysWhileItNeedsThePerson() {
        val list =
            list(
                listOf(automation, "run" to run),
                listOf(
                    "away" to session(DONE).by(KILN, "run"),
                    "asks" to session(NEEDS_YOU).copy(parent = "away"),
                ),
                listOf("asks" to session(NEEDS_YOU).by(KILN, "run")),
            )
        assertEquals(setOf("l/asks", "a/asks"), list.waiting.map { it.key }.toSet())
        assertEquals(2, list.all.size)
    }

    @Test
    fun aLoopEndsAndNothingOwnsIt() {
        val list =
            list(
                listOf("a" to session(DONE).by(LAMP, "b")),
                listOf("b" to session(DONE).by(ATTIC, "c")),
                listOf("c" to session(DONE).by(KILN, "a"), "d" to session(DONE).by(KILN, "a")),
            )
        assertEquals(setOf("k/a", "l/b", "a/c", "a/d"), list.recent.map { it.key }.toSet())
        assertTrue(list.all.all { it.starter == null })
    }

    @Test
    fun theWayUpGoesOverAtMostEightComputers() {
        val ids = (0..8).associate { "$it" to "00000000-0000-4000-8000-00000000000$it" }
        val directories =
            ids.keys.associateWith { id ->
                val next = ids["${id.toInt() + 1}"]
                snapshot("s" to if (next == null) session(DONE) else session(DONE).by(next, "s"))
            }
        val across = SessionsAcross(directories, ids)
        assertEquals(7, across.above(SessionAt("1", "s"))?.size)
        assertNull(across.above(SessionAt("0", "s")))
    }
}

class SessionsAcrossListTest : ComputersFixture() {
    private fun machine(name: String, id: String) = buildJsonObject {
        put("id", "server")
        put("seq", 5)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            put("hostName", name.lowercase())
            put("icon", "")
            put("serverId", id)
        }
    }

    private fun session(
        id: String,
        title: String,
        change: JsonObjectBuilder.() -> Unit = {},
    ) =
        FakeMachine.session(id).sessionData {
            put("title", title)
            put("lastActivity", System.currentTimeMillis())
            change()
        }

    private suspend fun TestScope.open(
        kiln: List<JsonObject> = emptyList(),
        lamp: List<JsonObject> = emptyList(),
        prepare: FakeMachine.() -> Unit = {},
    ): Map<String, FakeMachine> {
        val fakes =
            computers(
                "Kiln" to
                    listOf(
                        machine("Kiln", KILN),
                        FakeMachine.project(),
                        session("top", "Fix the build"),
                    ) + kiln,
                "Lamp" to
                    listOf(
                        machine("Lamp", LAMP),
                        FakeMachine.project(),
                        session("away", "Try it on Lamp") {
                            put("startedBy", "away-from:$KILN:top")
                        },
                    ) + lamp,
                prepare = prepare,
            )
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shell.machines.value.orEmpty().count { it.serverId != null } == 2
        }
        settle()
        return fakes
    }

    private suspend fun TestScope.openRestartMenu(): Map<String, FakeMachine> {
        val fakes = open { features += RESTART_AGENT }
        tap("session-top")
        loaded("message")
        press("menu-Fix the build")
        tag("menu-restart-agent").assertIsEnabled()
        return fakes
    }

    private fun workingAway(starter: String) =
        session("away", "Try it on Lamp") {
            put("startedBy", "away-from:$starter:top")
            put("state", "working")
        }

    private fun remoteRun() =
        example(81).changed {
            put("seq", 1)
            put("rev", 1)
            putJsonObject("on") {
                put("computer", LAMP)
                put("name", "Lamp")
                put("session", "away")
            }
        }

    @Test
    fun restartWaitsForARemoteSubagentOutsideTheLoadedPage() = runTest {
        val fakes = open { features += RESTART_AGENT }
        val kiln = fakes.getValue("Kiln")
        val lamp = fakes.getValue("Lamp")
        val parent = session("top", "Fix the build")
        lamp.change(workingAway(KILN))
        val messages =
            Array(60) { index ->
                val seq = index + 2
                buildJsonObject {
                    put("kind", "user")
                    put("id", "message-$seq")
                    put("seq", seq)
                    put("rev", seq)
                    put("time", seq)
                    put("text", "Message $seq")
                }
            }
        kiln.publish("top", remoteRun(), *messages)
        kiln.change(parent.sessionData { put("hasRunningSubagents", true) })
        settle()
        tap("session-top")
        loaded("message")
        val owner = shell.machines.value!!.single { it.serverId == KILN }.sessions!!
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            owner.timeline.value?.snapshot?.value?.older == true
        }
        press("menu-Fix the build")
        val page = owner.timeline.value!!.snapshot.value
        assertTrue(page.older)
        assertEquals(61L, page.items.last().seq)
        assertTrue(page.subagents.isEmpty())
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Wait for subagents to finish.")
        lamp.drop()
        settle()
        tag("menu-restart-agent").assertIsNotEnabled()
        kiln.change(parent)
        settle()
        tag("menu-restart-agent").assertIsEnabled()
        assertTrue(kiln.params("sessions.restartAgent").isEmpty())
    }

    @Test
    fun restartDoesNotWaitForAnIndependentSessionStartedOnAnotherComputer() = runTest {
        val fakes = openRestartMenu()
        fakes.getValue("Lamp").change(workingAway(KILN))
        settle()
        tag("menu-restart-agent").assertIsEnabled()
    }

    @Test
    fun restartFollowsTheChildOnTheOtherComputerWhileTheMenuIsOpen() = runTest {
        val fakes = openRestartMenu()
        val lamp = fakes.getValue("Lamp")
        val kiln = fakes.getValue("Kiln")
        lamp.change(workingAway(ATTIC))
        settle()
        tag("menu-restart-agent").assertIsEnabled()
        val run = remoteRun()
        lamp.change(workingAway(KILN))
        kiln.publish("top", run)
        settle()
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Wait for subagents to finish.")
        lamp.drop()
        settle()
        tag("menu-restart-agent").assertIsNotEnabled()
        kiln.publish(
            "top",
            run.changed {
                put("rev", 2)
                put("status", "done")
                put("duration", 20)
            },
        )
        settle()
        tag("menu-restart-agent").assertIsEnabled()
        assertTrue(kiln.params("sessions.restartAgent").isEmpty())
    }

    @Test
    fun theRowIsOneLevelInAndSaysItsComputerAlsoWhileThatIsAway() = runTest {
        val fakes = open()
        val top = tag("session-top").getUnclippedBoundsInRoot()
        val away = tag("session-away").getUnclippedBoundsInRoot()
        assertTrue(away.left > top.left)
        assertEquals(top.right, away.right)
        assertTrue(away.top >= top.bottom)
        tag("session-away")
            .assert(hasContentDescription("on Lamp, started by Fix the build", substring = true))
        compose.onNodeWithText("Lamp · Demo", useUnmergedTree = true).assertExists()
        fakes.getValue("Lamp").drop()
        settle()
        tag("session-away").assert(hasContentDescription("Lamp is not connected", substring = true))
        compose.onNodeWithTag("row-away", useUnmergedTree = true).assertExists()
        assertEquals(away.left, tag("session-away").getUnclippedBoundsInRoot().left)
    }

    @Test
    fun theArchivedOnesOfARunOnAnotherComputerAreLeftOut() = runTest {
        val automation = buildJsonObject {
            put("id", "automation")
            put("seq", 1)
            put("kind", "schedule")
            putJsonObject("data") {
                put("enabled", true)
                put("nextDueAt", JsonNull)
                put("updatedAt", 1)
                put("lastRun", JsonNull)
            }
        }
        open(
            kiln = listOf(automation, session("run", "Nightly") { put("schedule", "automation") }),
            lamp =
                listOf(
                    session("of-run", "Of the run") {
                        put("startedBy", "away-from:$KILN:run")
                        put("archivedAt", 1)
                    },
                    session("of-mine", "Of mine") {
                        put("startedBy", "away-from:$KILN:top")
                        put("archivedAt", 1)
                    },
                ),
        )
        compose.runOnIdle {
            shell.machines.value.orEmpty().last().sessions!!.archives.open()
        }
        settle()
        tag("session-of-mine").assertExists()
        tag("session-of-run").assertDoesNotExist()
    }
}
