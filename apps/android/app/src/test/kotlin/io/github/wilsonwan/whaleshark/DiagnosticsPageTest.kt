package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.setup.UpdateStage
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Shadows.shadowOf

private val answering = listOf("diagnostics", "record")

class DiagnosticsPageTest : ShellFixture() {
    @Test
    fun fiveOlderServersHaveOneWarningAndOneUpdateButton() = runTest {
        val names = listOf("hub", "mars", "moon", "desk", "shelf")
        for (name in names) {
            val panel = ScriptedPanel()
            panel.updates.stage.value = UpdateStage.Older(asks = false)
            app.panels[name] = panel
        }
        open(*names.map { it to computer().apply { features = emptyList() } }.toTypedArray())
        compose.onNodeWithText("What was slow or failed on your computers lately.").assertExists()
        compose
            .onNodeWithText(
                "desk, hub, mars, moon and shelf have an older server that cannot report this. Update them."
            )
            .assertExists()
        tag("keep-record").assertIsOn()
        tap("server-update-all")
        for (name in names) assertEquals(
            listOf("update"),
            (app.panels.getValue(name) as ScriptedPanel).updates.calls,
        )
    }

    @Test
    fun failedUpdatesKeepTheirReasonsAndRetryButtons() = runTest {
        val names = listOf("mars", "moon")
        val panels = names.associateWith { ScriptedPanel() }
        app.panels.putAll(panels)
        open(*names.map { it to computer().apply { features = emptyList() } }.toTypedArray())
        for ((name, panel) in panels) panel.updates.stage.value =
            UpdateStage.Failed("No room on $name.", asks = false)
        tag("server-update-all").assertDoesNotExist()
        for ((name, panel) in panels) {
            compose.onNodeWithText("No room on $name.").assertExists()
            tag("server-update-$name").assertTextContains("Try again").performClick()
            assertEquals(listOf("update"), panel.updates.calls)
        }
    }

    private val now = System.currentTimeMillis()
    private val sample = SampleDiagnostics(now)

