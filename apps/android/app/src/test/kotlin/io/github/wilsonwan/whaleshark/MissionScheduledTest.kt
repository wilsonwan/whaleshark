package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.runtime.saveable.SaverScope
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.ScheduledNote.EMPTY
import io.github.wilsonwan.whaleshark.ScheduledNote.EMPTY_ARCHIVED
import io.github.wilsonwan.whaleshark.ScheduledNote.LOADING
import io.github.wilsonwan.whaleshark.ScheduledNote.SOME_FAILED
import io.github.wilsonwan.whaleshark.ThreadFrom.CHAT
import io.github.wilsonwan.whaleshark.ThreadFrom.OVERVIEW
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.MissionPart
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.protocol.ScheduleTime
import io.github.wilsonwan.whaleshark.protocol.SessionMission
import io.github.wilsonwan.whaleshark.protocol.SessionState.DONE
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedSchedules
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private const val HOUR = 3_600_000L

class MissionScheduledRulesTest {
    private val directory =
        snapshot(
            "shop" to mission().copy(session = "chat"),
            "school" to mission("Kite school").copy(session = "teacher"),
            "chat" to session(DONE).copy(mission = SessionMission("shop")),
            "worker" to session(DONE).copy(mission = SessionMission("shop", "pay")),
            "helper" to session(DONE).copy(parent = "worker"),
            "teacher" to session(DONE).copy(mission = SessionMission("school")),
            "pupil" to session(DONE).copy(mission = SessionMission("school", "kites")),
            "mine" to session(DONE),
            "aside" to session(DONE).copy(parent = "mine"),
        )

    private fun sessions(coordinator: String? = "chat"): ProjectSessions {
        val agent = MissionAgent("fake")
        val plan = MissionPlan("Shop", "", "Sell kites", listOf("p"), agent, agent)
        val part = MissionPart("mail", "The mail", PartState.DONE, "", "hidden", emptyList(), 1)
        val mission = Mission("shop", plan, null, coordinator, 0, 1, 1, null)
        return directory.sessionsOf(
            MissionDetail(mission, listOf(part), emptyList(), emptyList(), emptyList())
        )
    }

    private val new = ScheduleTarget.New("project", "fake")

    private fun automation(madeBy: String?, target: ScheduleTarget) =
        Schedule(
            "id",
            "Name",
            true,
            "Ask",
            ScheduleTime.Every(60),
            target,
            null,
            madeBy,
            1,
            1,
            null,
        )

    @Test
    fun anAutomationBelongsByItsMakerAndBySessionItWritesTo() {
        val cases =
            listOf(
                Triple("chat", new, true),
                Triple("worker", new, true),
                Triple(null, ScheduleTarget.Same("chat"), true),
                Triple(null, ScheduleTarget.Same("worker"), true),
                Triple("teacher", ScheduleTarget.Same("chat"), true),
                Triple("hidden", new, true),
                Triple(null, ScheduleTarget.Same("hidden"), true),
                Triple("chat", ScheduleTarget.Unknown, true),
                Triple(null, new, false),
                Triple("teacher", new, false),
                Triple("pupil", ScheduleTarget.Same("teacher"), false),
                Triple(null, ScheduleTarget.Unknown, false),
                Triple("mine", ScheduleTarget.Same("mine"), false),
                Triple("unknown", new, false),
            )
        for ((madeBy, target, belongs) in cases) assertEquals(
            "$madeBy $target",
            belongs,
            automation(madeBy, target).belongsTo(sessions()),
        )
    }

    @Test
    fun aCoordinatorThatIsNotListedCounts() {
        assertTrue(automation("past", new).belongsTo(sessions("past")))
        assertFalse(automation("past", new).belongsTo(sessions()))
    }

    @Test
    fun theThreadThatGetsTheMessagesIsNamedFirst() {
        fun thread(madeBy: String?, target: ScheduleTarget) =
            automation(madeBy, target).threadIn(sessions())
        assertNull(thread("chat", ScheduleTarget.Same("chat")))
        assertNull(thread("chat", new))
        assertEquals("worker", thread("worker", new))
        assertEquals("worker", thread("worker", ScheduleTarget.Same("chat")))
        assertEquals("hidden", thread("worker", ScheduleTarget.Same("hidden")))
        assertNull(thread("teacher", ScheduleTarget.Same("chat")))
    }

