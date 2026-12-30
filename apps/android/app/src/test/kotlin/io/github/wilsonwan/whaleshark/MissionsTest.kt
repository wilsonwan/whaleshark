package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.ask
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.decision
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedTerminals
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

private const val DAY = 24 * 60 * 60_000L

@Config(qualifiers = "w400dp-h900dp")
class MissionsTest : ShellFixture() {
    private val now = System.currentTimeMillis()

    private fun id(name: String) = ScriptedMissions.id(name)

    private fun TestScope.settle() = repeat(4) { flush() }

    private fun member(name: String, part: String? = null, state: String = "idle") =
        FakeMachine.session(name).sessionData {
            put("title", "Session $name")
            put("state", state)
            put("lastActivity", now)
            putJsonObject("mission") {
                put("id", id("shop"))
                if (part != null) put("part", id(part))
            }
        }

    private fun said(seq: Int, text: String, at: Long = now, news: Int? = null) = buildJsonObject {
        put("kind", "user")
        put("id", "u$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", at)
        put("text", text)
        if (news != null)
            putJsonObject("news") {
                put("reported", news)
                put("merged", 1)
                put("decided", 0)
            }
    }

    private fun FakeMachine.shop(
        archivedAt: Long? = null,
        blocks: Boolean = false,
        notify: String? = "coordinator-and-needs-you",
    ) =
        missions(
            missions.add(
                "shop",
                "New shop",
                "🌱",
                session = "chat",
                parts =
                    listOf(
                        part("cart", "The cart", "done", "Merged", pulls = listOf(12)),
                        part("pay", "The payment page", "working", session = "worker"),
                        part("mail", "The mail after an order", "next", "Waits for the texts"),
                    ),
                decisions =
                    listOf(
                        decision("card", "Cards only", "Cards and invoices", differs = true),
                        decision("blue", "The button is blue"),
                    ),
                asks =
                    listOf(
                        ask("name", "What is the shop called?", choices = listOf("Kite", "Reef")),
                        ask("look", "The new cart", look = true, part = "pay", blocks = blocks),
                    ),
                files = mapOf("index.md" to "The shop sells kites."),
                newDecisions = 1,
                archivedAt = archivedAt,
                notify = notify,
            )
        )