    private fun TestScope.computer(
        report: JsonObject = sample.report(),
        vararg settings: Pair<String, JsonElement>,
        with: List<JsonObject> = listOf(FakeMachine.session("s1")),
    ) =
        FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.settings(*settings)) + with,
            )
            .apply {
                features = answering
                answers("record.report") { report }
                answers("record.export") { params ->
                    buildJsonObject {
                        put("text", "{\"hours\":${params.getValue("hours")}}\n")
                        put("hours", params.getValue("hours"))
                    }
                }
            }

    private suspend fun TestScope.open(vararg computers: Pair<String, FakeMachine>) {
        val fakes = computers.toMap()
        for (fake in fakes.values) fake.connect()
        app.sessions = { connection, project ->
            MachineSessions(
                fakes.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                machineId = connection.entry.id,
                drafts = app.drafts,
                clock = testScheduler.timeSource,
            )
        }
        val entries =
            fakes.keys.map { MachineEntry(it, it, "sam", listOf(Address("$it.example", 22))) }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        val current = shell
        runBlocking { current.load() }
        awaitTag("search")
        flush()
        openSettings("diagnostics")
        flush()
    }

    private fun FakeMachine.asked(method: String = "record.report") =
        calls.filter { it.method == method }.map { it.params.jsonObject }

    private fun ranges(machine: FakeMachine) =
        machine.asked().map { it.getValue("range").jsonPrimitive.content }

    @Test
    fun itOpensOnAllComputersAndSevenDays() = runTest {
        val desk = computer(sample.report(findings = listOf(sample.failed())))
        val shelf = computer(sample.report(findings = listOf(sample.slower)))
        open("desk" to desk, "shelf" to shelf)
        tag("choose-connection").assertContentDescriptionEquals("Connection: All computers")
        tag("range-week").assertIsSelected()
        assertEquals(listOf("week"), ranges(desk))
        assertEquals(
            java.time.ZoneId.systemDefault().id,
            desk.asked().single().getValue("zone").jsonPrimitive.content,
        )
        assertEquals(listOf("week"), ranges(shelf))
        compose.onNodeWithText("Git push failed 6 times on desk").assertExists()
        compose.onNodeWithText("Starting a session takes 2.6 times as long on shelf").assertExists()
        compose.assertNoTelemetry()
    }

    private fun SemanticsNodeInteractionsProvider.assertNoTelemetry() =
        onAllNodes(hasText("telemetry", substring = true, ignoreCase = true)).assertCountEquals(0)

    @Test
    fun aTimeAndAComputerAreChosen() = runTest {
        val desk = computer(sample.report(findings = listOf(sample.failed())))
        val shelf = computer(sample.report(findings = listOf(sample.slower)))
        open("desk" to desk, "shelf" to shelf)
        tap("range-day")
        flush()
        assertEquals(listOf("week", "day"), ranges(desk))
        tap("choose-connection")
        tap("connection-desk")
        flush()
        compose.onNodeWithText("Git push failed 6 times").assertExists()
        tag("finding-1").assertDoesNotExist()
        tag("keep-record").performScrollTo().assertIsOn()
    }

    @Test
    fun aCleanDayCannotClearTheWeekWhileItIsLoading() = runTest {
        val desk = computer()
        open("desk" to desk)
        tap("range-day")
        flush()
        tag("nothing-found").assertTextEquals("Nothing failed or was slow in the last 24 hours.")
        desk.answers("record.report") { sample.report(findings = listOf(sample.failed())) }
        val held = desk.hold("record.report")
        tap("range-week")
        flush()
        tag("nothing-found").assertDoesNotExist()
        tag("diagnostics-reading").assertExists()
        held.complete(Unit)
        flush()
        compose.onNodeWithText("Git push failed 6 times").assertExists()
    }

    @Test
    fun aSlowComputerDoesNotHoldUpTheOthers() = runTest {
        val desk = computer(sample.report(findings = listOf(sample.failed())))
        val shelf = computer()
        val held = shelf.hold("record.report")
        open("desk" to desk, "shelf" to shelf)
        tag("diagnostics-reading").assertTextEquals("Still reading shelf…")
        tag("finding-0").assertExists()
        held.complete(Unit)
        flush()
        tag("diagnostics-reading").assertDoesNotExist()
    }

    @Test
    fun aComputerThatCannotAnswerGetsOneQuietLine() = runTest {
        val desk = computer(sample.report(findings = listOf(sample.failed())))
        val old = computer().apply { features = listOf("record") }
        val away = computer()
        val failing = computer()
        failing.failNext("record.report", "internal", "The record is damaged.")
        val off = computer(settings = arrayOf("keepRecord" to JsonPrimitive(false)))
        open("desk" to desk, "old" to old, "away" to away, "bad" to failing, "off" to off)
        away.disconnect(MachineState.Idle)
        flush()
        compose
            .onNodeWithText("old has an older server that cannot report this. Update it.")
            .assertExists()
        compose.onNodeWithText("away is offline and left out.").assertExists()
        compose.onNodeWithText("bad could not be read. The record is damaged.").assertExists()
        compose.onNodeWithText("The record is off on off.").assertExists()
        assertEquals(emptyList<Any>(), old.asked())
        assertEquals(emptyList<Any>(), off.asked())
        tag("finding-0").assertExists()
        tag("time-chart").assertExists()
    }

    @Test
    fun losingAConnectionClosesTheQuestionAndGroupsTheMissingComputers() = runTest {
        val desk = computer()
        val mars = computer()
        val moon = computer()
        open("desk" to desk, "mars" to mars, "moon" to moon)
        tag("keep-record").performScrollTo().performClick()
        tag("confirm").assertExists()
        mars.disconnect(MachineState.Idle)
        moon.disconnect(MachineState.Idle)
        flush()
        tag("confirm").assertDoesNotExist()
        compose.onNodeWithText("mars and moon are offline and left out.").assertExists()
        for (machine in listOf(desk, mars, moon)) assertTrue(
            machine.asked("settings.update").isEmpty()
        )
    }

    @Test
    fun identicalReadFailuresShareOneLineBelowTheFindings() = runTest {
        val desk = computer(sample.report(findings = listOf(sample.failed())))
        val mars = computer()
        val moon = computer()
        for (machine in listOf(mars, moon)) machine.failNext(
            "record.report",
            "internal",
            "The record is damaged.",
        )
        open("desk" to desk, "mars" to mars, "moon" to moon)
        val problem =
            compose.onNodeWithText("mars and moon could not be read. The record is damaged.")
        assertTrue(
            tag("finding-0").fetchSemanticsNode().boundsInRoot.top <
                problem.fetchSemanticsNode().boundsInRoot.top
        )
    }

    @Test
    fun pullingAsksAgain() = runTest {
        val desk = computer()
        open("desk" to desk)
        tag("diagnostics-page").performTouchInput { swipeDown(startY = top, endY = bottom) }
        flush()
        assertEquals(listOf("week", "week"), ranges(desk))
        val actions =
            tag("diagnostics-page").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        compose.runOnUiThread { actions.single { it.label == "Refresh" }.action() }
        flush()
        assertEquals(3, desk.asked().size)
    }

    @Test
    fun theSwitchTurnsTheRecordOffAndThePageThenShowsOnlyThat() = runTest {
        val desk = computer()
        open("desk" to desk)
        tag("keep-record").performScrollTo().assertIsOn().performClick()
        compose.onNodeWithText("Turn off recording and delete the record on desk?").assertExists()
        tap("confirm")
        flush()
        tag("keep-record").assertIsOff()
        assertEquals(
            JsonObject(mapOf("keepRecord" to JsonPrimitive(false))),
            desk.asked("settings.update").single(),
        )
        tag("record-off").assertTextEquals("The record is off, so there is nothing to show.")
        for (gone in listOf("range-week", "time-chart", "record-save")) tag(gone)
            .assertDoesNotExist()
    }

    @Test
    fun oneQuestionNamesOnlyTheComputersThatCanChange() = runTest {
        val desk = computer()
        val shelf = computer()
        val away = computer()
        open("desk" to desk, "shelf" to shelf, "away" to away)
        away.disconnect(MachineState.Idle)
        flush()
        tap("choose-connection")
        tap("connection-desk")
        tag("keep-record").performScrollTo().assertIsOn().performClick()
        compose
            .onNodeWithText("Turn off recording and delete the record on desk and shelf?")
            .assertExists()
        tap("cancel")
        flush()
        for (machine in listOf(desk, shelf, away)) assertTrue(
            machine.asked("settings.update").isEmpty()
        )
        tap("keep-record")
        tap("confirm")
        flush()
        for (machine in listOf(desk, shelf)) assertEquals(
            JsonPrimitive(false),
            machine.asked("settings.update").single()["keepRecord"],
        )
        assertTrue(away.asked("settings.update").isEmpty())
        compose.onNodeWithText("away is offline and left out.").assertExists()
    }

    @Test
    fun mixedRecordsTurnOnTogetherAndHelpOpensOnce() = runTest {
        val desk = computer()
        val mars = computer(settings = arrayOf("keepRecord" to JsonPrimitive(false)))
        val moon = computer(settings = arrayOf("keepRecord" to JsonPrimitive(false)))
        open("desk" to desk, "mars" to mars, "moon" to moon)
        compose.onNodeWithText("The record is off on mars and moon.").assertExists()
        val help = compose.onNodeWithText("No messages, names or code.", substring = true)
        help.assertDoesNotExist()
        tag("record-help").performScrollTo().performClick()
        help.assertExists()
        tap("record-help")
        help.assertDoesNotExist()
        tag("keep-record")
            .performScrollTo()
            .assertTextContains("Some records are off. Switch on for all connected computers.")
            .performClick()
        flush()
        for (machine in listOf(desk, mars, moon)) assertEquals(
            JsonPrimitive(true),
            machine.asked("settings.update").single()["keepRecord"],
        )
        tag("keep-record").assertIsOn()
    }

    @Test
    fun nothingRecordedIsOneLineWithoutCharts() = runTest {
        open("desk" to computer(sample.nothing()))
        tag("diagnostics-empty").assertTextEquals("Nothing was recorded in this time.")
        tag("time-chart").assertDoesNotExist()
        tag("nothing-found").assertDoesNotExist()
    }

    @Test
    fun nothingFoundIsNotTheSameAsTooLittleToCompare() = runTest {
        open("desk" to computer())
        tag("nothing-found").assertTextEquals("Nothing failed or was slow in the last 7 days.")
        tap("range-day")
        flush()
        tag("nothing-found").assertTextEquals("Nothing failed or was slow in the last 24 hours.")
        tap("range-update")
        flush()
        tag("nothing-found").assertTextEquals("Nothing failed or was slow since the update.")
    }

    @Test
    fun aYoungRecordSaysThatItCannotCompareYet() = runTest {
        open("desk" to computer(sample.report(compared = false)), "shelf" to computer())
        tag("nothing-found")
            .assertTextEquals("Nothing failed. There is too little to compare with yet on desk.")
    }

    @Test
    fun aPressedDayTellsItsOwnTimes() = runTest {
        open("desk" to computer())
        fun totals() = tag("time-totals").onChildren()
        tag("time-column-5")
            .performScrollTo()
            .assert(
                hasContentDescription(
                    "The agent itself 2 h 48 min, Tests 1 h 23 min",
                    substring = true,
                )
            )
        totals()[0].assertTextContains("All 7 days")
        totals()[1].assertTextContains("10 h 33 min")
        tag("time-column-5").performClick().assertIsSelected()
        totals()[1].assertTextContains("2 h 48 min")
        tag("time-column-5").performClick().assertIsNotSelected()
        totals()[0].assertTextContains("All 7 days")
    }

    @Test
    fun aThingSaysHowItComparesWithBefore() = runTest {
        open("desk" to computer())
        fun says(key: String, text: String) =
            tag("thing-$key")
                .performScrollTo()
                .assert(hasContentDescription(text, substring = true))
        says(
            "start_session",
            "Start a session: usually 3.4 s. Starting a session takes 2.6 times as long as before.",
        )
        says("git", "Git: usually 20 ms. The same as before.")
    }

    @Test
    fun askingAnAgentWritesTheFactsAndSendsNothing() = runTest {
        val desk = computer()
        val shelf = computer(sample.report(findings = listOf(sample.failed())))
        open("desk" to desk, "shelf" to shelf)
        tag("ask-agent-0").performScrollTo().performClick()
        flush()
        val draft = app.drafts[DraftKey("shelf", null)]
        assertEquals(
            "Git push failed 6 times. This shows more:\nwhaleshark record check",
            draft.text,
        )
        tag("diagnostics").assertDoesNotExist()
        assertTrue(shelf.asked("sessions.start").isEmpty())
    }

    @Test
    fun askingAnAgentAsksBeforeItReplacesAMessage() = runTest {
        val desk = computer(sample.report(findings = listOf(sample.failed())))
        open("desk" to desk)
        val key = DraftKey("desk", null)
        compose.runOnIdle { app.drafts[key] = Draft("Half a thought") }
        tag("ask-agent-0").performScrollTo().performClick()
        tap("cancel")
        assertEquals("Half a thought", app.drafts[key].text)
        tap("ask-agent-0")
        tap("confirm")
        flush()
        assertTrue(app.drafts[key].text.startsWith("Git push failed 6 times."))
    }

    @Test
    fun aComputerWithoutAProjectCannotTakeTheMessage() = runTest {
        val desk =
            FakeMachine(backgroundScope, listOf(FakeMachine.settings())).apply {
                features = answering
                answers("record.report") { sample.report(findings = listOf(sample.failed())) }
            }
        open("desk" to desk)
        tag("ask-agent-0").performScrollTo().performClick()
        compose.onNodeWithText("Add a folder on desk first.").assertExists()
    }

    @Test
    fun aLongTurnOpensItsStepsAndItsSession() = runTest {
        val turns =
            listOf(
                sample.turn("s1", 3, mapOf("agent" to 20, "tests" to 10)),
                sample.turn("gone", 30, mapOf("agent" to 5)),
            )
        val desk = computer(sample.report(turns = turns))
        desk.answers("sessions.get") {
            buildJsonObject {
                put("epoch", "e")
                putJsonArray("sessions") {}
                putJsonArray("missing") { add("gone") }
            }
        }
        open("desk" to desk)
        flush()
        tag("turn-1").performScrollTo().assertTextContains("A deleted session")
        tag("turn-1").performClick()
        tag("turn-1-steps").assertExists()
        tag("turn-1-open").assertDoesNotExist()
        tag("turn-0").performScrollTo().assertTextContains("30 min").performClick()
        tag("turn-0-steps").onChildren()[0].assertTextContains("The agent itself")
        tag("turn-0-open").performScrollTo().performClick()
        flush()
        tag("conversation").assertExists()
    }

    @Test
    fun theFileHasTheRecordsThatCouldBeReadAndNamesTheOthers() = runTest {
        val desk = computer()
        val shelf = computer()
        val moon = computer(settings = arrayOf("keepRecord" to JsonPrimitive(false)))
        open("desk" to desk, "shelf" to shelf, "moon" to moon)
        shelf.disconnect(MachineState.Idle)
        flush()
        tap("range-day")
        tap("choose-connection")
        tap("connection-moon")
        tag("range-day").assertIsSelected()
        tap("range-week")
        flush()
        tag("record-save").performScrollTo().performClick()
        flush()
        val request = shadowOf(compose.activity).nextStartedActivityForResult
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, request.intent.action)
        assertEquals(recordFileName(now), request.intent.getStringExtra(Intent.EXTRA_TITLE))
        assertEquals(168, desk.asked("record.export").single().getValue("hours").jsonPrimitive.int)
        val place = Uri.parse("content://files.example/record")
        val written = ByteArrayOutputStream()
        shadowOf(compose.activity.contentResolver).registerOutputStream(place, written)
        compose.runOnUiThread {
            compose.activity.activityResultRegistry.dispatchResult(
                request.requestCode,
                Activity.RESULT_OK,
                Intent().setData(place),
            )
        }
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("record-saved").fetchSemanticsNodes().isNotEmpty()
        }
        tag("record-saved").assertTextEquals("The file is without shelf, which could not be read.")
        assertEquals("{\"hours\":168}\n", written.toString())
    }

    @Test
    fun thePageIsFoundByWhatAPersonWouldType() {
        for (word in
            listOf(
                "slow",
                "log",
                "errors",
                "telemetry",
                "performance",
                "crash",
                "closed",
            )) assertTrue(
            word,
            settingsMatches(word).any { it.id == "diagnostics" },
        )
    }

    @Test
    fun thisPhoneSaysThatTheAppDidNotCloseByItself() = runTest {
        open("desk" to computer())
        compose.onNodeWithText("This phone").assertExists()
        tag("diagnostics-not-closed")
            .assertTextEquals("The app did not close by itself in the last seven days.")
        tag("diagnostics-closing").assertDoesNotExist()
    }

    @Test
    fun aReportIsReadAndMarkedWithoutAnyConnection() {
        closedByItself(app)
        openSettings("diagnostics")
        compose.onNodeWithText("Add a connection to see what was slow or failed.").assertExists()
        tag("diagnostics-closing").performScrollTo().assertTextContains("Why the app closed")
        tap("diagnostics-closing")
        awaitTag("closing")
        compose.waitUntil(10_000) { app.closing.report?.seen == true }
        systemBack()
        awaitTag("diagnostics-closing")
    }

    @Test
    fun theReportDoesNotDependOnWhatIsChosen() = runTest {
        val desk = computer()
        val held = desk.hold("record.report")
        closedByItself(app)
        open("desk" to desk, "shelf" to computer())
        tag("diagnostics-closing").assertExists()
        held.complete(Unit)
        tap("range-day")
        tap("choose-connection")
        tap("connection-shelf")
        flush()
        tag("diagnostics-closing").assertExists()
    }

    @Test
    fun theControlsAreLargeEnoughAndHaveNames() = runTest {
        open("desk" to computer(sample.report(findings = listOf(sample.failed()))))
        for (name in listOf("ask-agent-0", "range-week", "record-save")) tag(name)
            .performScrollTo()
            .assertHeightIsAtLeast(androidx.compose.ui.unit.Dp(48f))
    }
}