    @Test
    fun whatTheTabSaysWithoutAllRows() {
        fun note(
            rows: Boolean = false,
            unread: Boolean = false,
            failed: Boolean = false,
            connected: Boolean = true,
            archived: Boolean = false,
        ) = scheduledNote(rows, unread, failed, connected, archived)
        assertEquals(LOADING, note(unread = true))
        assertEquals(LOADING, note(unread = true, archived = true))
        assertNull(note(rows = true, unread = true))
        assertNull(note(rows = true))
        assertEquals(EMPTY, note())
        assertEquals(EMPTY_ARCHIVED, note(archived = true))
        assertEquals(SOME_FAILED, note(failed = true))
        assertEquals(SOME_FAILED, note(rows = true, failed = true))
        assertNull(note(unread = true, connected = false))
        assertNull(note(failed = true, connected = false))
        assertNull(note(rows = true, unread = true, connected = false))
        assertEquals(EMPTY, note(connected = false))
    }

    @Test
    fun whereBackLeadsFromASessionOfAnAutomation() {
        val page = OpenedOn.Automation("shop")
        fun from(id: String, on: OpenedOn, before: ThreadFrom = CHAT) =
            directory.threadFrom(id, on, before)
        for (before in ThreadFrom.entries) {
            assertEquals(CHAT, from("chat", page, before))
            for (id in
                listOf("worker", "helper", "teacher", "pupil", "mine", "unknown")) assertEquals(
                id,
                OVERVIEW,
                from(id, page, before),
            )
            assertEquals(OVERVIEW, from("worker", OpenedOn.Overview("shop"), before))
            assertEquals(CHAT, from("worker", OpenedOn.Session("chat"), before))
            assertEquals(CHAT, from("mine", OpenedOn.Session("worker"), before))
            assertEquals(CHAT, from("worker", OpenedOn.Session("mine"), before))
            assertEquals(CHAT, from("chat", OpenedOn.Session("worker"), before))
            assertEquals(before, from("aside", OpenedOn.Session("mine"), before))
            assertEquals(before, from("helper", OpenedOn.Session("worker"), before))
        }
    }

    @Test
    fun aSavedPageIsReadBack() {
        val saver = ProjectAutomation.saver
        for (page in
            listOf(
                null,
                ProjectAutomation("m/shop", "m/a", null),
                ProjectAutomation("m/shop", null, "m/"),
                ProjectAutomation("m/shop", "m/a", null, behind = true),
            )) assertEquals(
            page,
            with(saver) { SaverScope { true }.save(page) }?.let(saver::restore),
        )
        assertNull(saver.restore(listOf(1, 2)))
        assertEquals(
            ProjectAutomation("m/shop", "m/a", null),
            saver.restore(listOf("m/shop", "m/a", null)),
        )
        assertEquals(
            listOf("${PAGE_IN_PROJECT}m/a", "${FORM_IN_PROJECT}m/a"),
            ProjectAutomation("m/shop", "m/a", "m/a").routes,
        )
    }
}

@OptIn(ExperimentalCoroutinesApi::class, InternalComposeTracingApi::class)
@Config(qualifiers = "w400dp-h900dp", shadows = [ConversationClock::class])
class MissionScheduledTest : ShellFixture(ConversationClock.rule()) {
    private val firstRun = appRun
    private val now = System.currentTimeMillis()
    private val shop = ScriptedMissions.id("shop")
    private val old = ScriptedMissions.id("old")
    private val school = ScriptedMissions.id("school")

    @After
    fun sameRun() {
        appRun = firstRun
        Composer.setTracer(null)
    }

    private fun id(name: String) = ScriptedSchedules.id(name)

    private fun shows(name: String) =
        compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()

    private fun TestScope.settle() =
        repeat(8) {
            testScheduler.advanceTimeBy(200)
            flush()
        }

    private fun TestScope.go(vararg names: String) {
        for (name in names) {
            loaded(name)
            tap(name)
            settle()
        }
    }

    private fun TestScope.back() {
        systemBack()
        settle()
    }

    private fun member(name: String, part: String? = null, project: String = shop) =
        FakeMachine.session(name).sessionData {
            put("title", "Session $name")
            put("lastActivity", 1)
            putJsonObject("mission") {
                put("id", project)
                if (part != null) put("part", part)
            }
        }

    private fun ran(name: String, automation: String, change: JsonObjectBuilder.() -> Unit = {}) =
        FakeMachine.session(name).sessionData {
            put("title", "Session $name")
            put("schedule", id(automation))
            put("created", now - HOUR)
            put("lastActivity", 1)
            change()
        }