    private suspend fun TestScope.open(
        timeline: List<JsonObject> = emptyList(),
        prepare: suspend FakeMachine.() -> Unit = { shop() },
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("mine"),
                    member("chat"),
                    member("worker", "pay", "working"),
                ),
                mapOf("chat" to timeline),
            )
        fake.features += MISSION_NOTICES
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        return fake
    }

    private fun TestScope.go(vararg tags: String) {
        for (name in tags) {
            loaded(name)
            tap(name)
            settle()
        }
    }

    private fun TestScope.overview() =
        go("place-MISSIONS", "project-${id("shop")}", "project-overview")

    private fun TestScope.memory() {
        tag("settings-list").performScrollToNode(hasTestTag("settings-file-index.md"))
        go("settings-file-index.md")
    }

    private fun scrollTo(name: String) =
        tag("overview-list").performScrollToNode(hasTestTag(name)).let { tag(name) }

    @Test
    fun overviewWaitsForTheSessionOwner() = runTest {
        val fake = open()
        fake.change(FakeMachine.session("chat"))
        settle()
        val machine = shell.machines.value!!.single()
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme { OverChat("overview", machine.source(), "chat", {}, {}, {}) }
            }
        }
        settle()
        compose.onNodeWithText("Loading project…").assertExists()
        fake.change(member("chat"))
        settle()
        tag("overview").assertExists()
    }

    @Test
    @Config(qualifiers = "w360dp-h740dp")
    fun theHintOfTheMessageBoxIsNeverCut() = runTest {
        open()
        go("place-MISSIONS", "project-${id("shop")}")
        fun assertSeen(words: String) {
            compose.onNodeWithTag("message").assertTextEquals("Message the coordinator", "")
            val laidOut = mutableListOf<TextLayoutResult>()
            compose
                .onNodeWithText("Message the coordinator", useUnmergedTree = true)
                .performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                    check(it(laidOut))
                }
            val shown = laidOut.single()
            assertEquals(words, shown.layoutInput.text.text)
            assertFalse(shown.isLineEllipsized(0))
        }
        assertSeen("Message")
        tap("message")
        settle()
        assertSeen("Message the coordinator")
    }

    @Test
    fun theListLeadsToTheChatAndItsOverview() = runTest {
        open()
        tag("session-mine").assertExists()
        tag("session-chat").assertDoesNotExist()
        tag("session-worker").assertDoesNotExist()
        tag("place-MISSIONS").assertContentDescriptionEquals("Projects, 2 for you")
        go("place-MISSIONS")
        tag("project-${id("shop")}")
            .assertContentDescriptionContains("New shop, 2 for you, 1 working", substring = true)
        go("project-${id("shop")}")
        compose.onNodeWithText("Message the coordinator").assertExists()
        tag("project-overview").assertContentDescriptionEquals("Overview, 2 for you")
        go("project-overview")
        tag("overview-THREADS")
            .assertIsSelected()
            .assertContentDescriptionEquals("Threads, 2 for you")
        tag("project-progress").assertTextEquals("1 of 3 threads done")
        systemBack()
        settle()
        tag("overview").assertDoesNotExist()
        tag("project-overview").assertExists()
        systemBack()
        settle()
        tag("projects").assertExists()
    }

    @Test
    fun aRowOpensItsSessionAndBackLeadsToTheProject() = runTest {
        open()
        overview()
        scrollTo("thread-${id("pay")}").performClick()
        settle()
        tag("overview").assertDoesNotExist()
        tag("project-overview").assertDoesNotExist()
        compose.onNodeWithText("🌱 New shop", substring = true).assertExists()
        systemBack()
        settle()
        tag("overview").assertExists()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun theProjectsStayBesideTheOpenOneOnAWideScreen() = runTest {
        open()
        go("place-MISSIONS", "project-${id("shop")}")
        tag("overview").assertExists()
        tag("project-${id("shop")}").assertIsSelected()
        tag("session-mine").assertDoesNotExist()
        go("project-new")
        tag("project-form").assertExists()
        tag("overview").assertDoesNotExist()
        go("place-SESSIONS")
        tag("session-mine").assertExists()
    }

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun newProjectLeavesNoTerminalOrBrowserBehind() = newProjectFromBrowser(rail = false)

    @Test
    @Config(qualifiers = "w1000dp-h800dp")
    fun newProjectFromTheRailLeavesNoTerminalOrBrowserBehind() = newProjectFromBrowser(rail = true)

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private fun newProjectFromBrowser(rail: Boolean) = runTest {
        open {
            shop()
            features += PORT_STREAMS
            ScriptedTerminals(this).offer()
        }
        if (rail) go("session-mine", "menu-New session")
        else go("place-MISSIONS", "project-${id("shop")}", "menu-Session chat")
        go("session-terminal")
        testScheduler.advanceTimeBy(600)
        settle()
        compose.runOnIdle { drawings.made.last().acts.openLink("http://localhost:3000") }
        go("open-link")
        loaded("browser-page")
        if (rail) go("place-MISSIONS")
        go("project-new")
        tag("project-form").assertExists()
        systemBack()
        settle()
        tag("project-form").assertDoesNotExist()
        systemBack()
        settle()
        tag("session-mine").assertIsDisplayed()
        tag("browser-page").assertDoesNotExist()
        val activity = compose.activity
        systemBack()
        assertTrue(activity.isFinishing)
    }

    @Test
    fun approvingBlockingWorkAnswersTheCoordinator() = runTest {
        val fake = open { shop(blocks = true) }
        overview()
        scrollTo("ask-good-${id("look")}").performClick()
        settle()
        assertEquals(JsonPrimitive("Looks good"), fake.params("missions.answer").single()["text"])
    }

    @Test
    fun acceptingWorkThatDoesNotBlockSendsNoWords() = runTest {
        val fake = open()
        overview()
        scrollTo("ask-good-${id("look")}").performClick()
        settle()
        assertFalse("text" in fake.params("missions.answer").single())
    }

    @Test
    fun whatTheCoordinatorAsksIsAnsweredOnTheOverview() = runTest {
        val fake = open()
        overview()
        scrollTo("ask-choice-${id("name")}-1").performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("id", id("shop"))
                put("ask", id("name"))
                put("text", "Reef")
            },
            fake.params("missions.answer").single(),
        )
        tag("ask-${id("name")}").assertDoesNotExist()
        scrollTo("ask-words-${id("look")}").performTextInput("A bit larger")
        settle()
        tag("ask-send-${id("look")}").performClick()
        settle()
        assertEquals(
            JsonPrimitive("A bit larger"),
            fake.params("missions.answer").last()["text"],
        )
        tag("ask-${id("look")}").assertDoesNotExist()
    }

    @Test
    fun aChildOfTheCoordinatorCanBeAnsweredOnTheOverview() = runTest {
        val fake = open()
        fake.change(member("child").sessionData { put("parent", "chat") })
        fake.play("child", Turn.QUESTION)
        overview()
        tag("project-coordinator-asks").assertDoesNotExist()
        scrollTo("written-0").performTextInput("index.md")
        scrollTo("send-answer").performClick()
        settle()
        assertEquals(JsonPrimitive("child"), fake.params("sessions.answer").single()["session"])
        tag("asking-child").assertDoesNotExist()
    }

    private fun waits(group: ThreadGroup, count: Int) =
        scrollTo("threads-$group").assert(hasText("${group.title} · $count"))

    private fun above(first: String, second: String) {
        val top = tag(first).getUnclippedBoundsInRoot()
        assertTrue(top.bottom <= tag(second).getUnclippedBoundsInRoot().top)
    }

    @Test
    fun aRequestIsAnsweredBelowItsRowWhichMovesByItself() = runTest {
        val fake = open()
        overview()
        waits(ThreadGroup.WORKING, 1)
        fake.play("worker", Turn.APPROVAL)
        settle()
        tag("threads-WORKING").assertDoesNotExist()
        waits(ThreadGroup.WAITING, 2)
        scrollTo("request").assertExists()
        above("thread-${id("pay")}", "request")
        tag("asked-by-worker").assertDoesNotExist()
        scrollTo("choice-0")
        compose.mainClock.advanceTimeBy(ANSWER_DELAY)
        tag("choice-0").performClick()
        settle()
        assertEquals(
            JsonPrimitive("worker"),
            fake.params("sessions.answer").single()["session"],
        )
        tag("request").assertDoesNotExist()
        waits(ThreadGroup.WAITING, 1)
        waits(ThreadGroup.WORKING, 1)
        scrollTo("thread-${id("pay")}")
        above("threads-WORKING", "thread-${id("pay")}")
    }

    @Test
    fun theRequestOfASubagentSaysWhoseItIs() = runTest {
        val fake = open()
        fake.change(member("child", "pay").sessionData { put("parent", "worker") })
        fake.play("child", Turn.QUESTION)
        overview()
        scrollTo("asked-by-child").assert(hasText("Asked by Session child"))
        above("thread-${id("pay")}", "asked-by-child")
        scrollTo("written-0").performTextInput("index.md")
        scrollTo("send-answer").performClick()
        settle()
        assertEquals(JsonPrimitive("child"), fake.params("sessions.answer").single()["session"])
        tag("asked-by-child").assertDoesNotExist()
        scrollTo("thread-${id("pay")}").performClick()
        settle()
        compose.onNodeWithText("Session worker").assertExists()
    }

    @Test
    fun aRequestOfAPartThatIsNotReadYetIsARowOfItsOwn() = runTest {
        val fake = open()
        fake.change(member("early", "unknown"))
        fake.play("early", Turn.APPROVAL)
        overview()
        waits(ThreadGroup.WAITING, 2)
        scrollTo("asking-early").assert(hasText("Session early"))
        scrollTo("request").assertExists()
    }

    private fun FakeMachine.shopOf(
        parts: List<JsonObject>,
        asks: List<JsonObject> = emptyList(),
        archivedAt: Long? = null,
        reached: JsonObject? = null,
    ) =
        missions.add(
            "shop",
            "New shop",
            "🌱",
            session = "chat",
            parts = parts,
            asks = asks,
            archivedAt = archivedAt,
            reached = reached,
        )

    private suspend fun FakeMachine.sixPieces() {
        missions(
            shopOf(
                listOf(
                    part("ask", "The payment page", "working", session = "asks"),
                    part("work", "The cart", "working", session = "works"),
                    part("review", "The search", "checking", session = "reviews"),
                    part("rest", "The photos", "working", session = "rests"),
                    part("next", "The mail after an order", "next", "Waits for the texts"),
                    part("done", "The logo", "done", "Merged", session = "finished"),
                )
            )
        )
        change(member("asks", "ask", "working"))
        change(
            member("works", "work", "working").sessionData {
                put("unread", true)
                putJsonObject("line") {
                    put("kind", "step")
                    put("text", "Runs the tests of the checkout")
                }
            }
        )
        change(
            member("reviews", "review", "done").sessionData {
                putJsonObject("pullRequest") {
                    put("number", 12)
                    put("state", "open")
                    put("checks", "passed")
                    put("failed", 0)
                    put("pending", 0)
                }
            }
        )
        change(member("rests", "rest", "done"))
        change(member("finished", "done", "done"))
        play("asks", Turn.APPROVAL)
    }

    private val sixGroups =
        mapOf(
            "ask" to ThreadGroup.WAITING,
            "review" to ThreadGroup.REVIEW,
            "work" to ThreadGroup.WORKING,
            "rest" to ThreadGroup.IDLE,
            "next" to ThreadGroup.SUGGESTED,
            "done" to ThreadGroup.RESOLVED,
        )

    @Test
    fun everyPieceOfWorkStandsOnceInItsGroup() = runTest {
        open { sixPieces() }
        overview()
        for ((part, group) in sixGroups) {
            waits(group, 1)
            val folded = group == ThreadGroup.RESOLVED
            tag("threads-$group").assertHasClickAction()
            assertEquals(
                if (folded) "Collapsed" else "Expanded",
                tag("threads-$group")
                    .fetchSemanticsNode()
                    .config[androidx.compose.ui.semantics.SemanticsProperties.StateDescription],
            )
            if (folded) tag("thread-${id(part)}").assertDoesNotExist()
            else {
                scrollTo("thread-${id(part)}")
                above("threads-$group", "thread-${id(part)}")
            }
        }
        scrollTo("thread-${id("work")}")
            .assertContentDescriptionEquals(
                "The cart, working, Runs the tests of the checkout, unread, just now"
            )
        scrollTo("thread-${id("review")}")
            .assertContentDescriptionEquals(
                "The search, ready for review, 1 pull request, open, just now"
            )
        scrollTo("thread-${id("next")}")
            .assertContentDescriptionEquals(
                "The mail after an order, suggested, Waits for the texts"
            )
            .assertHasNoClickAction()
    }

    @Test
    fun aPlannedPartOpensItsTaskWhenTheComputerOffersSuggestions() = runTest {
        val fake = open {
            sixPieces()
            features = features + MISSION_SUGGESTIONS
        }
        overview()
        val row = scrollTo("thread-${id("next")}")
        val config = row.assertHasClickAction().fetchSemanticsNode().config
        assertEquals("Read the task", config[SemanticsActions.OnClick].label)
        assertTrue(config.getOrNull(SemanticsActions.CustomActions).isNullOrEmpty())
        assertFalse(SemanticsActions.OnLongClick in config)
        row.performClick()
        settle()
        tag("suggestion-sheet").assertExists()
        compose.onNodeWithText(NO_TASK).assertExists()
        tag("start-suggestion").assertIsEnabled()
        tag("put-away").assertDoesNotExist()
        go("close-suggestion")
        tag("overview").assertExists()
        assertTrue(fake.params("missions.startThreads").isEmpty())
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun everyRowCanBePressedWithLargeTextOnASmallPhone() = runTest {
        org.robolectric.RuntimeEnvironment.setFontScale(2f)
        open { sixPieces() }
        overview()
        everyRowOpensItsSession(320f)
    }

    @Test
    @Config(qualifiers = "w1000dp-h500dp")
    fun everyRowCanBePressedInAWideWindow() = runTest {
        open { sixPieces() }
        go("place-MISSIONS", "project-${id("shop")}")
        everyRowOpensItsSession(1000f, beside = true)
    }

    private fun TestScope.everyRowOpensItsSession(width: Float, beside: Boolean = false) {
        for (group in sixGroups.values) scrollTo("threads-$group").assertHeightIsAtLeast(48.dp)
        go("threads-${ThreadGroup.RESOLVED}")
        for ((part, session) in
            mapOf(
                "ask" to "asks",
                "work" to "works",
                "review" to "reviews",
                "done" to "finished",
            )) {
            val row = scrollTo("thread-${id(part)}")
            row.assertHeightIsAtLeast(48.dp)
            val bounds = row.getBoundsInRoot()
            assertTrue(bounds.left >= 0.dp && bounds.right <= width.dp)
            row.performClick()
            settle()
            if (beside) row.assertIsSelected() else tag("overview").assertDoesNotExist()
            assertEquals(session, shell.machines.value!!.single().sessions!!.selected.value)
            systemBack()
            settle()
            tag("overview").assertExists()
        }
    }

    @Test
    fun foldsAndTheScrollPlaceStayWhileAThreadIsOpen() = runTest {
        open {
            val done = (1..30).map { part("d$it", "Part $it", "done", session = "rests") }
            change(member("rests", "d1", "done"))
            missions(shopOf(done + part("pay", "The payment page", "working", session = "worker")))
        }
        overview()
        go("threads-WORKING")
        tag("thread-${id("pay")}").assertDoesNotExist()
        go("threads-RESOLVED")
        val row = "thread-${id("d9")}"
        val top = scrollTo(row).getBoundsInRoot().top
        tag("overview-THREADS").assertDoesNotExist()
        tag(row).performClick()
        settle()
        tag("overview").assertDoesNotExist()
        systemBack()
        settle()
        assertEquals(top, tag(row).getBoundsInRoot().top)
        tag("overview-list").performScrollToNode(hasTestTag("threads-WORKING"))
        tag("thread-${id("pay")}").assertDoesNotExist()
        go("threads-RESOLVED")
        tag(row).assertDoesNotExist()
    }

    private suspend fun FakeMachine.restsAndDone(name: String) {
        val works = mapOf("$name-chat" to null, "$name-rests" to "rest", "$name-ends" to "done")
        missions(
            missions.add(
                name,
                "Project $name",
                session = "$name-chat",
                parts =
                    listOf(
                        part("$name-rest", "The photos", "working", session = "$name-rests"),
                        part("$name-done", "The logo", "done", session = "$name-ends"),
                    ),
            )
        )
        for ((session, part) in works) change(
            FakeMachine.session(session).sessionData {
                put("state", "done")
                putJsonObject("mission") {
                    put("id", id(name))
                    if (part != null) put("part", id("$name-$part"))
                }
            }
        )
    }

    private fun assertOpen(group: ThreadGroup, open: Boolean) =
        scrollTo("threads-$group")
            .assertHeightIsAtLeast(48.dp)
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    if (open) "Expanded" else "Collapsed",
                )
            )

    private fun assertFolds(idle: Boolean, resolved: Boolean) {
        assertOpen(ThreadGroup.IDLE, idle)
        assertOpen(ThreadGroup.RESOLVED, resolved)
    }

    private suspend fun TestScope.storedFolds() =
        KeptFolds(backgroundScope, app, StandardTestDispatcher(testScheduler)).also { it.load() }

    /** The sessions of the machine as a new start of the app makes them. */
    private suspend fun TestScope.restarted(): MachineSessions {
        settle()
        foldStore = storedFolds()
        val machine = shell.machines.value!!.single()
        return app.sessions!!(machine.connection!!, machine.project)
    }

    /** Shows the overview of [project] after a restart, and returns how to show another one. */
    private suspend fun TestScope.restartAt(project: String): (String) -> Unit {
        val sessions = restarted()
        val machine = shell.machines.value!!.single()
        var shown by mutableStateOf(project)
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    key(shown) {
                        val source = machine.copy(sessions = sessions).source()
                        MissionOverview(source, id(shown), MissionDoors(null, {}, null))
                    }
                }
            }
        }
        settle()
        return {
            compose.runOnUiThread { shown = it }
            settle()
        }
    }

    @Test
    fun whatIsFoldedCountsForItsProjectAlsoAfterARestart() = runTest {
        foldStore = storedFolds()
        open {
            restsAndDone("shop")
            restsAndDone("garden")
        }
        overview()
        assertFolds(idle = true, resolved = false)
        go("threads-IDLE", "threads-RESOLVED")
        assertFolds(idle = false, resolved = true)
        repeat(2) {
            systemBack()
            settle()
        }
        go("project-${id("garden")}", "project-overview")
        assertFolds(idle = true, resolved = false)
        repeat(2) {
            systemBack()
            settle()
        }
        go("project-${id("shop")}", "project-overview")
        assertFolds(idle = false, resolved = true)

        val show = restartAt("shop")
        assertFolds(idle = false, resolved = false)
        show("garden")
        assertFolds(idle = true, resolved = false)
    }

    @Test
    fun aRequestOpensItsGroupAfterARestartAlthoughItWasFolded() = runTest {
        foldStore = storedFolds()
        open {
            missions(shopOf(listOf(part("pay", "The payment page", "working", session = "gone"))))
            change(member("late", "pay"))
            play("late", Turn.APPROVAL)
        }
        overview()
        assertOpen(ThreadGroup.ARCHIVED, true)
        go("threads-ARCHIVED")
        assertOpen(ThreadGroup.ARCHIVED, false)
        restartAt("shop")
        assertOpen(ThreadGroup.ARCHIVED, true)
        scrollTo("request").assertExists()
    }

    @Test
    fun aRequestInResolvedIsNotHiddenByAnEarlierFold() = runTest {
        foldStore = storedFolds()
        open()
        val sessions = shell.machines.value!!.single().sessions!!
        val worker = sessions.link.directory.snapshot.value.session("worker")!!
        val asking = ThreadSession("worker", worker.data as EntityData.Session)
        val section =
            ThreadSection(
                ThreadGroup.RESOLVED,
                listOf(ThreadRow(1, "worker", listOf(ThreadItem.Request(asking, null)))),
            )
        val before = sessions.missions.desk(id("shop")).threads
        assertTrue(before.open(section, archived = false))
        before.toggle(ThreadItem.Heading(ThreadGroup.RESOLVED, 1, open = true))
        assertFalse(before.open(section, archived = false))
        val after = restarted().missions.desk(id("shop")).threads
        assertTrue(after.open(section, archived = false))
    }

    @Test
    fun archivedIsOpenInAnArchivedProjectAndWhatWasFoldedStays() = runTest {
        app.getSharedPreferences("project-folds", 0)
            .edit()
            .putString("m\n${id("shop")}", """{"at":1,"folded":["idle"]}""")
            .commit()
        foldStore = storedFolds()
        open {
            missions(
                shopOf(
                    listOf(
                        part("pay", "The payment page", "working", session = "gone"),
                        part("rest", "The photos", "working", session = "rests"),
                    ),
                    archivedAt = now,
                )
            )
            change(member("rests", "rest", "done"))
        }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}", "project-overview")
        assertOpen(ThreadGroup.ARCHIVED, true)
        assertOpen(ThreadGroup.IDLE, false)
        scrollTo("project-bring-back").performClick()
        settle()
        assertOpen(ThreadGroup.IDLE, false)
        assertOpen(ThreadGroup.ARCHIVED, false)
    }

    @Test
    fun thePlaceStaysWhenTheFirstRowMovesToAnotherGroup() = runTest {
        val names = (1..30).map { "w%02d".format(it) }
        val fake = open {
            missions(shopOf(names.map { part(it, "Part $it", "working", session = it) }))
            for ((index, name) in names.withIndex()) change(
                member(name, name, "working").sessionData { put("lastActivity", now - index) }
            )
        }
        overview()
        scrollTo("thread-${id("w30")}")
        val list = tag("overview-list").getBoundsInRoot().top
        val first = names.first { name ->
            val shown = compose.onAllNodesWithTag("thread-${id(name)}").fetchSemanticsNodes()
            shown.any { it.positionInRoot.y >= it.layoutInfo.density.run { list.toPx() } }
        }
        val hidden = names[names.indexOf(first) - 1]
        val top = tag("thread-${id(first)}").getBoundsInRoot().top
        fake.change(member(hidden, hidden, "done"))
        settle()
        assertEquals(top, tag("thread-${id(first)}").getBoundsInRoot().top)
        waits(ThreadGroup.IDLE, 1)
    }

    private fun theFirstRowMoves(state: String, whileOpen: Boolean) = runTest {
        val works = (1..15).map { "w%02d".format(it) }
        val rests = (1..40).map { "r%02d".format(it) }
        val names = works + rests
        val fake = open {
            missions(shopOf(names.map { part(it, "Part $it", "working", session = it) }))
            for ((index, name) in names.withIndex()) change(
                member(name, name, if (name in works) "working" else "idle").sessionData {
                    put("lastActivity", now - index)
                }
            )
        }
        overview()
        tag("overview-list").performScrollToKey("thread-${id("r14")}")
        val next = "thread-${id("r15")}"
        val top = tag(next).getBoundsInRoot().top
        if (whileOpen) go("thread-${id("r14")}")
        fake.change(member("r14", "r14", state).sessionData { put("lastActivity", now + 1) })
        settle()
        if (whileOpen) {
            tag("overview").assertDoesNotExist()
            systemBack()
            settle()
        }
        assertEquals(top, tag(next).getBoundsInRoot().top)
        tag("thread-${id("w01")}").assertDoesNotExist()
        scrollTo("thread-${id("r14")}")
        above("thread-${id("r14")}", "thread-${id(if (state == "working") "w01" else "r01")}")
    }

    @Test
    fun thePlaceStaysWhenTheOpenThreadMovesToAnotherGroup() =
        theFirstRowMoves("working", whileOpen = true)

    @Test
    fun thePlaceStaysWhenTheOpenThreadMovesInItsGroup() = theFirstRowMoves("idle", whileOpen = true)

    @Test
    fun thePlaceStaysWhenTheFirstRowMovesInItsGroup() = theFirstRowMoves("idle", whileOpen = false)

    @Test
    fun writtenWordsStayWhenTheRowMovesAndWhenItsGroupIsFolded() = runTest {
        val fake = open()
        overview()
        val words = "ask-words-${id("look")}"
        scrollTo(words).performTextInput("A bit larger")
        settle()
        above("threads-REVIEW", words)
        fake.change(member("worker", "pay", "done"))
        settle()
        above("thread-${id("pay")}", words)
        scrollTo(words).assertTextContains("A bit larger")
        fake.play("worker", Turn.QUESTION)
        settle()
        scrollTo("written-0").performTextInput("index.md")
        settle()
        above("threads-WAITING", words)
        repeat(2) {
            scrollTo("threads-WAITING").performClick()
            settle()
        }
        scrollTo("written-0").assertTextContains("index.md")
        scrollTo(words).assertTextContains("A bit larger")
        go("overview-DECISIONS", "overview-THREADS")
        scrollTo("thread-${id("pay")}").performClick()
        settle()
        systemBack()
        settle()
        scrollTo(words).assertTextContains("A bit larger")
    }

    @Test
    fun finishedWorkToLookAtIsNotHiddenInResolved() = runTest {
        val fake = open {
            missions(
                shopOf(
                    listOf(part("cart", "The cart", "done", session = "worker")),
                    listOf(ask("look", "The new cart", look = true, part = "cart")),
                )
            )
            change(member("worker", "cart", "done"))
        }
        overview()
        waits(ThreadGroup.REVIEW, 1)
        tag("thread-${id("cart")}").assertDoesNotExist()
        scrollTo("ask-${id("look")}")
            .assert(hasAnyDescendant(hasText("The cart", substring = true)))
        scrollTo("ask-look-${id("look")}").performClick()
        settle()
        tag("overview").assertDoesNotExist()
        systemBack()
        settle()
        scrollTo("ask-good-${id("look")}").performClick()
        settle()
        assertEquals(JsonPrimitive(id("look")), fake.params("missions.answer").single()["ask"])
        tag("threads-REVIEW").assertDoesNotExist()
        waits(ThreadGroup.RESOLVED, 1)
    }

    @Test
    fun theGoalAndWhatCameOfItStandAboveTheThreads() = runTest {
        open {
            missions(
                shopOf(
                    emptyList(),
                    reached =
                        buildJsonObject {
                            put("at", 5)
                            put("how", "Ordered a kite.")
                            putJsonArray("next") { add("Sell reefs") }
                        },
                )
            )
        }
        overview()
        compose.onNodeWithText("Goal reached").assertExists()
        compose.onNodeWithText("Ordered a kite.").assertExists()
        compose.onNodeWithText("No threads yet", substring = true).assertExists()
        compose.onNodeWithText("People can order in the new shop.").assertExists()
        above("overview-goal", "overview-THREADS")
        go("overview-DECISIONS")
        compose.onNodeWithText("Goal reached").assertDoesNotExist()
        compose.onNodeWithText("People can order in the new shop.").assertDoesNotExist()
        go("overview-THREADS", "project-next-0")
        tag("overview").assertDoesNotExist()
        tag("message").assertTextContains("Go on with this: Sell reefs")
    }

    @Test
    fun theThreadsBeginWithTheGoalAndTheProgressAndAPressOpensTheGoal() = runTest {
        open()
        overview()
        tag("project-progress").assertTextEquals("1 of 3 threads done")
        above("overview-goal", "project-progress")
        above("project-progress", "overview-THREADS")
        go("overview-goal")
        tag("text-field").assertTextContains("People can order in the new shop.")
        go("settings-back", "settings-close")
        tag("overview").assertExists()
    }

    @Test
    fun anArchivedProjectShowsItsThreadsAndTakesNoAnswer() = runTest {
        open {
            missions(
                shopOf(
                    listOf(part("pay", "The payment page", "working", session = "gone")),
                    listOf(ask("name", "What is the shop called?", choices = listOf("Kite"))),
                    archivedAt = now,
                )
            )
            change(member("late", "pay"))
            play("late", Turn.APPROVAL)
        }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}", "project-overview")
        waits(ThreadGroup.ARCHIVED, 1)
        scrollTo("thread-${id("pay")}").assertHasNoClickAction()
        tag("request").assertDoesNotExist()
        scrollTo("ask-choice-${id("name")}-0").assertIsNotEnabled()
    }

    @Test
    fun aDecisionIsKeptOrTalkedAbout() = runTest {
        val fake = open()
        overview()
        go("overview-DECISIONS")
        assertEquals(1, fake.params("missions.seen").size)
        tag("decision-${id("blue")}").assertDoesNotExist()
        go("decisions-small")
        tag("decision-${id("blue")}").assertExists()
        go("decision-keep-${id("card")}")
        assertEquals(
            JsonPrimitive(id("card")),
            fake.params("missions.keepDecision").single()["decision"],
        )
        tag("decision-keep-${id("card")}").assertDoesNotExist()
        if (compose.onAllNodesWithTag("decision-${id("card")}").fetchSemanticsNodes().isEmpty())
            go("decisions-small")
        scrollTo("decision-change-${id("card")}").performClick()
        settle()
        tag("overview").assertDoesNotExist()
        tag("message").assertTextContains("About your decision “Cards only”: ")
    }

    @Test
    fun aMemoryRefreshKeepsTheDraftAndItsOriginalTime() = runTest {
        val fake = open()
        overview()
        go("title-press")
        memory()
        tag("text-field").performTextReplacement("My draft")
        settle()
        val original =
            fake.missions.detail("shop")!!["files"]!!.jsonArray.single().jsonObject["updatedAt"]
        val reply = fake.hold("missions.writeFile")
        fake.failNext("missions.writeFile", "conflict", "The file changed.")
        go("save-text")
        fake.change(
            fake.missions.add(
                "shop",
                "New shop",
                "🌱",
                session = "chat",
                files = mapOf("index.md" to "New memory"),
            )
        )
        reply.complete(Unit)
        settle()
        assertEquals(2, fake.params("missions.readFile").size)
        tag("text-field").assertTextContains("My draft")
        tag("save-text").assertIsNotEnabled()
        tag("changed-elsewhere").assertExists()
        assertEquals(original, fake.params("missions.writeFile").single()["ifUpdatedAt"])
        val latest =
            fake.missions.detail("shop")!!["files"]!!.jsonArray.single().jsonObject["updatedAt"]
        go("save-mine")
        assertEquals(latest, fake.params("missions.writeFile").last()["ifUpdatedAt"])
    }

    @Test
    fun savingMemoryKeepsLaterWordsAndUsesTheSavedTime() = runTest {
        val fake = open()
        overview()
        go("title-press")
        memory()
        val refresh = fake.hold("missions.readFile")
        val gate = fake.hold("missions.writeFile")
        tag("text-field").performTextReplacement("One")
        go("save-text")
        tag("text-field").performTextReplacement("One more")
        gate.complete(Unit)
        settle()
        val saved =
            fake.missions.detail("shop")!!["files"]!!.jsonArray.single().jsonObject["updatedAt"]
        tag("text-field").assertTextContains("One more")
        tag("save-text").assertIsNotEnabled()
        assertEquals(2, fake.params("missions.readFile").size)
        assertEquals(1, fake.params("missions.writeFile").size)
        refresh.complete(Unit)
        settle()
        tag("save-text").assertIsEnabled()
        go("save-text")
        assertEquals(2, fake.params("missions.writeFile").size)
        assertEquals(saved, fake.params("missions.writeFile").last()["ifUpdatedAt"])
    }

    @Test
    fun savingRulesKeepsLaterWords() = runTest {
        val fake = open()
        overview()
        go("title-press", "settings-rules")
        val gate = fake.hold("missions.update")
        tag("text-field").performTextReplacement("One")
        go("save-text")
        tag("text-field").performTextReplacement("One more")
        gate.complete(Unit)
        settle()
        tag("text-field").assertTextContains("One more")
        go("save-text")
        assertEquals(2, fake.params("missions.update").size)
    }

    @Test
    fun editingRulesKeepsTheDraftWhenAnotherDeviceChangesThem() = runTest {
        val fake = open()
        overview()
        go("title-press", "settings-rules")
        tag("text-field").performTextReplacement("My draft")
        fake.change(fake.missions.add("shop", session = "chat", rules = "New rules"))
        settle()
        tag("save-text").assertIsNotEnabled()
        assertTrue(fake.params("missions.update").isEmpty())
        tag("text-field").assertTextContains("My draft")
        tag("changed-elsewhere").assertExists()
    }

    @Test
    fun rulesAndMemoryAreReadAndChanged() = runTest {
        val fake = open()
        overview()
        go("title-press", "settings-rules")
        tag("text-field").assertTextContains("- Ask before a release.")
        tag("text-field").performTextReplacement("- Never on a Friday.")
        go("save-text")
        val change = fake.params("missions.update").single()
        assertEquals(setOf("id", "rules"), change.keys)
        tag("save-text").assertDoesNotExist()
        go("settings-back")
        memory()
        tag("text-field").assertTextContains("The shop sells kites.")
        tag("text-field").performTextReplacement("The shop sells reefs.")
        go("settings-back")
        assertEquals(
            JsonPrimitive("The shop sells reefs."),
            fake.params("missions.writeFile").single()["text"],
        )
        memory()
        tag("text-field").assertTextContains("The shop sells reefs.")
    }

    @Test
    fun aProjectIsArchivedAndComesBack() = runTest {
        val fake = open()
        overview()
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("overview")))
            .performClick()
        go("project-archive", "confirm")
        assertEquals(JsonPrimitive(true), fake.params("missions.archive").single()["archived"])
        go("project-bring-back")
        assertEquals(JsonPrimitive(false), fake.params("missions.archive").last()["archived"])
        tag("project-bring-back").assertDoesNotExist()
    }

    @Test
    fun archivedQuestionsWaitForTheProjectToComeBack() = runTest {
        val fake = open { shop(archivedAt = now, blocks = true) }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}", "project-overview")
        val choice = "ask-choice-${id("name")}-0"
        val good = "ask-good-${id("look")}"
        val send = "ask-send-${id("name")}"
        scrollTo(choice).assertIsNotEnabled()
        scrollTo(good).assertIsNotEnabled()
        scrollTo("ask-words-${id("name")}").performTextInput("Reef")
        tag(send).assertIsNotEnabled()
        scrollTo("project-bring-back").performClick()
        settle()
        scrollTo(choice).assertIsEnabled()
        scrollTo(good).assertIsEnabled()
        scrollTo(send).performClick()
        settle()
        assertEquals(JsonPrimitive("Reef"), fake.params("missions.answer").single()["text"])
    }

    @Test
    fun anArchivedProjectStandsBelowTheOthers() = runTest {
        open { shop(archivedAt = now) }
        tag("place-MISSIONS").assertContentDescriptionEquals("Projects")
        go("place-MISSIONS")
        tag("project-${id("shop")}").assertDoesNotExist()
        compose.onNodeWithText("Give away a stream of work").assertIsDisplayed()
        tag("project-new").assertIsDisplayed().assertIsEnabled()
        go("projects-archived")
        tag("project-${id("shop")}")
            .assertContentDescriptionContains("New shop, archived", substring = true)
    }

    @Test
    fun theCoordinatorGetsProjectToolsAfterConfirmingPermissions() = runTest {
        open {
            shop()
            val entry = agents.getValue("agents").jsonArray.first().jsonObject
            agents = buildJsonObject {
                putJsonArray("agents") {
                    addJsonObject {
                        entry.forEach { (key, value) -> put(key, value) }
                        put("id", "grok")
                        put("name", "Grok Build")
                        put("tools", true)
                    }
                }
            }
        }
        go("place-MISSIONS", "project-new")
        go("project-more")
        loaded("project-coordinator")
        compose
            .onNodeWithText("Project tools are available once the agent confirms its permissions.")
            .assertExists()
    }

    @Test
    fun pickingTheDefaultModelsLeavesANewProjectUnchanged() = runTest {
        open()
        go("place-MISSIONS", "project-new", "project-more")
        for (row in listOf("project-coordinator", "project-worker")) {
            go(row, "all-models")
            tag("model-default").assertIsSelected()
            go("model-default")
        }
        systemBack()
        settle()
        compose.onNodeWithText("Discard this new project?").assertDoesNotExist()
        tag("project-form").assertDoesNotExist()
        tag("projects").assertExists()
    }

    @Test
    fun backAsksBeforeDiscardingCustomRules() = runTest {
        open()
        go("place-MISSIONS", "project-new", "project-more")
        tag("project-rules").performScrollTo().performTextReplacement("Ask before publishing.")
        settle()
        systemBack()
        settle()
        compose.onNodeWithText("Discard this new project?").assertExists()
    }

    @Test
    fun backProtectsRulesWhileDisconnected() = runTest {
        val fake = open()
        go("place-MISSIONS", "project-new", "project-more")
        val rules = "Ask before publishing."
        tag("project-rules").performScrollTo().performTextReplacement(rules)
        settle()
        fake.drop()
        settle()
        tag("project-send").assertIsNotEnabled()
        systemBack()
        settle()
        compose.onNodeWithText("Discard this new project?").assertExists()
        go("cancel")
        fake.connect()
        settle()
        tag("project-rules").assertTextContains(rules)
    }

    @Test
    fun aNewProjectKeepsItsGoalAcrossPanes() = runTest {
        open()
        go("place-MISSIONS", "project-new")
        tag("project-goal").performTextInput("Book a lesson")
        for (width in listOf(840, 400)) {
            org.robolectric.RuntimeEnvironment.setQualifiers("w${width}dp-h900dp")
            compose.activityRule.scenario.recreate()
            settle()
            tag("project-goal").assertTextContains("Book a lesson")
        }
    }

    @Test
    fun aNewProjectNeedsLittleAndStartsAtOnce() = runTest {
        val fake = open()
        go("place-MISSIONS", "project-new")
        tag("project-send").assertIsNotEnabled()
        tag("project-title").performTextInput("Kite school")
        tag("project-goal").performTextInput("People can book a lesson.")
        go("project-send")
        val plan = fake.params("missions.create").single()
        assertEquals(JsonPrimitive("Kite school"), plan["title"])
        assertEquals(JsonPrimitive("People can book a lesson."), plan["goal"])
        assertEquals(JsonArray(listOf(JsonPrimitive("p"))), plan["folders"])
        assertEquals(JsonPrimitive(4), plan["maxSessions"])
        assertEquals(JsonPrimitive(false), plan["endless"])
        tag("overview").assertDoesNotExist()
        tag("project-starting").assertExists()
        compose.onNodeWithText("The coordinator has not started yet.").assertExists()
    }

    @Test
    fun theOnlyFolderOfANewProjectCanBeTakenOut() = runTest {
        val fake = open()
        go("place-MISSIONS", "project-new")
        tag("project-title").performTextInput("Kite school")
        tag("project-goal").performTextInput("People can book a lesson.")
        tag("project-folder-p").assertExists()
        go("project-folder-out-p")
        tag("project-folder-p").assertDoesNotExist()
        go("project-send")
        tag("project-form-problem").assertExists()
        assertTrue(fake.params("missions.create").isEmpty())
        go("project-context", "project-add-folder", "project-folder-agree", "project-in-p")
        tag("project-folder-p").assertExists()
        go("project-send")
        assertEquals(
            JsonArray(listOf(JsonPrimitive("p"))),
            fake.params("missions.create").single()["folders"],
        )
    }

    @Test
    fun aNewProjectKeepsItsFieldsWhenTheComputerReturns() = runTest {
        val fake = open()
        val machine = shell.machines.value!!.single()
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    val draft =
                        androidx.compose.runtime.remember {
                            MissionDraft(originalComputer = machine.entry.id)
                        }
                    NewMission(listOf(machine.source()), draft, null) { _, _ -> }
                }
            }
        }
        settle()
        tag("project-title").performTextInput("Kite school")
        fake.drop()
        settle()
        fake.connect()
        settle()
        tag("project-title").assertTextContains("Kite school")
    }

    @Test
    fun aNewProjectSurvivesAConnectionLoss() = runTest {
        val fake = open()
        go("place-MISSIONS", "project-new")
        tag("project-title").performTextInput("Kite school")
        tag("project-goal").performTextInput("People can book a lesson.")
        go("project-more")
        tag("project-rules").performTextReplacement("Ask before changing prices.")
        fake.drop()
        settle()
        tag("project-send").assertIsNotEnabled()
        fake.connect()
        settle()
        tag("project-title").assertTextContains("Kite school")
        tag("project-goal").assertTextContains("People can book a lesson.")
        tag("project-rules").assertTextContains("Ask before changing prices.")
        tag("project-send").assertIsEnabled()
    }

    @Test
    fun reportsAreOneQuietLineThatOpens() = runTest {
        open(
            listOf(
                said(1, "Start with the cart", now - 2 * DAY),
                said(2, "Go on", now - 2),
                said(3, "The cart is done.", now - 1, news = 1),
                said(4, "The mails are done.", now, news = 2),
            )
        )
        go("place-MISSIONS", "project-${id("shop")}")
        loaded("timeline")
        tag("timeline").performScrollToNode(hasTestTag("news"))
        compose.onNodeWithText("The cart is done.").assertDoesNotExist()
        tag("news").assertTextContains("3 sessions reported · 2 parts merged", substring = true)
        go("news")
        compose.onNodeWithText("The cart is done.").assertExists()
        compose.onNodeWithText("Start with the cart").assertDoesNotExist()
        tag("timeline").performScrollToNode(hasTestTag("earlier"))
        go("earlier")
        tag("timeline").performScrollToNode(hasText("Start with the cart"))
    }

    private fun line(seq: Int, act: String, vararg threads: Pair<String, String>) =
        buildJsonObject {
            put("kind", "threads")
            put("id", "l$seq")
            put("seq", seq)
            put("rev", seq)
            put("time", now)
            put("act", act)
            putJsonArray("threads") {
                for ((name, title) in threads) addJsonObject {
                    put("id", id(name))
                    put("session", null as String?)
                    put("title", title)
                }
            }
        }

    @Test
    fun theChatSaysWhichThreadsWereStartedAndWrittenTo() = runTest {
        open(
            listOf(
                line(1, "started", "cart" to "The cart"),
                line(2, "sent", "mail" to "The mails"),
                line(3, "put-aside", "other" to "One\u202ETwo"),
            )
        )
        go("place-MISSIONS", "project-${id("shop")}")
        loaded("timeline")
        for ((item, words) in
            listOf(
                "item-l1" to "Started the thread The cart, resolved",
                "item-l2" to "Wrote to the thread The mail after an order, suggested",
            )) {
            tag("timeline").performScrollToNode(hasTestTag(item))
            compose.waitUntil(10000) {
                testScheduler.runCurrent()
                compose.onAllNodesWithContentDescription(words).fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithContentDescription(words).assertHasNoClickAction()
        }
        tag("timeline").performScrollToNode(hasTestTag("item-l3"))
        compose
            .onNodeWithContentDescription("Thread One", substring = true)
            .assert(hasContentDescription("202E", substring = true))
    }

    @Test
    fun aComputerWithoutProjectsIsNeverAsked() = runTest {
        val fake = open {}
        tag("session-chat").assertExists()
        go("place-MISSIONS")
        tag("project-new").assertIsNotEnabled()
        compose.onNodeWithText(MISSIONS_UPDATE).assertExists()
        assertTrue(fake.calls.none { it.method.startsWith("missions.") })
    }

    private fun TestScope.projectMenu() {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("overview")))
            .performClick()
        settle()
    }

    private fun TestScope.chooseNotices(level: String) {
        projectMenu()
        go("project-notices", "notices-$level")
    }

    private val allNotices =
        listOf("all", "coordinator-and-needs-you", "coordinator", "needs-you", "nothing")

    private fun chosenNotices() = allNotices.filter { level ->
        val node = tag("notices-$level").fetchSemanticsNode()
        node.config[SemanticsProperties.Selected]
    }

    @Test
    fun howMuchAProjectNotifiesIsChosenInItsMenu() = runTest {
        val fake = open()
        overview()
        projectMenu()
        tag("project-notices")
            .assertTextContains("Notifications")
            .assertTextContains("Coordinator and what needs you")
        go("project-notices")
        assertEquals(listOf("coordinator-and-needs-you"), chosenNotices())
        for (level in allNotices) tag("notices-$level").assertHeightIsAtLeast(48.dp)
        tag("notices-coordinator").assertTextContains("Not when a thread waits for you")
        go("notices-nothing")
        val sent = fake.params("missions.update").single()
        assertEquals(setOf("id", "notify"), sent.keys)
        assertEquals(JsonPrimitive("nothing"), sent["notify"])
        projectMenu()
        tag("project-notices").assertTextContains("Nothing")
        go("project-notices")
        assertEquals(listOf("nothing"), chosenNotices())
        go("notices-nothing")
        assertEquals("the same choice is not sent again", 1, fake.params("missions.update").size)
    }

    @Test
    fun aLevelThatCouldNotBeSavedSaysSoAndStaysAsItWas() = runTest {
        val fake = open()
        overview()
        fake.failNext("missions.update", "internal", "The disk is full.")
        chooseNotices("all")
        compose.onNodeWithText("The disk is full.").assertExists()
        projectMenu()
        tag("project-notices").assertTextContains("Coordinator and what needs you")
    }

    @Test
    fun theLevelWaitsForTheComputer() = runTest {
        val fake = open()
        overview()
        projectMenu()
        go("project-notices")
        fake.drop()
        settle()
        for (level in allNotices) tag("notices-$level").assertIsNotEnabled()
        dismissSheet()
        settle()
        projectMenu()
        tag("project-notices").assertIsNotEnabled()
    }

    @Test
    fun aServerWithoutLevelsHasNoRowForThem() = runTest {
        open { shop(notify = null) }
        overview()
        projectMenu()
        tag("project-archive").assertExists()
        tag("project-notices").assertDoesNotExist()
    }

    @Test
    fun theOverviewOffersSettingsWithoutLevelsEvenIfTheProjectHasOne() = runTest {
        open {
            shop()
            features -= MISSION_NOTICES
        }
        overview()
        projectMenu()
        tag("project-settings").assertIsEnabled()
        tag("project-notices").assertDoesNotExist()
    }

    @Test
    fun aLevelOfALaterServerIsNoneOfTheChoices() = runTest {
        open { shop(notify = "at-night") }
        overview()
        projectMenu()
        go("project-notices")
        assertEquals(emptyList<String>(), chosenNotices())
    }

    @Test
    fun anArchivedProjectCanStillBeMadeQuiet() = runTest {
        val fake = open { shop(archivedAt = now) }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}", "project-overview")
        projectMenu()
        tag("project-settings").assertIsEnabled()
        tag("project-pause").assertDoesNotExist()
        tag("project-resume").assertDoesNotExist()
        tag("project-notices").assertIsEnabled()
        go("project-notices", "notices-nothing")
        assertEquals(JsonPrimitive("nothing"), fake.params("missions.update").single()["notify"])
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-mdpi", fontScale = 2f)
    fun theLevelsCanBeReadWithLargeText() = runTest {
        open()
        go("place-MISSIONS")
        tag("projects").performTouchInput { swipeUp() }
        go("project-${id("shop")}", "project-overview")
        projectMenu()
        go("project-notices")
        for (level in allNotices) {
            tag("notices-list").performScrollToNode(hasTestTag("notices-$level"))
            tag("notices-$level").assertIsDisplayed()
        }
    }
}
