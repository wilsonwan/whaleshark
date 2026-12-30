package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import io.github.wilsonwan.whaleshark.protocol.DEFAULT_MISSION_RULES
import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedDevices
import io.github.wilsonwan.whaleshark.sessions.ScriptedLibrary
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.decision
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedSchedules
import kotlin.math.abs
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private const val TABLET = "w1000dp-h800dp"
private const val UNFOLDED = "w840dp-h900dp"
private const val OLD = "old"

@OptIn(InternalComposeTracingApi::class)
@Config(qualifiers = TABLET)
class OverviewBesideTest : MissionCardFixture() {
    private val firstRun = appRun
    private val composed = mutableMapOf<String, Int>()

    @After
    fun stop() {
        appRun = firstRun
        Composer.setTracer(null)
    }

    private fun room(width: Int, height: Int = 800, stored: Dp = 0.dp, hidden: Boolean = false) =
        overviewRoom(DpSize(width.dp, height.dp), stored, hidden)

    @Test
    fun howTheWindowIsShared() {
        fun check(got: OverviewRoom?, list: Int, conversation: Int, overview: Int) {
            assertEquals(list.toFloat(), got!!.list.value, 1f)
            assertEquals(conversation.toFloat(), got.conversation.value, 1f)
            assertEquals(overview.toFloat(), got.overview.value, 1f)
        }
        assertNull(room(719))
        assertNull(room(720, 479))
        assertNull(room(1920, 479))
        check(room(720, 480), 0, 348, 288)
        check(room(840), 0, 454, 302)
        check(room(999), 0, 549, 366)
        check(room(1000), 268, 360, 288)
        check(room(1280), 288, 545, 363)
        check(room(1920), 288, 1068, 480)
        for (width in listOf(720, 840, 999)) for (stored in listOf(220.dp, 900.dp)) assertEquals(
            room(width),
            room(width, stored = stored),
        )
        check(room(1000, stored = 220.dp), 220, 408, 288)
        check(room(1000, stored = 900.dp), 268, 360, 288)
        check(room(1280, stored = 220.dp), 220, 586, 390)
        check(room(1280, stored = 100.dp), 208, 593, 395)
        check(room(1280, stored = 900.dp), 548, 360, 288)
        check(room(1920, stored = 900.dp), 900, 562, 374)
        check(room(1000, hidden = true), 0, 550, 366)
        check(room(1280, hidden = true), 0, 718, 478)
        check(room(1920, hidden = true), 0, 1356, 480)
        for (width in 720..2000) for (stored in listOf(0.dp, 210.dp, 2000.dp)) {
            val room = room(width, stored = stored)!!
            assertTrue("$width $stored", room.conversation >= 340.dp && room.overview >= 288.dp)
            assertEquals(
                width.toFloat(),
                (railWidth + room.list + room.conversation + room.overview).value,
                0.1f,
            )
        }
    }

    private fun ran(name: String, automation: String) =
        FakeMachine.session(name).sessionData {
            put("title", "Session $name")
            put("schedule", ScriptedSchedules.id(automation))
            put("created", now)
            put("lastActivity", now)
        }

    private fun FakeMachine.usual(
        decisions: List<JsonObject> =
            listOf(decision("card", "Cards only", "Cards and invoices", differs = true)),
        asks: List<JsonObject> = emptyList(),
        reached: JsonObject? = null,
    ) =
        missions.add(
            "shop",
            "New shop",
            session = "chat",
            parts =
                listOf(
                    part("cart", cart.second, "working", session = "one"),
                    part("pay", pay.second, "working", session = "two"),
                ) + (1..30).map { part("part-$it", "Part $it", "next") },
            decisions = decisions,
            asks = asks,
            reached = reached,
        )

    private suspend fun TestScope.start(
        messages: Int = 0,
        others: Map<String, List<JsonObject>> = emptyMap(),
        said: List<JsonObject> = talk(messages),
        prepare: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            open(said, threads = emptyList(), others = others) {
                missions(
                    usual(),
                    missions.add("garden", "The garden", session = "garden-chat"),
                )
                automations(
                    schedules.add(
                        "review",
                        "Review the week",
                        madeBy = "chat",
                        runs =
                            listOf(ScriptedSchedules.run("done", "started", now, session = "run")),
                    )
                )
                prepare()
            }
        fake.change(
            FakeMachine.session("garden-chat").sessionData {
                put("title", "Session garden-chat")
                putJsonObject("mission") { put("id", id("garden")) }
            }
        )
        fake.change(
            FakeMachine.session("scout").sessionData {
                put("title", "Session scout")
                put("parent", "one")
            }
        )
        fake.change(ran("run", "review"))
        settle()
        return fake
    }

