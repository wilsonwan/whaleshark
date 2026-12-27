package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.KEEP_RUNS
import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import io.github.wilsonwan.whaleshark.protocol.PROJECT_RELOCATION
import io.github.wilsonwan.whaleshark.protocol.keepSession
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedSchedules
import io.github.wilsonwan.whaleshark.theme.automationTemplates
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class AutomationsScreenTest : ShellFixture() {
    private val hour = 3_600_000L
    private val now = System.currentTimeMillis()

    private fun id(name: String) = ScriptedSchedules.id(name)

    private fun TestScope.settle() = repeat(4) { flush() }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun FakeMachine.usual() {
        automations(
            schedules.add(
                "failed",
                "Nightly report",
                runs =
                    listOf(
                        ScriptedSchedules.run("r2", "failed", now - hour, "The project is gone"),
                        ScriptedSchedules.run("r1", "started", now - 25 * hour, session = "s"),
                    ),
            ),
            schedules.add(
                "ended",
                "Follow up",
                enabled = false,
                disabledReason = "its session no longer exists",
                target = ScriptedSchedules.continues("gone"),
            ),
            schedules.add("good", "Morning briefing", prompt = "Tell me what changed."),
            schedules.add("off", "Old check", enabled = false),
        )
    }

    private suspend fun TestScope.open(
        extra: List<JsonObject> = emptyList(),
        prepare: FakeMachine.() -> Unit,
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s")) + extra,
            )
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        tap("place-AUTOMATIONS")
        settle()
        return fake
    }

    private fun top(name: String) =
        tag("automation-${id(name)}").fetchSemanticsNode().positionInRoot.y

    @Test
    fun aFailedRefreshHidesTheOldPromptUntilRetry() = runTest {
        val fake = open { usual() }
        tap("automation-${id("good")}")
        settle()
        tag("automation-prompt").assertTextEquals("Tell me what changed.")
        fake.failNext("schedules.get", "busy_now", "Try later")
        fake.change(fake.schedules.edit("good", mapOf("prompt" to JsonPrimitive("Check builds."))))
        settle()
        tag("automation-prompt").assertDoesNotExist()
        tag("automation-run").assertIsNotEnabled()
        tap("automation-retry")
        settle()
        tag("automation-prompt").assertTextEquals("Check builds.")
        tag("automation-run").assertIsEnabled()
    }

    @Test
    fun unreadDetailsKeepTheReasonInTheList() = runTest {
        open {
            automations(schedules.add("morning"))
            failNext("schedules.get", "busy_now", "The server is stopping.")
        }
        text("Could not load the details of this automation. The server is stopping.")
            .assertExists()
    }

    @Test
    fun theListPutsTroubleFirstAndTheSwitchTurnsOneOff() = runTest {
        val fake = open { usual() }
        text("Needs attention").assertExists()
        assertTrue(top("failed") < top("good") && top("ended") < top("good"))
        assertTrue(top("good") < top("off"))
        tag("automation-${id("failed")}")
            .assert(hasText("Nightly report"))
            .assert(hasText("Demo"))
            .assert(hasText("Failed 1h ago", substring = true))
        tag("automation-${id("ended")}")
            .assert(hasText("Turned off: its session no longer exists", substring = true))

        val held = fake.hold("schedules.update")
        tap("automation-switch-${id("good")}")
        settle()
        tag("automation-switch-${id("good")}").assertIsOff().assertIsNotEnabled()
        held.complete(Unit)
        settle()
        tag("automation-switch-${id("good")}").assertIsOff().assertIsEnabled()
        assertEquals(JsonPrimitive(false), fake.params("schedules.update").single()["enabled"])

        fake.failNext("schedules.update", "busy_now", "The server is stopping.")
        tap("automation-switch-${id("good")}")
        settle()
        tag("automation-switch-${id("good")}").assertIsOff()
        tag("automation-failure").assertTextEquals("The server is stopping.")
        assertControls()
    }

    private fun started(name: String, automation: String, created: Long, state: String) =
        JsonObject(
            FakeMachine.session(name).let { session ->
                session +
                    ("data" to
                        JsonObject(
                            session.getValue("data").jsonObject +
                                mapOf(
                                    "schedule" to JsonPrimitive(id(automation)),
                                    "created" to JsonPrimitive(created),
                                    "state" to JsonPrimitive(state),
                                )
                        ))
            }
        )

    @Test
    fun reopeningFindsAnArchivedFailedRun() = runTest {
        val at = now - hour
        val run = ScriptedSchedules.run("r", "started", at, session = "past")
        val past = started("past", "broken", at, "error")
        val data = past.getValue("data").jsonObject + ("archivedAt" to JsonPrimitive(now))
        open(listOf(JsonObject(past + ("data" to JsonObject(data))))) {
            automations(schedules.add("broken", runs = listOf(run)))
        }
        tag("automation-${id("broken")}").assert(hasText("Failed 1h ago", substring = true))
    }

    @Test
    fun aMessageSentToABusySessionSaysSentInTheListAndHistory() = runTest {
        val run = ScriptedSchedules.run("r", "sent", now - hour, session = "s")
        val fake = open {
            automations(
                schedules.add(
                    "report",
                    "Weekly report",
                    target = ScriptedSchedules.continues("s"),
                    runs = listOf(run),
                )
            )
        }
        fake.change(started("s", "other", now - 2 * hour, "working"))
        fake.setQueue("s", listOf(queued(text = "Look at the open issues.")))
        settle()
        val row = tag("automation-${id("report")}")
        val sent = hasText("Sent 1h ago", substring = true)
        row.assert(sent)
        fake.change(started("previous", "report", now - 3 * hour, "working"))
        settle()
        row.assert(sent).assert(hasText("Working", substring = true))
        fake.change(started("previous", "report", now - 3 * hour, "needs-you").waiting())
        settle()
        text("Needs attention").assertExists()
        row.assert(sent).assert(hasText("Needs you", substring = true)).performClick()
        settle()
        tag("automation-page").performScrollToNode(hasTestTag("run-${id("r")}"))
        tag("run-${id("r")}").assert(hasText("Sent"))
    }

    @Test
    fun earlierWorkDoesNotHideTheLatestResult() = runTest {
        val fake = open {
            fun runs(outcome: String) = listOf(ScriptedSchedules.run("r", outcome, now - hour))
            automations(
                schedules.add("check", runs = runs("failed")),
                schedules.add("next", runs = runs("started")),
            )
        }
        fake.change(started("first", "check", now - 2 * hour, "working"))
        fake.change(started("second", "next", now - 2 * hour, "working"))
        settle()
        val working = hasText("Working", substring = true)
        tag("automation-${id("check")}").assert(working).assert(hasText("Failed", substring = true))
        val row = tag("automation-${id("next")}")
        row.assert(working).assert(hasText("Started", substring = true))
        fake.change(started("latest", "next", now - hour, "needs-you").waiting())
        settle()
        row.assert(working).assert(hasText("Needs you", substring = true))
    }

    @Test
    fun theListSaysHowTheSessionOfTheLastRunGoes() = runTest {
        val runs = listOf(ScriptedSchedules.run("r", "started", now - hour))
        val fake = open {
            automations(
                schedules.add("broken", runs = runs),
                schedules.add("busy", runs = runs),
                schedules.add("gone", runs = runs),
            )
        }
        fake.change(started("a", "broken", now - 9 * hour, "done"))
        fake.change(started("b", "broken", now - hour + 5, "error"))
        fake.change(started("c", "busy", now - hour, "working"))
        fake.change(started("d", "gone", now - 9 * hour, "error"))
        settle()
        fun assertSays(name: String, words: String) =
            tag("automation-${id(name)}").assert(hasText(words, substring = true))
        assertSays("broken", "Failed 1h ago")
        assertSays("busy", "Working")
        assertSays("gone", "Started 1h ago")

        tap("automation-search-open")
        tag("automations-FAILED").performScrollTo().performClick()
        settle()
        assertSays("broken", "Failed 1h ago")
        tag("automation-${id("gone")}").assertDoesNotExist()
        tap("automation-search-close")
        settle()
        tap("automation-filter")
        settle()
        fake.change(started("b", "broken", now - hour + 5, "done"))
        settle()
        assertSays("broken", "Done 1h ago")
        fake.change(started("a", "broken", now - 9 * hour, "needs-you").waiting())
        settle()
        assertSays("broken", "Needs you")
        assertSays("broken", "Done 1h ago")
    }

    private fun JsonObject.waiting() =
        JsonObject(
            this +
                ("data" to
                    JsonObject(
                        getValue("data").jsonObject +
                            ("request" to
                                buildJsonObject {
                                    put("id", "q")
                                    put("kind", "approval")
                                    put("at", now)
                                    put("seq", 1)
                                })
                    ))
        )

    private fun chosen() = compose.runOnIdle {
        shell.machines.value!!.single().sessions!!.selected.value
    }

    @Test
    fun aWaitingSessionStillOpensAfterTwoHundredChecks() = runTest {
        val checks = List(200) { ScriptedSchedules.run("r$it", "no-work", now - it * hour) }
        open(listOf(started("first", "asks", now - 201 * hour, "needs-you").waiting())) {
            automations(schedules.add("asks", runs = checks))
        }
        compose.onNodeWithTag("place-run-NEEDS_YOU", useUnmergedTree = true).assertExists()
        tap("automation-${id("asks")}")
        settle()
        tag("automation-page").performScrollToNode(hasTestTag("run-session-first"))
        tap("run-session-first")
        settle()
        assertEquals("first", chosen())
    }

    @Test
    fun aRunThatWaitsShowsOnItsTabAndItsAutomationAndNotInTheList() = runTest {
        val runs = listOf(ScriptedSchedules.run("r", "started", now - hour, session = "a"))
        val fake = open {
            features = features + KEEP_RUNS
            automations(schedules.add("asks", "Nightly report", runs = runs))
        }
        fake.change(started("a", "asks", now - hour, "working"))
        settle()
        compose.onNodeWithTag("place-run-WORKING", useUnmergedTree = true).assertExists()
        fake.change(started("a", "asks", now - hour, "needs-you").waiting())
        settle()
        compose.onNodeWithTag("place-run-NEEDS_YOU", useUnmergedTree = true).assertExists()
        text("Needs attention").assertExists()
        tag("automation-${id("asks")}").assert(hasText("Needs you", substring = true))

        tap("place-SESSIONS")
        settle()
        tag("session-s").assertExists()
        tag("session-a").assertDoesNotExist()

        tap("place-AUTOMATIONS")
        tap("automation-${id("asks")}")
        settle()
        tag("automation-page").performScrollToNode(hasTestTag("run-${id("r")}"))
        tag("run-${id("r")}").assert(hasText("Needs you"))
        tap("run-${id("r")}")
        settle()
        assertEquals("a", chosen())
        compose.onNodeWithTag("in-automations", useUnmergedTree = true).assertExists()
        text("Nightly report").assertExists()
        systemBack()
        settle()
        tag("automation-page").assertExists()
    }

    @Test
    fun aRunOpenedFromANoticeGoesBackToItsAutomation() = runTest {
        val fake = open { automations(schedules.add("asks", "Nightly report")) }
        fake.change(started("a", "asks", now - hour, "done"))
        settle()
        tap("place-SESSIONS")
        settle()
        val machine = shell.machines.value!!.single().entry.id
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination(machine, "a"))) }
        settle()
        assertEquals("a", chosen())
        systemBack()
        settle()
        tag("automation-page").assertExists()
    }

    @Test
    fun theSearchFindsARunAndSaysWhatItIsAndTheMenuKeepsIt() = runTest {
        val fake = open {
            features = features + KEEP_RUNS
            automations(schedules.add("asks", "Nightly report"))
        }
        fake.change(started("a", "asks", now - hour, "done"))
        settle()
        tap("place-SESSIONS")
        tap("search")
        tag("session-search").performTextInput("New session")
        settle()
        val label =
            tag("session-a").fetchSemanticsNode().config[SemanticsProperties.ContentDescription]
        assertTrue(label.single(), "Automation" in label.single())
        tag("session-a").performTouchInput { longClick() }
        tap("menu-Keep in the list")
        settle()
        assertEquals(keepSession("a", true).params, fake.params("sessions.keep").single())
        tap("session-search-close")
        settle()
        tag("session-a").assertExists()
    }

    @Test
    fun searchAndFilter() = runTest {
        open { usual() }
        tap("automation-search-open")
        tag("automation-search").performTextInput("morning")
        settle()
        tag("automation-${id("good")}").assertExists()
        tag("automation-${id("failed")}").assertDoesNotExist()
        tag("automation-search").performTextClearance()
        tag("automations-FAILED").performScrollTo().performClick()
        settle()
        tag("automation-${id("failed")}").assertExists()
        tag("automation-${id("ended")}").assertDoesNotExist()
        tap("automation-search-close")
        settle()
        tag("automation-${id("good")}").assertDoesNotExist()
        tap("automation-filter")
        settle()
        tag("automation-${id("good")}").assertExists()
    }

    @Test
    fun thePageSaysWhatItDoesAndWhyARunFailed() = runTest {
        val fake = open { usual() }
        tap("automation-${id("failed")}")
        settle()
        val page = tag("automation-page")
        tag("automation-prompt").assertTextEquals("Look at the open issues.")
        text("Weekdays at").assertExists()
        tag("automation-last-failure").assertTextEquals("The last run failed: The project is gone")
        page.performScrollToNode(hasTestTag("run-${id("r2")}"))
        tag("run-${id("r2")}").assert(hasText("Failed")).assert(hasNoClickAction())
        compose
            .onNode(hasTestTag("run-${id("r2")}") and hasText("The project is gone"))
            .assertExists()
        page.performScrollToNode(hasTestTag("run-${id("r1")}"))
        tap("run-${id("r1")}")
        settle()
        assertEquals(
            "s",
            compose.runOnIdle { shell.machines.value!!.single().sessions!!.selected.value },
        )

        systemBack()
        settle()
        tag("automation-page").assertExists()
        systemBack()
        settle()
        tag("automation-page").assertDoesNotExist()
        tag("automations").assertExists()
        assertTrue(fake.params("schedules.runs").isNotEmpty())
    }

    @Test
    fun scriptOutputDistinguishesHistoryPreviewsFromShortenedDelivery() = runTest {
        val full = "🐋".repeat(512)
        val early = "🐋".repeat(511)
        val cut = ScriptedSchedules.run("cut", "started", now - 3 * hour, output = full)
        val runs =
            listOf(
                ScriptedSchedules.run("early", "started", now, output = early + "x"),
                ScriptedSchedules.run("full", "started", now - hour, output = full),
                ScriptedSchedules.run("short", "started", now - 2 * hour, output = early),
                JsonObject(cut + ("outputCut" to JsonPrimitive(true))),
            )
        open { automations(schedules.add("script", runs = runs)) }
        tap("automation-${id("script")}")
        settle()
        fun checkLabel(name: String, label: String) {
            val chip = "run-output-${id(name)}"
            tag("automation-page").performScrollToNode(hasTestTag(chip))
            tag(chip).assertContentDescriptionEquals(label)
        }
        checkLabel("early", "Output (preview)")
        checkLabel("full", "Output (preview)")
        checkLabel("short", "Show output")
        checkLabel("cut", "Output (shortened)")
        tap("run-output-${id("cut")}")
        checkLabel("cut", "Hide output (shortened)")
    }

    @Test
    fun runNowAddsTheRunAndSaysWhyItCannot() = runTest {
        val fake = open { usual() }
        tap("automation-${id("good")}")
        settle()
        fake.failNext("schedules.runNow", "busy", "Another run is starting.")
        tap("automation-run")
        settle()
        text("Cannot start another run yet. Another run is starting.").assertExists()
        tap("automation-run")
        settle()
        tag("automation-failure").assertDoesNotExist()
        tag("automation-page").performScrollToNode(hasTestTag("run-${id("manual-1")}"))
        text("Run by hand").assertExists()
        tag("automation-page").performScrollToIndex(0)
        tag("automation-run").assertIsNotEnabled()

        fake.change(
            fake.schedules.ran(
                "good",
                ScriptedSchedules.run(
                    "manual-1",
                    "failed",
                    now,
                    "The script failed",
                    manual = true,
                    output = "no token",
                ),
            )
        )
        settle()
        tag("automation-page").performScrollToNode(hasTestTag("run-${id("manual-1")}"))
        compose
            .onNode(
                hasTestTag("run-${id("manual-1")}") and
                    hasText("The script failed", substring = true)
            )
            .assertExists()
        text("no token").assertDoesNotExist()
        tap("run-output-${id("manual-1")}")
        text("no token").assertExists()
    }

    @Test
    fun deletingAsksOnceAndGoesBackToTheList() = runTest {
        val fake = open { usual() }
        tap("automation-${id("off")}")
        settle()
        tap("menu-Old check")
        tap("automation-delete")
        text("Delete Old check and its run history?").assertExists()
        tap("cancel")
        assertTrue(fake.params("schedules.delete").isEmpty())
        tap("menu-Old check")
        tap("automation-delete")
        tap("confirm")
        settle()
        tag("automation-page").assertDoesNotExist()
        tag("automation-${id("off")}").assertDoesNotExist()
        tag("automation-${id("good")}").assertExists()
    }

    @Test
    fun oneThatGoesAwayWhileItIsOpenSaysSo() = runTest {
        val fake = open { usual() }
        tap("automation-${id("good")}")
        settle()
        fake.change(fake.schedules.removed("good"))
        settle()
        text("This automation was removed.").assertExists()
    }

    @Test
    fun moreRunsAreReadOnRequest() = runTest {
        val fake = open {
            automations(
                schedules.add(
                    "many",
                    runs = List(60) { ScriptedSchedules.run("r$it", "sent", now - it * hour) },
                )
            )
        }
        tap("automation-${id("many")}")
        settle()
        tag("automation-page").performScrollToNode(hasTestTag("runs-more"))
        tap("runs-more")
        settle()
        assertEquals(
            JsonPrimitive(id("r49")),
            fake.params("schedules.runs").last()["before"],
        )
        tag("automation-page").performScrollToNode(hasTestTag("run-${id("r59")}"))
        tag("runs-more").assertDoesNotExist()
    }

    @Test
    fun aLostConnectionKeepsThemMarkedAndUnchangeable() = runTest {
        val fake = open { usual() }
        fake.drop()
        settle()
        tag("automation-${id("good")}")
            .assert(hasText("Morning briefing"))
            .assert(hasText("Not up to date", substring = true))
        tag("automation-switch-${id("good")}").assertIsNotEnabled()
        tag("automation-new").assertIsNotEnabled()
        tap("automation-${id("good")}")
        settle()
        tag("automation-prompt").assertTextEquals("Tell me what changed.")
        tag("automation-run").assertIsNotEnabled()
        tag("automation-on").assertIsNotEnabled()
        fake.connect()
        settle()
        tag("automation-run").assertIsEnabled()
    }

    @Test
    fun anOlderServerIsNamedAsTooOld() = runTest {
        open {}
        text(AUTOMATIONS_UPDATE).assertExists()
        tag("create-with-agent").assertDoesNotExist()
    }

    @Test
    fun aScriptThatWaitsOnAnOlderServerSaysWhatToDo() = runTest {
        open { automations(schedules.add("script", script = "exit 1", approved = false)) }
        tap("automation-${id("script")}")
        settle()
        tag("automation-old-script").assertTextEquals(OLD_SCRIPT)
        tag("automation-page").performScrollToNode(hasTestTag("automation-script"))
    }

    @Test
    fun whatThisVersionDoesNotKnowCanStillBeRead() = runTest {
        open {
            automations(
                schedules.add(
                    "future",
                    time = buildJsonObject { put("kind", "moon") },
                    target = buildJsonObject { put("kind", "team") },
                )
            )
        }
        tap("automation-${id("future")}")
        settle()
        text("At a time this version of the app does not know").assertExists()
        text("In a way this version of the app does not know.").assertExists()
        tag("automation-unknown").assertTextEquals(AUTOMATION_UNKNOWN)
        tag("automation-edit").assertIsNotEnabled()
        tag("menu-future").performClick()
        tag("automation-duplicate").assertIsNotEnabled()
    }

    @Test
    fun anEmptyTabExplainsAndStartsAMessageToAnAgent() = runTest {
        open { automations() }
        text(ABOUT_AUTOMATIONS).assertExists()
        tag("template-${automationTemplates.first().id}").assertExists()
        tag("automation-blank").assertExists()
        tap("create-with-agent")
        tap("automation-project-p")
        settle()
        val sessions = compose.runOnIdle { shell.machines.value!!.single().sessions!! }
        assertEquals(FIRST_WORDS, sessions.newSession.draft.text)
        assertTrue(sessions.newSession.shown)
    }

    @Test
    fun aTemplateAsksBeforeItReplacesAMessage() = runTest {
        open { usual() }
        val sessions = compose.runOnIdle { shell.machines.value!!.single().sessions!! }
        compose.runOnIdle {
            sessions.drafts[DraftKey(sessions.machineId, null)] = Draft("half written")
        }
        tap("automation-new")
        val template = automationTemplates.first()
        tag("template-${template.id}").performScrollTo().performClick()
        settle()
        tap("form-create-with-agent")
        tap("automation-project-p")
        text("Replace the message you were writing in New session?").assertExists()
        assertEquals("half written", sessions.newSession.draft.text)
        tap("confirm")
        settle()
        assertTrue(template.prompt in sessions.newSession.draft.text)
    }

    @Test
    fun aNoticeOpensTheFailedRun() = runTest {
        val fake = open {
            val runs =
                List(12) { ScriptedSchedules.run("later$it", "sent", now - it * hour) } +
                    ScriptedSchedules.run("bad", "failed", now - 20 * hour, "No disk space")
            automations(schedules.add("long", runs = runs))
        }
        tap("place-SESSIONS")
        settle()
        val target = NoticeDestination("m", NoticeSubject(id("long"), NoticeAbout.AUTOMATION))
        compose.runOnIdle { app.watch.tap(Opening(target)) }
        settle()
        tag("run-${id("bad")}").assertIsDisplayed().assertIsSelected()
        text("No disk space").assertIsDisplayed()
        assertTrue(fake.params("schedules.runs").isNotEmpty())
    }

    private fun TestScope.openTwo(): Pair<FakeMachine, FakeMachine> {
        val fakes =
            listOf("office", "home").associateWith {
                FakeMachine(
                    backgroundScope,
                    listOf(FakeMachine.project(), FakeMachine.session("s")),
                )
            }
        for ((name, fake) in fakes) fake.automations(fake.schedules.add(name, "Report of $name"))
        app.sessions = { connection, project ->
            MachineSessions(
                fakes.getValue(connection.entry.name),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                machineId = connection.entry.id,
                clock = testScheduler.timeSource,
            )
        }
        val entries =
            fakes.keys.map { MachineEntry(it, it, "sam", listOf(Address("$it.example", 22))) }
        val current = shell
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        runBlocking { current.load() }
        awaitTag("search")
        return fakes.getValue("office") to fakes.getValue("home")
    }

    @Test
    fun theRowsOfTwoComputersSayWhichOne() = runTest {
        val (office, home) = openTwo()
        office.connect()
        home.connect()
        tap("place-AUTOMATIONS")
        settle()
        tag("automation-${id("office")}").assert(hasText("office · Demo"))
        tag("automation-${id("home")}").assert(hasText("home · Demo"))
        home.drop()
        settle()
        tag("automation-switch-${id("office")}").assertIsEnabled()
        tag("automation-switch-${id("home")}").assertIsNotEnabled()
        tag("automations-of-home").assert(hasText("home"))
        tag("automation-new").assertIsEnabled()
    }

    @Test
    @Config(qualifiers = "w900dp-h700dp")
    fun aWideWindowShowsTheListBesideThePage() = runTest {
        open { usual() }
        text("Choose an automation").assertExists()
        tap("automation-${id("good")}")
        settle()
        tag("automations").assertIsDisplayed()
        tag("automation-page").assertIsDisplayed()
        tag("automation-${id("good")}")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))
    }

    @Test
    fun aRunWithAMissingFolderChecksItsSessionProject() = runTest {
        val fake = open {
            features = listOf(PROJECT_RELOCATION)
            answers("projects.missing") { buildJsonObject { put("missing", true) } }
            val run = ScriptedSchedules.run("r", "failed", now, "its folder does not exist")
            automations(
                schedules.add(
                    "lost",
                    "Review",
                    target = ScriptedSchedules.continues("s"),
                    runs = listOf(run),
                )
            )
        }
        tap("automation-${id("lost")}")
        settle()
        tag("relocate").assertExists()
        assertEquals(
            "p",
            fake.params("projects.missing").single()["project"]?.jsonPrimitive?.content,
        )
    }
}