    private fun FakeMachine.usual() =
        automations(
            schedules.add(
                "deps",
                "Check the dependencies",
                target = ScriptedSchedules.continues("chat"),
                madeBy = "chat",
                prompt = "Check the dependencies.",
                runs =
                    listOf(
                        ScriptedSchedules.run("sent", "sent", now - 6 * 24 * HOUR, session = "chat")
                    ),
            ),
            schedules.add(
                "review",
                "Review the week",
                madeBy = "chat",
                nextDueAt = 4_000_000_000_001,
                runs =
                    listOf(ScriptedSchedules.run("done", "started", now - HOUR, session = "run")),
            ),
            schedules.add(
                "builds",
                "Look at the failed builds",
                enabled = false,
                madeBy = "worker",
            ),
            schedules.add(
                "night",
                "Nightly report",
                madeBy = "chat",
                nextDueAt = 4_000_000_000_002,
                runs = listOf(ScriptedSchedules.run("bad", "failed", now - HOUR, "No room")),
            ),
            schedules.add("folder", "Same folder"),
            schedules.add("lesson", "Plan the lessons", madeBy = "teacher"),
        )

    private suspend fun TestScope.open(prepare: FakeMachine.() -> Unit = { usual() }): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("mine"),
                    member("chat"),
                    member("worker", ScriptedMissions.id("pay")),
                    member("teacher", project = ScriptedMissions.id("school")),
                    ran("run", "review"),
                ),
            )
        fake.missions(
            fake.missions.add(
                "shop",
                "New shop",
                "🌱",
                session = "chat",
                parts = listOf(part("pay", "The payment page", "working", session = "worker")),
            ),
            fake.missions.add("school", "Kite school", session = "teacher"),
            fake.missions.add(
                "old",
                "Old plan",
                parts = listOf(part("past", "The past", "done", session = "gone")),
                archivedAt = 1,
            ),
        )
        fake.prepare()
        openList(fake)
        settle()
        return fake
    }

    private fun TestScope.overview() = go("place-MISSIONS", "project-$shop", "project-overview")

    private fun TestScope.scheduled() {
        overview()
        go("overview-SCHEDULED")
    }

    /** Opens the tab in the overview that stands beside the chat of a wide window. */
    private fun TestScope.scheduledBeside() =
        go("place-MISSIONS", "project-$shop", "overview-SCHEDULED")

    private fun TestScope.oldProject() =
        go(
            "place-MISSIONS",
            "projects-filter",
            "projects-filter-ARCHIVED",
            "project-$old",
            "overview-SCHEDULED",
        )

    private fun row(name: String) = tag("automation-${id(name)}")

    private fun switch(name: String) = tag("automation-switch-${id(name)}")

    private fun top(name: String) = row(name).fetchSemanticsNode().positionInRoot.y

    private fun says(text: String) = hasText(text, substring = true)

    private fun TestScope.page(name: String) {
        row(name).reach().performClick()
        settle()
        assertPage(name)
    }

    private fun TestScope.run(name: String) {
        tag("automation-page").performScrollToNode(hasTestTag("run-${id(name)}"))
        go("run-${id(name)}")
    }

    private fun assertPage(name: String) {
        tag("automation-page").assertExists()
        tag("overview").assertDoesNotExist()
        compose.onNode(isHeading() and hasText(names.getValue(name))).assertExists()
        assertProjects()
    }

    private val names =
        mapOf(
            "deps" to "Check the dependencies",
            "review" to "Review the week",
            "builds" to "Look at the failed builds",
            "night" to "Nightly report",
        )

    private fun assertProjects() = tag("place-MISSIONS").assertIsSelected()

    private fun assertTab(beside: Boolean = false) {
        tag("automation-page").assertDoesNotExist()
        if (beside) tag("overview-beside").assertExists()
        else tag("conversation").assertDoesNotExist()
        tag("overview").assertExists()
        tag("overview-SCHEDULED").assertIsSelected()
    }

    private fun assertAt(session: String, beside: Boolean = false) {
        tag("automation-page").assertDoesNotExist()
        if (beside) tag("overview-beside").assertExists() else tag("overview").assertDoesNotExist()
        tag("conversation").assertExists()
        tag("menu-Session $session").assertExists()
    }

    private fun turn(width: Int, height: Int) {
        RuntimeEnvironment.setQualifiers("w${width}dp-h${height}dp")
        compose.activityRule.scenario.recreate()
    }

    private fun FakeMachine.gets() = params("schedules.get").size

    @Test
    fun theTabListsTheAutomationsOfTheProject() = runTest {
        open()
        overview()
        val tabs = listOf("THREADS", "SCHEDULED", "DECISIONS")
        val places = tabs.map { tag("overview-$it").fetchSemanticsNode().positionInRoot.x }
        assertEquals(places.sorted(), places)
        go("overview-SCHEDULED")
        tag("overview-SCHEDULED").assertContentDescriptionEquals("Scheduled")
        row("folder").assertDoesNotExist()
        row("lesson").assertDoesNotExist()
        assertTrue(top("night") < top("deps"))
        assertTrue(top("deps") < top("review"))
        assertTrue(top("review") < top("builds"))
        row("deps")
            .assert(hasText("Check the dependencies"))
            .assert(says("Weekdays at 9:00 AM"))
            .assert(!says("Session"))
            .assert(says("Next "))
            .assert(says("Sent 6d ago"))
            .assertHeightIsAtLeast(64.dp)
        row("night").assert(says("Failed 1h ago"))
        row("builds").assert(says("· Session worker"))
        switch("deps")
            .assertIsOn()
            .assertContentDescriptionEquals("Run Check the dependencies on schedule")
        switch("builds").assertIsOff()
        assertControls()
        assertProjects()
    }

    @Test
    fun theListFollowsTheServer() = runTest {
        val fake = open()
        scheduled()
        fake.change(
            fake.schedules.add("new", "Look at the reviews", madeBy = "chat", nextDueAt = 5_000)
        )
        settle()
        row("new").assert(hasText("Look at the reviews"))
        fake.change(fake.schedules.add("strange", "Not of the project"))
        fake.change(fake.schedules.removed("new"))
        settle()
        row("new").assertDoesNotExist()
        row("strange").assertDoesNotExist()
        row("deps").assertExists()
        fake.change(
            fake.schedules.edit("folder", mapOf("target" to ScriptedSchedules.continues("worker")))
        )
        settle()
        row("folder").assert(says("· Session worker"))
    }

    @Test
    fun aRowStaysWhileItsNewVersionIsRead() = runTest {
        val fake = open()
        scheduled()
        val gate = fake.hold("schedules.get")
        fake.change(fake.schedules.edit("deps", mapOf("name" to JsonPrimitive("Check the kites"))))
        settle()
        row("deps").assert(hasText("Check the dependencies")).assert(says("Weekdays at 9:00 AM"))
        gate.complete(Unit)
        settle()
        row("deps").assert(hasText("Check the kites"))
    }

    @Test
    fun nothingIsReadBeforeTheTabOpensAndNothingTwice() = runTest {
        val fake = open()
        overview()
        assertEquals(0, fake.gets())
        go("overview-SCHEDULED")
        assertEquals(6, fake.gets())
        go("overview-DECISIONS", "overview-SCHEDULED")
        back()
        go("project-overview")
        tag("overview-SCHEDULED").assertIsSelected()
        page("deps")
        back()
        assertEquals(6, fake.gets())
        go("overview-THREADS")
        fake.change(fake.schedules.edit("deps", mapOf("name" to JsonPrimitive("Check the kites"))))
        settle()
        assertEquals(6, fake.gets())
        go("overview-SCHEDULED")
        assertEquals(7, fake.gets())
        row("deps").assert(hasText("Check the kites"))
    }

    private fun note() = tag("scheduled-note")

    @Test
    fun anEmptyTabSaysHowToGetOne() = runTest {
        val fake = open { automations(schedules.add("folder", "Same folder")) }
        overview()
        val gate = fake.hold("schedules.get")
        go("overview-SCHEDULED")
        note().assert(hasText("Loading automations…"))
        val region = note().fetchSemanticsNode().id
        gate.complete(Unit)
        settle()
        note()
            .assert(hasText("Nothing is scheduled yet"))
            .assert(hasText("What you ask the coordinator to do regularly shows up here."))
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        assertEquals(region, note().fetchSemanticsNode().id)
        val list = tag("overview-list").getUnclippedBoundsInRoot()
        val tabs = tag("overview-SCHEDULED").getUnclippedBoundsInRoot()
        val words = note().getUnclippedBoundsInRoot()
        val above = words.top - tabs.bottom
        val below = list.bottom - words.bottom
        assertTrue("$above $below", (above - below).value in -40f..40f)
        assertTrue(above > 50.dp)
    }

    @Test
    fun aConnectionWithoutAutomationsIsEmpty() = runTest {
        open { automations() }
        scheduled()
        note().assert(hasText("Nothing is scheduled yet"))
    }

    @Test
    fun someThatCouldNotBeReadAreReadAgain() = runTest {
        val fake = open {
            automations(
                schedules.add("deps", "Check the dependencies", madeBy = "chat"),
                schedules.add("review", "Review the week", madeBy = "chat"),
            )
            failNext("schedules.get", "busy_now", "Try later")
        }
        scheduled()
        note().assertDoesNotExist()
        val refused = fake.params("schedules.get").first().getValue("id").jsonPrimitive.content
        val rows = listOf("deps", "review")
        for (name in rows) if (id(name) == refused) row(name).assertDoesNotExist()
        else row(name).assertExists()
        compose.onNodeWithText("Some automations could not be read.").assertExists()
        assertEquals(2, fake.gets())
        go("scheduled-retry")
        assertEquals(3, fake.gets())
        rows.forEach { row(it).assertExists() }
        tag("scheduled-retry").assertDoesNotExist()
    }

    @Test
    fun withoutAConnectionTheKnownRowsStay() = runTest {
        val fake = open()
        scheduled()
        fake.drop()
        settle()
        compose.onNodeWithText("Not connected").assertExists()
        row("deps").assert(says("Not up to date")).assert(hasText("Check the dependencies"))
        switch("deps").assertIsNotEnabled()
        fake.connect()
        settle()
        switch("deps").assertIsEnabled()
        row("deps").assert(!says("Not up to date"))
    }

    @Test
    fun withoutAConnectionNothingIsSaidOfTheUnread() = runTest {
        val fake = open()
        overview()
        fake.drop()
        settle()
        go("overview-SCHEDULED")
        compose.onNodeWithText("Not connected").assertExists()
        note().assertDoesNotExist()
        tag("scheduled-retry").assertDoesNotExist()
        row("deps").assertDoesNotExist()
    }

    @Test
    fun anOldServerIsNamed() = runTest {
        val fake = open {}
        scheduled()
        compose.onNodeWithText(AUTOMATIONS_UPDATE).assertExists()
        note().assertDoesNotExist()
        assertEquals(0, fake.gets())
    }

    @Test
    fun theSwitchTurnsItOffAndARefusalIsSaid() = runTest {
        val fake = open()
        scheduled()
        val gate = fake.hold("schedules.update")
        switch("deps").performClick()
        settle()
        switch("deps").assertIsOff().assertIsNotEnabled()
        row("deps").assert(hasText("Check the dependencies"))
        gate.complete(Unit)
        settle()
        switch("deps").assertIsOff().assertIsEnabled()
        val sent = fake.params("schedules.update").single()
        assertEquals(JsonPrimitive(false), sent["enabled"])
        assertEquals(JsonPrimitive(id("deps")), sent["id"])
        fake.failNext("schedules.update", "busy_now", "The server is stopping.")
        switch("deps").performClick()
        settle()
        switch("deps").assertIsOff()
        tag("automation-failure").assertTextEquals("The server is stopping.")
        go("dismiss-automation-failure")
        tag("automation-failure").assertDoesNotExist()
    }

    @Test
    fun anArchivedProjectShowsWhatIsTrue() = runTest {
        val reason = "its session was archived. It turns on again when the session is brought back"
        val fake = open {
            automations(
                schedules.add(
                    "deps",
                    "Check the dependencies",
                    enabled = false,
                    disabledReason = reason,
                    target = ScriptedSchedules.continues("gone"),
                )
            )
        }
        oldProject()
        row("deps").assert(says("Turned off: $reason")).assert(says("· The past"))
        switch("deps").assertIsOff().assertIsNotEnabled()
        go("project-bring-back")
        switch("deps").assertIsOff().assertIsEnabled()
        fake.change(fake.schedules.edit("deps", mapOf("enabled" to JsonPrimitive(true))))
        settle()
        switch("deps").assertIsOn().assertIsEnabled()
    }

    @Test
    fun anArchivedProjectWithoutAutomationsAsksForNothing() = runTest {
        open()
        oldProject()
        note().assert(hasText("This project has no automations."))
    }

    private fun FakeMachine.many() =
        automations(
            *Array(30) {
                schedules.add("many-$it", "Number $it", madeBy = "chat", nextDueAt = 9_000L + it)
            }
        )

    private fun scrolled() =
        tag("overview-list")
            .fetchSemanticsNode()
            .config[SemanticsProperties.VerticalScrollAxisRange]
            .value()

    @Test
    fun backFromThePageLeadsToTheSamePlace() = runTest {
        open { many() }
        scheduled()
        tag("overview-list").performScrollToNode(hasTestTag("automation-${id("many-20")}"))
        settle()
        val before = scrolled()
        val at = top("many-20")
        assertTrue(before > 0)
        go("automation-${id("many-20")}")
        tag("automation-page").assertExists()
        assertProjects()
        back()
        assertProjects()
        assertEquals(before, scrolled())
        assertEquals(at, top("many-20"))
        endApp()
        settle()
        assertEquals(at, top("many-20"))
        tag("overview-list").performScrollToNode(hasTestTag("overview-SCHEDULED"))
        assertTab()
        back()
        assertAt("chat")
        assertProjects()
        back()
        tag("projects").assertExists()
        assertProjects()
    }

    @Test
    fun aRunLeadsBackToItsAutomation() = runTest {
        open()
        scheduled()
        page("review")
        run("done")
        assertAt("run")
        back()
        assertPage("review")
        back()
        assertTab()
        back()
        assertAt("chat")
    }

    @Test
    fun everySessionOfThePageLeadsBackToIt() = runTest {
        val fake = open()
        fake.change(
            fake.schedules.edit("builds", mapOf("target" to ScriptedSchedules.continues("teacher")))
        )
        scheduled()
        page("builds")
        tag("automation-page").performScrollToNode(hasTestTag("automation-maker"))
        go("automation-maker")
        assertAt("worker")
        back()
        assertPage("builds")
        tag("automation-page").performScrollToNode(hasTestTag("automation-session"))
        go("automation-session")
        assertAt("teacher")
        back()
        assertPage("builds")
        back()
        assertTab()
    }

    private suspend fun TestScope.otherProject(beside: Boolean = false): FakeMachine {
        val fake = open()
        fake.change(
            fake.schedules.edit("builds", mapOf("target" to ScriptedSchedules.continues("teacher")))
        )
        if (beside) scheduledBeside() else scheduled()
        page("builds")
        tag("automation-page").performScrollToNode(hasTestTag("automation-session"))
        go("automation-session")
        assertAt("teacher", beside)
        return fake
    }

    private fun assertOverviewOf(name: String) {
        tag("automation-page").assertDoesNotExist()
        tag("overview").assertExists()
        compose
            .onNode(isHeading() and says(name) and hasAnyAncestor(hasTestTag("overview")))
            .assertExists()
    }

    private fun TestScope.otherOverviewLeadsBack() {
        go("project-overview")
        assertOverviewOf("Kite school")
        endApp()
        settle()
        assertOverviewOf("Kite school")
        back()
        assertAt("teacher")
        back()
        assertPage("builds")
        back()
        assertTab()
        assertOverviewOf("New shop")
        back()
        assertAt("chat")
    }

    @Test
    fun theOverviewOfAnotherProjectOpensFromItsChat() = runTest {
        otherProject()
        otherOverviewLeadsBack()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun aWideWindowMarksTheProjectOfTheOpenChat() = runTest {
        otherProject(beside = true)
        tag("project-$school").assertIsSelected()
        back()
        assertPage("builds")
        tag("project-$shop").assertIsSelected()
        back()
        assertTab(beside = true)
        tag("menu-Session chat").assertExists()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun theOverviewOfAnotherProjectKeepsTheWayBack() = runTest {
        val fake = otherProject(beside = true)
        val changed = buildJsonObject {
            put("kind", "notice")
            put("id", "n1")
            put("seq", 1)
            put("rev", 1)
            put("time", now)
            put("text", "The rules changed.")
            putJsonObject("rules") {
                put("change", ScriptedMissions.id("change"))
                put("added", "- Ask first.")
                put("removed", "")
                put("undone", false)
            }
        }
        fake.publish("teacher", changed)
        settle()
        go("show-rules")
        tag("text-field").assertTextContains("- Ask before a release.")
        go("settings-close")
        assertAt("teacher", beside = true)
        go("overview-close")
        back()
        assertPage("builds")
        turn(840, 900)
        settle()
        tag("automation-page").performScrollToNode(hasTestTag("automation-session"))
        go("automation-session", "project-overview", "toggle-session-list")
        tag("project-$school").assertIsSelected()
        back()
        assertPage("builds")
        back()
        assertTab(beside = true)
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun aThreadOfAnotherProjectLeavesTheAutomation() = runTest {
        val fake = otherProject(beside = true)
        val lesson = ScriptedMissions.id("lesson")
        fake.change(member("pupil", lesson, school))
        fake.change(
            fake.missions.add(
                "school",
                "Kite school",
                session = "teacher",
                parts = listOf(part("lesson", "The first lesson", "working", session = "pupil")),
            )
        )
        settle()
        go("overview-THREADS", "thread-$lesson")
        assertAt("pupil", beside = true)
        back()
        assertAt("teacher", beside = true)
        turn(400, 900)
        settle()
        go("project-overview")
        assertOverviewOf("Kite school")
    }

    @Test
    fun theChatOpenedFromThePageLeadsToTheList() = runTest {
        open()
        scheduled()
        page("deps")
        run("sent")
        assertAt("chat")
        back()
        tag("projects").assertExists()
        go("project-$shop", "project-overview")
        tag("overview").assertExists()
        tag("automation-page").assertDoesNotExist()
    }

    @Test
    fun aThreadOfAnAutomationLeadsWhereItWasOpened() = runTest {
        val fake = open()
        fake.change(
            ran("worker", "review") {
                putJsonObject("mission") {
                    put("id", shop)
                    put("part", ScriptedMissions.id("pay"))
                }
            }
        )
        scheduled()
        page("review")
        back()
        go("overview-THREADS", "thread-${ScriptedMissions.id("pay")}")
        assertAt("worker")
        back()
        tag("overview-THREADS").assertIsSelected()
        tag("automation-page").assertDoesNotExist()
    }

    @Test
    fun archivingARunLeadsBackToItsAutomation() = runTest {
        open()
        scheduled()
        page("review")
        run("done")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        go("menu-Archive")
        if (shows("confirm-archive")) go("confirm-archive")
        assertPage("review")
        back()
        assertTab()
    }

    @Test
    fun runningAndTurningItOffFromThePage() = runTest {
        val fake = open()
        scheduled()
        page("deps")
        go("automation-run")
        assertEquals(1, fake.params("schedules.runNow").size)
        go("automation-on")
        back()
        switch("deps").assertIsOff()
        row("deps").assert(says("Starting"))
    }

    @Test
    fun editingLeadsBackToThePage() = runTest {
        val fake = open()
        scheduled()
        page("deps")
        go("automation-edit")
        assertProjects()
        tag("automation-name").reach().performTextReplacement("Check the kites")
        back()
        assertPage("deps")
        go("automation-unsaved")
        tag("automation-name").assertTextContains("Check the kites")
        go("automation-save")
        assertEquals(1, fake.params("schedules.update").size)
        compose.onNode(isHeading() and hasText("Check the kites")).assertExists()
        back()
        assertTab()
        row("deps").assert(hasText("Check the kites"))
    }

    @Test
    fun aCopyTakesThePlaceOfThePage() = runTest {
        open()
        scheduled()
        page("night")
        tap("menu-Nightly report")
        go("automation-duplicate")
        tag("automation-form").assertExists()
        assertProjects()
        go("automation-save")
        tag("automation-form").assertDoesNotExist()
        tag("automation-page").assertExists()
        assertProjects()
        back()
        assertTab()
        row("made-1").assertDoesNotExist()
        row("night").assertExists()
    }

    @Test
    fun deletingLeadsToTheOverview() = runTest {
        open()
        scheduled()
        page("night")
        tap("menu-Nightly report")
        go("automation-delete", "confirm")
        assertTab()
        row("night").assertDoesNotExist()
    }

    @Test
    fun anAutomationRemovedElsewhereSaysSo() = runTest {
        val fake = open()
        scheduled()
        page("night")
        fake.change(fake.schedules.removed("night"))
        settle()
        compose.onNodeWithText(AUTOMATION_REMOVED).assertExists()
        back()
        assertTab()
        row("night").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun whatIsOpenUnderAutomateStays() = runTest {
        open()
        go("place-AUTOMATIONS", "automation-${id("folder")}", "automation-edit")
        tag("automation-name").reach().performTextReplacement("Half done")
        settle()
        scheduledBeside()
        page("review")
        run("done")
        back()
        go("automation-edit", "place-AUTOMATIONS")
        tag("automation-name").assertTextContains("Half done")
    }

    private fun notice(name: String) =
        NoticeDestination("m", NoticeSubject(id(name), NoticeAbout.AUTOMATION))

    private fun handled(name: String) = compose.runOnIdle {
        app.watch.isOnScreen(notice(name))
    }

    @Test
    fun aNoticeOfTheShownAutomationIsHandledOnItsPage() = runTest {
        open()
        scheduled()
        assertFalse(handled("night"))
        page("night")
        assertTrue(handled("night"))
        go("automation-edit")
        assertFalse(handled("night"))
        back()
        assertTrue(handled("night"))
        compose.runOnIdle { app.watch.tap(Opening(notice("folder"))) }
        settle()
        tag("place-AUTOMATIONS").assertIsSelected()
        compose.onNode(isHeading() and hasText("Same folder")).assertExists()
    }

    @Test
    fun aProjectWithoutAChatOpensAPageToo() = runTest {
        open {
            automations(
                schedules.add(
                    "review",
                    "Review the week",
                    madeBy = "gone",
                    runs =
                        listOf(
                            ScriptedSchedules.run("done", "started", now - HOUR, session = "run")
                        ),
                )
            )
        }
        oldProject()
        page("review")
        run("done")
        assertAt("run")
        back()
        assertPage("review")
        endApp()
        settle()
        assertPage("review")
        back()
        assertTab()
        back()
        tag("projects").assertExists()
    }

    private fun lasts(change: TestScope.() -> Unit) = runTest {
        open()
        scheduled()
        change()
        settle()
        assertTab()
        row("deps").assertExists()
        tag("overview-list").performScrollToNode(hasTestTag("automation-${id("review")}"))
        page("review")
        change()
        settle()
        assertPage("review")
        run("done")
        change()
        settle()
        assertAt("run")
        back()
        assertPage("review")
        go("automation-edit")
        change()
        settle()
        tag("automation-form").assertExists()
        back()
        assertPage("review")
        back()
        assertTab()
    }

    @Test fun aTurnChangesNothing() = lasts { turn(900, 400) }

    @Test
    fun anotherWidthChangesNothing() = lasts {
        turn(1000, 800)
        settle()
        turn(400, 900)
    }

    @Test fun theEndOfTheAppChangesNothing() = lasts { endApp() }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun aWideWindowKeepsTheListOfProjectsBesideIt() = runTest {
        open()
        scheduledBeside()
        page("review")
        tag("project-$shop").assertIsSelected()
        run("done")
        assertAt("run")
        tag("project-$shop").assertIsSelected()
        back()
        assertPage("review")
        go("back")
        assertTab(beside = true)
        go("project-$shop")
        assertAt("chat", beside = true)
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun anotherProjectOfTheListLeavesThePage() = runTest {
        open()
        scheduledBeside()
        page("review")
        go("project-$school")
        assertAt("teacher", beside = true)
        tag("project-$school").assertIsSelected()
        go("project-overview")
        assertAt("teacher")
        back()
        tag("conversation").assertDoesNotExist()
        tag("automation-page").assertDoesNotExist()
        tag("projects").assertExists()
        go("project-$shop")
        assertAt("chat", beside = true)
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun aWideWindowShowsThePageOfAProjectWithoutAChat() = runTest {
        open { automations(schedules.add("night", "Nightly report", madeBy = "gone")) }
        oldProject()
        page("night")
        tag("project-$old").assertIsSelected()
        go("automation-edit")
        tag("automation-form").assertExists()
        go("back", "back")
        assertTab()
        page("night")
        go("projects-filter", "projects-filter-ALL", "project-$shop")
        assertAt("chat", beside = true)
        go("projects-filter", "projects-filter-ARCHIVED", "project-$old")
        tag("overview").assertExists()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun aNarrowPhoneWithLargeTextShowsTheChosenTab() = runTest {
        open()
        overview()
        for (name in listOf("DECISIONS", "SCHEDULED", "THREADS", "DECISIONS", "SCHEDULED")) {
            tag("overview-$name").performSemanticsAction(SemanticsActions.OnClick)
            settle()
            val tab = tag("overview-$name")
            assertEquals(tab.getUnclippedBoundsInRoot(), tab.getBoundsInRoot())
        }
        for (name in listOf("night", "deps", "review", "builds")) {
            tag("overview-list").performScrollToNode(hasTestTag("automation-${id(name)}"))
            row(name).assertHeightIsAtLeast(64.dp).assertHasClickAction()
            switch(name).assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        }
        switch("builds").performClick()
        settle()
        switch("builds").assertIsOn()
        page("builds")
        back()
        row("builds").assertExists()
    }

    @Test
    fun aLineOfASessionDrawsNoRowAgain() = runTest {
        val fake = open()
        scheduled()
        var rows = 0
        var pages = 0
        val tracer =
            object : CompositionTracer {
                override fun isTraceInProgress() = true

                override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
                    if ("whaleshark.AutomationLine " in info) rows++
                    if ("whaleshark.MissionOverview " in info) pages++
                }

                override fun traceEventEnd() = Unit
            }
        compose.runOnIdle { Composer.setTracer(tracer) }
        fake.change(
            member("worker", ScriptedMissions.id("pay")).sessionData {
                putJsonObject("line") {
                    put("kind", "step")
                    put("text", "Half way")
                }
            }
        )
        settle()
        assertTrue(pages > 0)
        assertEquals(0, rows)
        fake.change(fake.schedules.edit("deps", mapOf("name" to JsonPrimitive("Check the kites"))))
        settle()
        assertTrue(rows in 1..4)
    }
}