    private suspend fun TestScope.chat(
        messages: Int = 0,
        others: Map<String, List<JsonObject>> = emptyMap(),
        said: List<JsonObject> = talk(messages),
        prepare: suspend FakeMachine.() -> Unit = {},
    ) = start(messages, others, said, prepare).also { openChat() }

    private fun TestScope.back() {
        systemBack()
        settle()
    }

    private fun scrollTo(name: String) =
        tag("overview-list").performScrollToNode(hasTestTag(name)).let { tag(name) }

    private fun row(thread: String) = "thread-${id(thread)}"

    private fun TestScope.thread(name: String) {
        scrollTo(row(name)).performClick()
        settle()
    }

    private fun assertAt(session: String, overview: Boolean) {
        tag("conversation").assertExists()
        tag("menu-Session $session").assertExists()
        if (overview) tag("overview-beside").assertExists() else gone("overview-beside")
    }

    private fun assertPage() {
        gone("overview-beside")
        tag("overview").assertExists()
        gone("conversation")
    }

    private fun assertList(there: Boolean = true) =
        if (there) tag("projects").assertExists() else gone("projects")

    private fun TestScope.turn(width: Int, height: Int) {
        RuntimeEnvironment.setQualifiers("w${width}dp-h${height}dp")
        compose.activityRule.scenario.recreate()
        settle()
    }

    private fun widthOf(name: String) = tag(name).getUnclippedBoundsInRoot().width

