package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.ask
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private const val STARTING = "project-starting"

@OptIn(ExperimentalCoroutinesApi::class)
@Config(qualifiers = "w400dp-h900dp", shadows = [ConversationClock::class])
class ProjectPagesTest : ShellFixture(ConversationClock.rule()) {
    private val firstRun = appRun
    private val shop = ScriptedMissions.id("shop")
    private val made = ScriptedMissions.id("made-1")
    private val seen = mutableSetOf<String>()
    private var lists = 0

    @After
    fun sameRun() {
        appRun = firstRun
    }

    private fun shows(name: String) =
        compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()

    private fun TestScope.settle() =
        repeat(8) {
            testScheduler.advanceTimeBy(200)
            flush()
        }

    /** Notes which pages are there in each frame of the next half second. */
    private fun TestScope.watch(act: () -> Unit) {
        seen.clear()
        lists = 0
        val clock = compose.mainClock
        clock.autoAdvance = false
        act()
        repeat(40) {
            testScheduler.advanceTimeBy(16)
            testScheduler.runCurrent()
            clock.advanceTimeByFrame()
            seen += listOf(STARTING, "overview", "conversation").filter(::shows)
            lists = maxOf(lists, compose.onAllNodesWithTag("projects").fetchSemanticsNodes().size)
        }
        clock.autoAdvance = true
        settle()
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

    private fun member(
        name: String,
        part: String? = null,
        project: String = shop,
        parent: String? = null,
    ) =
        FakeMachine.session(name).sessionData {
            put("title", "Session $name")
            put("lastActivity", 1)
            if (parent != null) put("parent", parent)
            else
                putJsonObject("mission") {
                    put("id", project)
                    if (part != null) put("part", part)
                }
        }

    private fun said(seq: Int) = buildJsonObject {
        put("kind", "user")
        put("id", "u$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", System.currentTimeMillis())
        put("text", "message $seq")
    }

    private suspend fun TestScope.open(features: List<String> = emptyList()): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("mine"),
                    member("chat"),
                    member("scout", parent = "chat"),
                    member("worker", ScriptedMissions.id("pay")),
                    member("helper", parent = "worker"),
                ),
                mapOf("chat" to (1..60).map(::said)),
            )
        fake.missions(
            fake.missions.add(
                "shop",
                "New shop",
                "🌱",
                session = "chat",
                parts =
                    (1..30).map { part("part-$it", "Part $it", "next") } +
                        part("pay", "The payment page", "working", session = "worker"),
                asks = listOf(ask("name", "What is the shop called?")),
            ),
            fake.missions.add("old", "Old plan", archivedAt = 1),
        )
        fake.features += features
        openList(fake)
        settle()
        return fake
    }

    private fun TestScope.chat() = go("place-MISSIONS", "project-$shop")

    private fun TestScope.overview() {
        chat()
        go("project-overview")
    }

    private fun scrollTo(name: String) =
        tag("overview-list").performScrollToNode(hasTestTag(name)).let { tag(name) }

    private fun TestScope.openWorker(beside: Boolean = false) {
        scrollTo("thread-${ScriptedMissions.id("pay")}").performClick()
        settle()
        assertAt("worker", beside)
    }

    private fun TestScope.openSubagent(id: String) {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        go("menu-subagents", "subagent-$id")
        assertAt(id)
    }

    private fun TestScope.notice(session: String) {
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", session))) }
        settle()
    }

    private fun assertAt(session: String, beside: Boolean = false) {
        tag("conversation").assertExists()
        if (beside) tag("overview-beside").assertExists() else tag("overview").assertDoesNotExist()
        tag("menu-Session $session").assertExists()
    }

    private fun assertOverview() {
        tag("overview").assertExists()
        tag("conversation").assertDoesNotExist()
    }

    private fun assertChat() {
        assertAt("chat")
        tag("project-overview").assertExists()
    }

    private fun turn(width: Int, height: Int) {
        RuntimeEnvironment.setQualifiers("w${width}dp-h${height}dp")
        compose.activityRule.scenario.recreate()
    }

    @Test
    fun theOverviewIsAsItWasLeft() = runTest {
        open()
        overview()
        val words = "ask-words-${ScriptedMissions.id("name")}"
        scrollTo(words).performTextInput("Kite")
        val row = "thread-${ScriptedMissions.id("pay")}"
        tag("overview-list").performScrollToIndex(3)
        settle()
        val place = scrolled("overview-list")
        assertTrue(place > 0)
        val before = tag(row).assertIsDisplayed().getUnclippedBoundsInRoot().top
        tag(row).performClick()
        settle()
        assertAt("worker")
        back()
        assertOverview()
        assertEquals(before, tag(row).getUnclippedBoundsInRoot().top)
        scrollTo(words).assertTextContains("Kite").assertIsNotFocused()
        back()
        assertChat()
        go("project-overview")
        scrollTo(words).assertTextContains("Kite")
        back()
        back()
        tag("projects").assertExists()
        go("project-$shop", "project-overview")
        assertEquals(0f, scrolled("overview-list"))
        assertEquals(
            "",
            tag(words).fetchSemanticsNode().config[SemanticsProperties.EditableText].text,
        )
    }

    @Test
    fun theOverviewKeepsAnotherTab() = runTest {
        val fake = open()
        fake.change(
            fake.missions.add(
                "shop",
                "New shop",
                session = "chat",
                asks = listOf(ask("look", "The cart", look = true, session = "worker")),
            )
        )
        overview()
        go("overview-DECISIONS")
        notice("worker")
        back()
        assertChat()
        go("project-overview")
        tag("overview-DECISIONS").assertIsSelected()
        go("overview-THREADS", "ask-look-${ScriptedMissions.id("look")}")
        assertAt("worker")
        back()
        tag("overview-THREADS").assertIsSelected()
    }

    @Test
    fun aSessionOpenedFromTheChatLeadsBackToIt() = runTest {
        open()
        chat()
        openSubagent("scout")
        watch { systemBack() }
        assertFalse("overview" in seen)
        assertChat()
        back()
        tag("projects").assertExists()
    }

    @Test
    fun aSessionOfASessionLeadsWhereTheFirstDid() = runTest {
        open()
        overview()
        openWorker()
        openSubagent("helper")
        go("open-parent")
        assertAt("worker")
        back()
        assertOverview()
    }

    @Test
    fun theChatIsReadOnWhereItWasLeft() = runTest {
        open()
        chat()
        compose.onNodeWithText("message 60").assertIsDisplayed()
        openSubagent("scout")
        back()
        compose.onNodeWithText("message 60").assertIsDisplayed()
        val sessions = checkNotNull(shell.machines.value?.single()?.sessions)
        sessions.place = SessionPlace("chat", "u20", 20, 11)
        settle()
        val before = compose.onNodeWithText("message 21").assertIsDisplayed()
        val top = before.getUnclippedBoundsInRoot().top
        fun assertThere() =
            assertEquals(
                top,
                compose.onNodeWithText("message 21").getUnclippedBoundsInRoot().top,
            )
        openSubagent("scout")
        back()
        assertThere()
        go("project-overview")
        openWorker()
        back()
        openWorker()
        back()
        back()
        assertThere()
        notice("worker")
        back()
        assertThere()
        back()
        go("project-$shop")
        compose.onNodeWithText("message 60").assertIsDisplayed()
    }

    @Test
    fun aNoticeLeadsBackToTheChat() = runTest {
        open()
        notice("worker")
        assertAt("worker")
        back()
        assertChat()
        go("project-overview")
        notice("worker")
        back()
        assertChat()
        go("project-overview")
        openWorker()
        notice("worker")
        back()
        assertChat()
        notice("chat")
        assertChat()
        back()
        tag("projects").assertExists()
    }

    private fun TestScope.archive() {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        go("menu-Archive")
    }

    @Test
    fun archivingASessionLeadsToTheChatItWasOpenedFrom() = runTest {
        open()
        chat()
        openSubagent("scout")
        archive()
        assertChat()
    }

    @Test
    fun archivingASessionLeadsToTheOverviewItWasOpenedFrom() = runTest {
        open()
        overview()
        openWorker()
        archive()
        go("confirm-archive")
        assertOverview()
    }

    private fun lasts(change: TestScope.() -> Unit) = runTest {
        open()
        overview()
        openWorker()
        change()
        settle()
        assertAt("worker")
        back()
        assertOverview()
        back()
        openSubagent("scout")
        change()
        settle()
        back()
        assertChat()
    }

    @Test fun theWayBackSurvivesATurn() = lasts { turn(900, 400) }

    @Test
    fun theWayBackSurvivesAnotherWidth() = lasts {
        turn(1000, 800)
        settle()
        turn(400, 900)
    }

    @Test fun theWayBackSurvivesTheEndOfTheApp() = lasts { endApp() }

    @Test
    fun theTabSurvivesTheEndOfTheApp() = runTest {
        open()
        overview()
        go("overview-DECISIONS")
        endApp()
        settle()
        tag("overview-DECISIONS").assertIsSelected()
        go("overview-THREADS")
        openWorker()
        endApp()
        settle()
        back()
        tag("overview-THREADS").assertIsSelected()
        tag("thread-${ScriptedMissions.id("pay")}").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun aWideWindowLeadsBackByTheSameRule() = runTest {
        open()
        chat()
        openWorker(beside = true)
        tag("project-$shop").assertIsSelected()
        back()
        assertAt("chat", beside = true)
        go("project-overview")
        openSubagent("scout")
        back()
        assertChat()
        back()
        tag("projects").assertExists()
        tag("conversation").assertDoesNotExist()
    }

    private fun TestScope.fillIn(title: String = "Kite school") {
        go("place-MISSIONS", "project-new")
        tag("project-title").performTextInput(title)
        tag("project-goal").performTextInput("People can book a lesson.")
        settle()
    }

    private suspend fun FakeMachine.coordinatorStarts(icon: String = "") {
        change(member("coach", project = made))
        change(missions.add("made-1", "Kite school", icon, session = "coach"))
    }

    private fun assertCoach(beside: Boolean = false) {
        assertAt("coach", beside)
        compose.onNode(isHeading() and hasText("Kite school", substring = true)).assertExists()
        tag(STARTING).assertDoesNotExist()
    }

    private suspend fun TestScope.startHeld(fake: FakeMachine): CompletableDeferred<Unit> {
        fillIn()
        val gate = fake.hold("missions.create")
        go("project-send")
        fake.coordinatorStarts()
        settle()
        return gate
    }

    @Test
    fun theChatOpensDirectlyWhenItIsThereBeforeTheAnswer() = runTest {
        val gate = startHeld(open())
        tag("project-form").assertExists()
        watch { gate.complete(Unit) }
        assertEquals(setOf("conversation"), seen)
        assertCoach()
        back()
        tag("projects").assertExists()
        tag("project-$made").assertExists()
        tag("project-form").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun theChatOpensDirectlyBesideTheListOfAWideWindow() = runTest {
        val gate = startHeld(open())
        watch { gate.complete(Unit) }
        assertEquals(setOf("conversation", "overview"), seen)
        assertEquals(1, lists)
        assertCoach(beside = true)
        tag("project-$made").assertIsSelected()
    }

    @Test
    fun thePageOfTheChatWaitsForTheCoordinator() = runTest {
        val fake = open()
        val answer = fake.missions.add("made-1", "Kite school", "🪁")
        fake.answers("missions.create") {
            buildJsonObject { put("mission", fake.missions.detail("made-1")!!["mission"]!!) }
        }
        fillIn()
        watch { tap("project-send") }
        assertEquals(setOf(STARTING), seen)
        compose.onNode(isHeading() and hasText("Kite school")).assertExists()
        compose.onNodeWithText(NOT_STARTED).assertExists()
        tag("message").assertDoesNotExist()
        fake.change(answer)
        settle()
        val button = tag("project-overview").getUnclippedBoundsInRoot()
        val title = compose.onNode(isHeading()).getUnclippedBoundsInRoot()
        compose.mainClock.autoAdvance = false
        fake.coordinatorStarts("🪁")
        repeat(30) {
            testScheduler.runCurrent()
            compose.mainClock.advanceTimeByFrame()
            assertTrue(shows("project-overview"))
            for (node in
                compose
                    .onAllNodesWithTag("project-overview")
                    .fetchSemanticsNodes()
                    .indices) assertEquals(
                button,
                compose.onAllNodesWithTag("project-overview")[node].getUnclippedBoundsInRoot(),
            )
        }
        compose.mainClock.autoAdvance = true
        settle()
        assertCoach()
        assertEquals(title, compose.onNode(isHeading()).getUnclippedBoundsInRoot())
        tag("message").assertExists().assertIsNotFocused()
        back()
        tag("projects").assertExists()
    }

    @Test
    fun theOverviewStaysWhenTheChatComes() = runTest {
        val fake = open()
        fillIn()
        go("project-send", "project-overview", "title-press", "settings-rules")
        tag("text-field").performTextReplacement("Never on a Friday.")
        watch { backgroundScope.launch { fake.coordinatorStarts() } }
        assertEquals(setOf("overview"), seen)
        tag("text-field").assertTextContains("Never on a Friday.").assertIsFocused()
        go("settings-back", "settings-close")
        back()
        assertCoach()
        back()
        tag("projects").assertExists()
    }

    @Test
    fun theOverviewOfTheWaitingPageLeadsBackToIt() = runTest {
        open()
        fillIn()
        go("project-send", "project-overview")
        assertOverview()
        back()
        tag(STARTING).assertExists()
        tag("overview").assertDoesNotExist()
    }

    @Test
    fun aProjectCanBePausedBeforeItsChatArrives() = runTest {
        val fake = open(listOf(MISSION_PAUSE, MISSION_NOTICES))
        fillIn()
        go("project-send")
        fun menu() {
            compose
                .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag(STARTING)))
                .performClick()
            settle()
        }
        menu()
        tag("project-settings").assertExists()
        tag("project-notices").assertIsEnabled()
        go("project-pause")
        menu()
        go("project-resume")
        assertEquals(
            listOf(JsonPrimitive(true), JsonPrimitive(false)),
            fake.params("missions.pause").map { it["paused"] },
        )
        tag(STARTING).assertExists()
    }

    @Test
    fun archivingFromTheWaitingPageAsksFirst() = runTest {
        val fake = open()
        fillIn()
        go("project-send")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag(STARTING)))
            .performClick()
        settle()
        go("project-archive", "cancel")
        assertEquals(0, fake.params("missions.archive").size)
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag(STARTING)))
            .performClick()
        settle()
        go("project-archive", "confirm")
        assertEquals(1, fake.params("missions.archive").size)
        compose.onNodeWithText("This project is archived.").assertExists()
    }

    @Test
    fun leavingTheWaitingPageLeadsToTheList() = runTest {
        val fake = open()
        fillIn()
        go("project-send", "back")
        compose.onNodeWithText("Discard this new project?").assertDoesNotExist()
        tag("projects").assertExists()
        tag("project-form").assertDoesNotExist()
        fake.coordinatorStarts()
        settle()
        tag("projects").assertExists()
        tag("conversation").assertDoesNotExist()
        go("project-$made")
        assertCoach()
    }

    private fun leftWhileHeld(leave: TestScope.() -> Unit) = runTest {
        val gate = startHeld(open())
        leave()
        settle()
        watch { gate.complete(Unit) }
        assertFalse(STARTING in seen)
        tag("menu-Session coach").assertDoesNotExist()
        go("place-MISSIONS")
        tag("projects").assertExists()
        tag("project-$made").assertExists()
        tag("project-form").assertDoesNotExist()
        tag("menu-Session coach").assertDoesNotExist()
    }

    @Test fun backWhileTheAnswerIsOnItsWay() = leftWhileHeld { back() }

    @Test fun aTabWhileTheAnswerIsOnItsWay() = leftWhileHeld { go("place-SESSIONS") }

    @Test
    fun aNoticeWhileTheAnswerIsOnItsWay() = leftWhileHeld {
        notice("worker")
        assertAt("worker")
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun aTabOfAWideWindowWhileTheAnswerIsOnItsWay() = leftWhileHeld { go("place-SESSIONS") }

    @Test
    fun aNoticeWhileThePageWaits() = runTest {
        val fake = open()
        fillIn()
        go("project-send")
        notice("worker")
        fake.coordinatorStarts()
        settle()
        assertAt("worker")
        back()
        assertChat()
        back()
        tag("projects").assertExists()
    }

    @Test
    fun aRefusedStartKeepsTheForm() = runTest {
        val fake = open()
        fillIn()
        fake.failNext("missions.create", "busy", "Try again later.")
        go("project-send")
        tag("project-form-problem").assert(hasAnyDescendant(hasText("Try again later.")))
        tag("project-title").assertTextContains("Kite school").assertIsEnabled()
        go("project-send")
        tag(STARTING).assertExists()
        assertEquals(2, fake.params("missions.create").size)
    }

    @Test
    fun twoPressesMakeOneProject() = runTest {
        val fake = open()
        fillIn()
        val gate = fake.hold("missions.create")
        val press =
            checkNotNull(
                tag("project-send").fetchSemanticsNode().config[SemanticsActions.OnClick].action
            )
        compose.runOnUiThread { repeat(2) { assertTrue(press()) } }
        settle()
        tag("project-send").assertTextEquals("Creating…").assertIsNotEnabled()
        tag("project-title").assertIsNotEnabled()
        turn(900, 400)
        settle()
        tag("project-send").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        tag(STARTING).assertExists()
        assertEquals(1, fake.params("missions.create").size)
    }

    @Test
    fun theWaitingPageGoesOnWhenTheConnectionIsBack() = runTest {
        val fake = open()
        fillIn()
        go("project-send")
        fake.drop()
        settle()
        tag(STARTING).assertExists()
        compose.onNodeWithText("Not connected").assertExists()
        fake.coordinatorStarts()
        fake.connect()
        settle()
        assertCoach()
    }

    @Test
    fun theWaitingPageSurvivesTheEndOfTheApp() = runTest {
        val fake = open()
        fillIn()
        go("project-send")
        endApp()
        settle()
        tag(STARTING).assertExists()
        compose.onNode(isHeading() and hasText("Kite school")).assertExists()
        turn(900, 400)
        settle()
        tag(STARTING).assertExists()
        fake.coordinatorStarts()
        settle()
        assertCoach()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun theWaitingPageStandsBesideTheListOfAWideWindow() = runTest {
        val fake = open()
        fillIn()
        watch { tap("project-send") }
        assertEquals(setOf(STARTING), seen)
        assertEquals(1, lists)
        tag("project-$made").assertIsSelected()
        tag("project-$shop").assert(!isSelected())
        go("project-overview")
        tag("project-$made").assertIsSelected()
        fake.coordinatorStarts()
        settle()
        assertCoach(beside = true)
        tag("project-$made").assertIsSelected()
        go("project-new")
        tag("project-form").assertExists()
    }

    private fun scrolled(list: String) =
        tag(list).fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange].value()

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun theListOfAWideWindowKeepsItsPlace() = runTest {
        val fake = open()
        for (index in 1..30) {
            fake.change(member("chat-$index", project = ScriptedMissions.id("many-$index")))
            fake.change(fake.missions.add("many-$index", "Plan $index", session = "chat-$index"))
        }
        go("place-MISSIONS")
        tag("projects").performScrollToIndex(18)
        settle()
        val before = scrolled("projects")
        assertTrue(before > 0)
        val row =
            (1..30)
                .map { "project-${ScriptedMissions.id("many-$it")}" }
                .first { shows(it) && tag(it).isDisplayed() }
        watch { tap(row) }
        assertEquals(1, lists)
        tag("conversation").assertExists()
        back()
        tag("conversation").assertDoesNotExist()
        assertEquals(before, scrolled("projects"))
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun theFilterOfAWideWindowStays() = runTest {
        val fake = open()
        val old = "project-${ScriptedMissions.id("old")}"
        go("place-MISSIONS", "projects-filter", "projects-filter-ARCHIVED", old)
        tag("overview").assertExists()
        back()
        tag(old).assertExists()
        tag("project-$shop").assertDoesNotExist()
        fillIn()
        go("project-send")
        tag(STARTING).assertExists()
        tag(old).assertExists()
        fake.coordinatorStarts()
        settle()
        assertCoach(beside = true)
        tag(old).assertExists()
        back()
        tag(old).assertExists()
        go("projects-filter", "projects-filter-ALL")
        tag("project-$shop").assertExists()
    }

    @Test
    fun aProjectWithoutAChatOpensAsItsOverview() = runTest {
        open()
        go(
            "place-MISSIONS",
            "projects-filter",
            "projects-filter-ARCHIVED",
            "project-${ScriptedMissions.id("old")}",
        )
        assertOverview()
        tag("project-bring-back").assertExists()
        go("overview-DECISIONS")
        endApp()
        settle()
        tag("overview-DECISIONS").assertIsSelected()
        back()
        tag("projects").assertExists()
    }
}