    private fun scrolled(list: String) =
        tag(list).fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange].value()

    private fun inOverview(name: String) =
        compose.onNode(hasTestTag(name) and hasAnyAncestor(hasTestTag("overview-beside")))

    private fun choice() = overviewStore.open("m", id("shop"))

    private fun handled(name: String) = compose.runOnIdle {
        app.watch.isOnScreen(NoticeDestination("m", name))
    }

    private fun trace() {
        composed.clear()
        Composer.setTracer(
            object : CompositionTracer {
                override fun isTraceInProgress() = true

                override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
                    val name = info.substringBefore(' ').substringAfterLast('.')
                    if (info.startsWith("io.github.wilsonwan")) composed.merge(name, 1, Int::plus)
                }

                override fun traceEventEnd() = Unit
            }
        )
    }

    @Test
    fun aTabletShowsListChatAndOverviewAtFirst() = runTest {
        chat()
        assertAt("chat", overview = true)
        assertList()
        assertNull(choice())
        val room = overviewRoom(DpSize(1000.dp, 800.dp), 0.dp, hidden = false)!!
        assertEquals(room.overview.value, widthOf("overview-beside").value, 1f)
        tag("project-overview")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Open"))
            .assertContentDescriptionEquals("Overview")
        compose
            .onNode(isHeading() and hasText("Overview") and hasAnyAncestor(hasTestTag("overview")))
            .assertExists()
        gone("back")
        go("overview-close")
        assertAt("chat", overview = false)
        assertEquals(false, choice())
        tag("project-overview")
            .assertIsFocused()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Closed"))
        go("project-overview")
        assertAt("chat", overview = true)
        go("project-overview")
        assertAt("chat", overview = false)
        go("project-${id("garden")}")
        assertAt("garden-chat", overview = true)
        go("project-${id("shop")}")
        assertAt("chat", overview = false)
        endApp()
        settle()
        assertAt("chat", overview = false)
        go("project-${id("garden")}")
        assertAt("garden-chat", overview = true)
    }

    @Test
    @Config(qualifiers = UNFOLDED)
    fun anUnfoldedPhoneGivesTheOverviewThePlaceOfTheList() = runTest {
        chat()
        assertAt("chat", overview = false)
        assertList()
        go("project-overview")
        assertAt("chat", overview = true)
        assertList(there = false)
        go("overview-close")
        assertList()
        go("project-overview")
        tag("toggle-session-list").assertContentDescriptionEquals("Show session list")
        go("toggle-session-list")
        assertAt("chat", overview = false)
        assertList()
        assertEquals(false, choice())
        go("toggle-session-list")
        assertList(there = false)
        go("project-overview", "overview-close")
        assertList(there = false)
        go("project-overview", "toggle-session-list")
        assertList()
    }

    @Test
    fun nothingShowsUntilTheStoredChoiceIsRead() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        overviewStore = KeptOverviews(backgroundScope, app, dispatcher)
        chat()
        assertAt("chat", overview = false)
        overviewStore.load()
        settle()
        assertAt("chat", overview = true)
    }

    @Test
    @Config(qualifiers = "w1280dp-h800dp")
    fun theListGetsItsOldWidthBack() = runTest {
        chat()
        go("overview-close")
        fun list() = widthOf("projects").value
        val alone = list()
        go("project-overview")
        assertEquals(288f, list() + (alone - 564f), 8f)
        val grip = tag("session-list-grip")
        grip.performTouchInput { swipeRight(startX = centerX, endX = centerX + 900f) }
        settle()
        assertEquals(360f, 1280f - 84f - widthOf("overview-beside").value - 548f, 1f)
        assertEquals(288f, widthOf("overview-beside").value, 1f)
    }

    @Test
    fun threadsOpenOneAfterTheOtherBesideIt() = runTest {
        val fake = chat()
        val reads = fake.reads()
        tag("overview-list").performScrollToIndex(2)
        settle()
        val place = scrolled("overview-list")
        assertTrue(place > 0)
        tag(row("pay")).performClick()
        settle()
        assertAt("two", overview = true)
        tag(row("pay")).assertIsSelected()
        assertEquals(place, scrolled("overview-list"))
        gone("project-overview")
        thread("cart")
        assertAt("one", overview = true)
        tag(row("cart")).assertIsSelected()
        tag(row("pay")).assert(!isSelected())
        assertEquals(reads, fake.reads())
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        settle()
        go("menu-subagents", "subagent-scout")
        assertAt("scout", overview = true)
        tag(row("cart")).assertIsSelected()
        back()
        assertAt("chat", overview = true)
        back()
        gone("conversation")
        gone("overview-beside")
        assertList()
        go("place-SESSIONS", "session-mine")
        tag("conversation").assertExists()
        gone("overview-beside")
    }

    @Test
    fun aNoticeLeadsToAThreadWithTheOverviewOfItsProject() = runTest {
        chat()
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", "garden-chat"))) }
        settle()
        assertAt("garden-chat", overview = true)
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", "one"))) }
        settle()
        assertAt("one", overview = true)
        back()
        assertAt("chat", overview = true)
    }

    @Test
    fun backLeavesTheOverviewAsItIs() = runTest {
        chat()
        thread("pay")
        go("overview-close")
        assertAt("two", overview = false)
        assertTrue(tag("project-overview").isDisplayedNow().not())
        back()
        assertAt("chat", overview = false)
        back()
        assertList()
        gone("conversation")
        go("project-${id("shop")}")
        assertAt("chat", overview = false)
    }

    private fun SemanticsNodeInteraction.isDisplayedNow() =
        try {
            assertIsDisplayed()
            true
        } catch (_: AssertionError) {
            false
        }

    private fun TestScope.tab(name: String) {
        loaded("overview-$name")
        tag("overview-$name").performScrollTo().performClick()
        settle()
    }

    private fun TestScope.automation() {
        tab("SCHEDULED")
        go("automation-${ScriptedSchedules.id("review")}")
        tag("automation-page").assertExists()
    }

    private fun TestScope.openRules() {
        loaded("settings-list")
        tag("settings-list").performScrollToNode(hasTestTag("settings-rules"))
        go("settings-rules")
    }

    private fun TestScope.writeRules() {
        openRules()
        tag("text-field").performTextReplacement("Never on a Friday.")
        settle()
    }

    @Test
    fun showingRulesLeavesTheOverviewAndItsAutomationAsTheyWere() = runTest {
        val changed = buildJsonObject {
            put("kind", "notice")
            put("id", "n2")
            put("seq", 2)
            put("rev", 2)
            put("time", now + 2000)
            put("text", "The rules changed.")
            putJsonObject("rules") {
                put("change", id("change"))
                put("added", "- Ask first.")
                put("removed", "")
                put("undone", false)
            }
        }
        chat(said = listOf(ask(1, "Ask first."), changed, say(3, "The rules now say so.")))
        fun readRules() {
            go("show-rules")
            tag("text-field").assertTextContains("- Ask before a release.")
            go("settings-close")
        }
        readRules()
        assertAt("chat", overview = true)
        tag("overview-THREADS").assertIsSelected()
        automation()
        readRules()
        tag("automation-page").assertExists()
        back()
        tag("overview-SCHEDULED").assertIsSelected()
        go("overview-close")
        assertAt("chat", overview = false)
        readRules()
        assertAt("chat", overview = false)
        assertEquals(false, choice())
        go("project-overview")
        tag("overview-SCHEDULED").assertIsSelected()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun aFolderOfTheFilesStaysOpenBesideTheChat() = runTest {
        val library = ScriptedLibrary()
        library.file("Plans/Spring/beds.md")
        library.file("poem.txt")
        chat { missions(missions.keeps("shop", library)) }
        tab("FILES")
        go("file-Plans", "file-Plans/Spring")
        for (name in listOf("back", "overview-close", "menu-Overview", "files-add")) {
            val button = inOverview(name).assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue("$name $button", button.width >= 48.dp && button.right <= 1000.dp)
        }
        turn(400, 900)
        assertAt("chat", overview = false)
        gone("files-path")
        turn(1000, 800)
        tag("file-Plans/Spring/beds.md").assertExists()
        back()
        tag("file-Plans/Spring").assertExists()
        assertAt("chat", overview = true)
        back()
        tag("file-poem.txt").assertExists()
        gone("files-path")
        assertAt("chat", overview = true)
        back()
        gone("conversation")
    }

    @Test
    fun anAutomationOpensInsideTheOverview() = runTest {
        chat()
        automation()
        assertAt("chat", overview = true)
        assertNull(choice())
        gone("overview")
        go("automation-edit")
        tag("automation-form").assertExists()
        assertAt("chat", overview = true)
        back()
        gone("automation-form")
        tag("automation-page").assertExists()
        back()
        gone("automation-page")
        tag("overview-SCHEDULED").assertIsSelected()
        assertAt("chat", overview = true)
        go("automation-${ScriptedSchedules.id("review")}", "back")
        tag("overview-SCHEDULED").assertIsSelected()
        back()
        assertList()
        gone("conversation")
    }

    private fun TestScope.run() {
        tag("automation-page")
            .performScrollToNode(hasTestTag("run-${ScriptedSchedules.id("done")}"))
        go("run-${ScriptedSchedules.id("done")}")
    }

    @Test
    fun aRunLeadsBackToItsAutomationInTheOverview() = runTest {
        chat()
        automation()
        run()
        assertAt("run", overview = false)
        gone("automation-page")
        assertTrue(tag("place-MISSIONS").fetchSemanticsNode().config[SemanticsProperties.Selected])
        back()
        assertAt("chat", overview = true)
        tag("automation-page").assertExists()
        back()
        tag("overview-SCHEDULED").assertIsSelected()
        back()
        gone("conversation")
    }

    private fun JsonObject.inCart() = sessionData {
        putJsonObject("mission") {
            put("id", id("shop"))
            put("part", id("cart"))
        }
    }

    @Test
    fun aRunThatIsAThreadStaysBesideItsAutomation() = runTest {
        val fake = chat()
        fake.change(ran("run", "review").inCart())
        settle()
        automation()
        run()
        assertAt("run", overview = true)
        tag("automation-page").assertExists()
        back()
        assertAt("chat", overview = true)
        tag("automation-page").assertExists()
        run()
        turn(400, 900)
        assertAt("run", overview = false)
        turn(1000, 800)
        tag("automation-page").assertExists()
        go("back")
        tag("overview-SCHEDULED").assertExists()
        assertAt("run", overview = true)
        go("overview-close")
        back()
        assertAt("chat", overview = false)
        back()
        gone("conversation")
    }

    private fun TestScope.assertOnlyTheOverviewIsLeft() {
        gone("automation-page")
        gone("automation-form")
        tag("overview-SCHEDULED").assertIsSelected()
        turn(400, 900)
        assertAt("chat", overview = false)
        turn(1000, 800)
        thread("pay", from = "THREADS")
        turn(400, 900)
        assertAt("two", overview = false)
        back()
        assertAt("chat", overview = false)
    }

    @Test
    fun aDeletedAutomationLeavesOnlyTheOverview() = runTest {
        chat()
        automation()
        go("menu-Review the week", "automation-delete", "confirm")
        assertOnlyTheOverviewIsLeft()
    }

    @Test
    fun aDiscardedFormWithoutAPageLeavesOnlyTheOverview() = runTest {
        val fake = chat()
        automation()
        go("automation-edit")
        tag("automation-name").reach().performTextReplacement("Check the kites")
        fake.change(fake.schedules.removed("review"))
        settle()
        go("automation-recover", "menu-New automation", "automation-discard", "confirm")
        assertOnlyTheOverviewIsLeft()
    }

    @Test
    fun aThreadLeadsToTheChatOnceItsAutomationIsDeleted() = runTest {
        val fake = chat()
        fake.change(ran("run", "review").inCart())
        settle()
        automation()
        run()
        go("menu-Review the week", "automation-delete", "confirm")
        assertAt("run", overview = true)
        tag("overview-SCHEDULED").assertIsSelected()
        turn(400, 900)
        assertAt("run", overview = false)
        back()
        assertAt("chat", overview = false)
    }

    @Test
    fun aProjectFromTheSearchLeadsBackToIt() = runTest {
        overviewStore.keep("m", id("shop"), open = false)
        val fake = start()
        fake.change(ScriptedMissions.thread("later", "Write the shop rules", "suggested"))
        go("search")
        tag("session-search").performTextInput("shop")
        rest()
        go("found-project-${id("shop")}")
        assertAt("chat", overview = false)
        back()
        tag("session-search").assertExists()
        go("found-thread-${id("later")}")
        assertAt("chat", overview = true)
        assertEquals(true, choice())
        thread("pay")
        back()
        assertAt("chat", overview = true)
        go("place-SESSIONS")
        tag("conversation").assertExists()
    }

    @Test
    fun theWindowGetsTooSmallAndWideAgain() = runTest {
        chat(40)
        tag("message").performTextInput("Half an answer")
        settle()
        turn(400, 900)
        assertAt("chat", overview = false)
        tag("message").assertTextContains("Half an answer")
        turn(1000, 800)
        assertAt("chat", overview = true)
        tag("message").assertTextContains("Half an answer")
        thread("pay")
        turn(840, 400)
        assertAt("two", overview = false)
        turn(1000, 800)
        assertAt("two", overview = true)
        turn(400, 900)
        back()
        assertAt("chat", overview = false)
        turn(1000, 800)
        go("overview-close")
        turn(400, 900)
        turn(1000, 800)
        assertAt("chat", overview = false)
    }

    @Test
    fun aFormStaysOverTheChatWhenTheWindowGetsTooSmall() = runTest {
        chat()
        thread("pay")
        automation()
        go("automation-edit")
        tag("automation-name").reach().performTextReplacement("Check the kites")
        settle()
        turn(400, 900)
        tag("automation-name").reach().assertTextContains("Check the kites")
        gone("conversation")
        turn(1000, 800)
        assertAt("two", overview = true)
        tag("automation-name").reach().assertTextContains("Check the kites")
        endApp()
        settle()
        assertAt("two", overview = true)
        tag("automation-name").reach().assertTextContains("Check the kites")
        turn(400, 900)
        back()
        tag("automation-page").assertExists()
        back()
        assertPage()
        tag("overview-SCHEDULED").assertIsSelected()
        back()
        assertAt("chat", overview = false)
        back()
        gone("conversation")
        assertList()
    }

    @Test
    @Config(qualifiers = "w400dp-h900dp")
    fun thePageOfAPhoneMovesBesideTheChatAndBack() = runTest {
        chat()
        go("project-overview")
        tab("DECISIONS")
        go("title-press")
        writeRules()
        turn(840, 900)
        assertAt("chat", overview = true)
        assertEquals(true, choice())
        tag("text-field").assertTextContains("Never on a Friday.")
        turn(400, 900)
        assertPage()
        tag("text-field").assertTextContains("Never on a Friday.")
        endApp()
        settle()
        assertPage()
        tag("text-field").assertTextContains("Never on a Friday.")
        turn(840, 900)
        go("settings-close")
        tag("overview-DECISIONS").assertIsSelected()
        tab("THREADS")
        turn(400, 900)
        assertAt("chat", overview = false)
        go("project-overview")
        tab("DECISIONS")
        tag("overview-DECISIONS").assertIsSelected()
        back()
        assertAt("chat", overview = false)
    }

    @Test
    @Config(qualifiers = "w640dp-h800dp")
    fun thePageOfASplitScreenCountsAsOpeningIt() = runTest {
        chat()
        go("project-overview")
        assertPage()
        assertNull(choice())
        turn(1280, 800)
        assertAt("chat", overview = true)
        assertEquals(true, choice())
        thread("pay")
        turn(800, 1280)
        assertAt("two", overview = true)
        assertList(there = false)
    }

    @Test
    @Config(qualifiers = "w640dp-h800dp")
    fun thePageCountsAsOpeningItAlsoUnderAnAutomation() = runTest {
        chat()
        go("project-overview")
        automation()
        turn(1280, 800)
        tag("automation-page").assertExists()
        assertAt("chat", overview = true)
        back()
        turn(800, 1280)
        assertAt("chat", overview = true)
        tag("overview-SCHEDULED").assertIsSelected()
    }

    @Test
    fun closingAndOpeningKeepsTheOverview() = runTest {
        chat()
        tab("DECISIONS")
        go("menu-Overview", "project-settings")
        writeRules()
        go("settings-close", "project-overview", "project-overview")
        tag("overview-DECISIONS").assertIsSelected()
        go("menu-Overview", "project-settings")
        openRules()
        tag("text-field").assertTextContains("Never on a Friday.")
        go("settings-close")
        thread("pay", from = "THREADS")
        tab("SCHEDULED")
        endApp()
        settle()
        assertAt("two", overview = true)
        tag("overview-SCHEDULED").assertIsSelected()
    }

    private fun TestScope.thread(name: String, from: String) {
        tab(from)
        thread(name)
    }

    @Test
    fun theConversationStaysWhereItIsRead() = runTest {
        chat(60)
        awaits { shows("item-a60") }
        go("overview-close")
        tag("item-a60").assertIsDisplayed()
        go("project-overview")
        tag("item-a60").assertIsDisplayed()
        find("item-a30")
        tag("timeline").performTouchInput { swipeUp(startY = centerY, endY = centerY - 100, 400) }
        rest()
        val before = top("item-a30")
        for (press in listOf("overview-close", "project-overview")) {
            go(press)
            rest()
            assertTrue("$press ${top("item-a30")}", abs(before - top("item-a30")) <= 60f)
        }
        thread("pay")
        back()
        rest()
        tag("item-a30").assertIsDisplayed()
    }

    @Test
    fun aPageOverTheConversationTakesTheRoomOfBoth() = runTest {
        overviewStore.keep("m", id("shop"), open = true)
        chat()
        tab("DECISIONS")
        for ((width, height, list) in listOf(Triple(840, 900, 0), Triple(1280, 800, 288))) {
            fun assertBeside() {
                assertAt("chat", overview = true)
                tag("overview-DECISIONS").assertIsSelected()
                assertList(there = list > 0)
            }
            fun assertOver(page: String) {
                gone("overview-beside")
                assertList(there = list > 0)
                assertEquals(width - railWidth.value - list, widthOf(page).value, 1f)
            }
            turn(width, height)
            assertBeside()
            go("menu-Session chat", "session-files")
            assertOver("files")
            back()
            assertBeside()
            compose.openDetails()
            compose
                .onNode(
                    hasClickAction() and hasAnyDescendant(hasText("Folder")),
                    useUnmergedTree = true,
                )
                .performClick()
            settle()
            assertOver("project-page")
            back()
            assertBeside()
            go("menu-Overview", "project-settings")
            tag("settings-list").assertIsDisplayed()
            assertBeside()
            dialogBack()
            settle()
            gone("settings-list")
            assertBeside()
        }
    }

    @Test
    fun aDeviceTakesThePlaceOfTheOverview() = runTest {
        val devices = mutableListOf<ScriptedDevices>()
        chat {
            devices += ScriptedDevices(this).also { it.offer() }
            devices.single().add("emulator-1", "Pixel 9")
        }
        tab("DECISIONS")
        go("menu-Session chat", "session-device")
        tag("device").assertExists()
        gone("overview-beside")
        tag("conversation").assertExists()
        go("close-device")
        assertAt("chat", overview = true)
        tag("overview-DECISIONS").assertIsSelected()
        go("menu-Session chat", "session-device", "project-overview")
        gone("device")
        assertAt("chat", overview = true)
        tag("overview-DECISIONS").assertIsSelected()
    }

    @Test
    @Config(qualifiers = UNFOLDED)
    fun theOverviewMovesBesideTheChatThatComes() = runTest {
        val fake = start()
        go("place-MISSIONS", "project-new")
        tag("project-title").performTextInput("Kite school")
        tag("project-goal").performTextInput("People can book a lesson.")
        settle()
        go("project-send", "project-overview")
        tab("DECISIONS")
        go("title-press")
        writeRules()
        val made = id("made-1")
        fake.change(
            FakeMachine.session("coach").sessionData {
                put("title", "Session coach")
                putJsonObject("mission") { put("id", made) }
            }
        )
        fake.change(
            fake.missions.add(
                "made-1",
                "Kite school",
                session = "coach",
                rules = DEFAULT_MISSION_RULES,
            )
        )
        settle()
        assertAt("coach", overview = true)
        tag("text-field").assertTextContains("Never on a Friday.")
        go("settings-close")
        gone("text-page")
        tag("overview-DECISIONS").assertIsSelected()
    }

    @Test
    fun aProjectWithoutAChatIsAPageOfItsOwn() = runTest {
        val fake = start()
        fake.change(fake.missions.add(OLD, "Old plan", archivedAt = 1))
        settle()
        go("place-MISSIONS", "projects-filter", "projects-filter-ARCHIVED", "project-${id(OLD)}")
        tag("overview").assertExists()
        gone("overview-beside")
        gone("overview-close")
    }

    @Test
    fun wordsForTheCoordinatorGoIntoItsMessageBox() = runTest {
        chat()
        tag("message").performTextInput("I think")
        settle()
        thread("pay")
        tag("message").performTextInput("For the thread")
        settle()
        tab("DECISIONS")
        go("decision-change-${id("card")}")
        assertAt("chat", overview = true)
        tag("message")
            .assertTextContains("I think\n\nAbout your decision", substring = true)
            .assertIsFocused()
        tab("THREADS")
        thread("pay")
        tag("message").assertTextEquals("For the thread")
    }

    @Test
    fun aRequestIsAnsweredOnlyInTheConversation() = runTest {
        val fake = chat()
        fake.asks("one", "cart", command)
        fake.asks("two", "pay", secret)
        rest()
        gone("request")
        val asking = scrollTo(row("cart"))
        assertTrue(
            asking
                .fetchSemanticsNode()
                .config[SemanticsProperties.ContentDescription]
                .single()
                .contains("waiting on you")
        )
        compose.onAllNodes(isDialog()).assertCountEquals(0)
        thread("cart")
        assertAt("one", overview = true)
        compose.onAllNodesWithTag("request").assertCountEquals(1)
        back()
        thread("pay")
        rest()
        compose.onAllNodes(hasText("Registry token", substring = true)).fetchSemanticsNodes().let {
            assertTrue("${it.size}", it.size <= 1)
        }
    }

    @Test
    fun whatTheCoordinatorAsksEndsInBothPlaces() = runTest {
        val fake = chat()
        fun name() =
            ScriptedMissions.ask("name", "What is it called?", choices = listOf("Kite", "Reef"))
        fake.change(fake.usual(asks = listOf(name())))
        rest()
        tag(askCard("name")).assertExists()
        compose
            .onNode(
                hasTestTag("ask-choice-${id("name")}-1") and
                    hasAnyAncestor(hasTestTag("overview-beside"))
            )
            .performClick()
        rest()
        gone("ask-${id("name")}")
        assertEquals(1, fake.said().size)
        fake.change(fake.usual(asks = listOf(name())))
        rest()
        tag("ask-${id("name")}").assertExists()
        press(askCard("name"), "ask-choice-${id("name")}-0")
        rest()
        gone("ask-${id("name")}")
        assertEquals(2, fake.said().size)
    }

    @Test
    fun bothPartsAreOnTheScreen() = runTest {
        val fake = chat()
        assertTrue(handled("chat"))
        automation()
        assertTrue(handled("chat"))
        val automation =
            NoticeDestination(
                "m",
                NoticeSubject(ScriptedSchedules.id("review"), NoticeAbout.AUTOMATION),
            )
        assertTrue(compose.runOnIdle { app.watch.isOnScreen(automation) })
        go("automation-edit")
        assertFalse(compose.runOnIdle { app.watch.isOnScreen(automation) })
        go("back", "back")
        thread("pay", from = "THREADS")
        assertTrue(handled("two"))
        assertFalse(handled("chat"))
        fake.change(member("two", "pay").sessionData { put("unread", true) })
        settle()
        assertTrue(fake.calls.any { it.method == "sessions.markRead" })
    }

    @Test
    fun decisionsAreSeenOnlyOnTheScreen() = runTest {
        val fake = chat()
        tab("DECISIONS")
        fun seen() = fake.params("missions.seen").size
        val before = seen()
        assertTrue(before > 0)
        go("project-overview")
        fake.change(fake.usual(decisions = listOf(decision("blue", "Blue", differs = true))))
        settle()
        assertEquals(before, seen())
        go("project-overview")
        assertTrue(seen() > before)
    }

    @Test
    @Config(qualifiers = "w720dp-h600dp", fontScale = 2f)
    fun largeTextFitsASmallWindow() = runTest {
        overviewStore.keep("m", id("shop"), open = true)
        chat()
        val names =
            listOf("toggle-session-list", "project-overview", "menu-Session chat") +
                listOf("overview-close", "menu-Overview", "overview-THREADS", row("cart"))
        for (name in names) {
            val bounds = tag(name).assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue("$name $bounds", bounds.height >= 48.dp && bounds.width >= 48.dp)
            assertTrue("$name $bounds", bounds.right <= 720.dp)
        }
        tag("overview-DECISIONS").performScrollTo().assertIsDisplayed()
        tab("DECISIONS")
        go("overview-close")
        assertAt("chat", overview = false)
    }

    @Test
    fun aScreenReaderGoesFromLeftToRight() = runTest {
        chat()
        fun order(name: String): Float {
            var node = tag(name).fetchSemanticsNode()
            while (true) {
                node.config.getOrNull(SemanticsProperties.TraversalIndex)?.let {
                    return it
                }
                node = checkNotNull(node.parent)
            }
        }
        val order = listOf("projects", "conversation", "overview").map(::order)
        assertEquals(order.sorted().distinct(), order)
        assertEquals(
            "Overview",
            tag("overview-beside").fetchSemanticsNode().config[SemanticsProperties.PaneTitle],
        )
        tag("message").performClick().assertIsFocused()
        go("overview-close", "project-overview")
        tag("overview-close").assertIsNotFocused()
        thread("pay")
        go("overview-close")
        compose.onNode(hasContentDescription("Conversation") and isFocused()).assertExists()
    }

    @Test
    fun onlyWhatChangedIsDrawnAgain() = runTest {
        val fake = chat(20)
        awaits { shows("item-a20") }
        rest()
        trace()
        fake.publish("chat", say(21, "A piece", streaming = true))
        rest()
        fake.publish("chat", say(21, "A piece of an answer", streaming = true, rev = 22))
        rest()
        assertEquals("$composed", 0, composed["ThreadLine"] ?: 0)
        assertEquals("$composed", 0, composed["MissionOverview"] ?: 0)
        assertTrue("$composed", (composed["ConversationItem"] ?: 0) > 0)
        composed.clear()
        fake.change(
            member("two", "pay").sessionData {
                putJsonObject("line") {
                    put("kind", "step")
                    put("text", "Half way")
                }
            }
        )
        rest()
        assertTrue("$composed", (composed["ThreadLine"] ?: 0) > 0)
        assertEquals("$composed", 0, composed["ConversationItem"] ?: 0)
    }
}
