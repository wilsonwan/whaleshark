package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.MISSION_SUGGESTIONS
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.StartedThread
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ThreadLinesTest : ProjectChatFixture() {
    private val begun =
        listOf(
            ask(1, "Do these two things"),
            say(2, "Starting both, one thread each."),
            line(3, STARTED, cart),
            line(4, STARTED, pay),
        )

    @Test
    fun aSentenceHasALineForEachThreadItStarted() = runTest {
        val fake = open(begun)
        openChat()
        assertEquals("Started the thread The cart, working", heard("cart"))
        assertEquals("Started the thread The payment page, idle", heard("pay"))
        threadLine("cart")
            .assertHeightIsAtLeast(48.dp)
            .assertHasClickAction()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
        assertTrue(top("item-a2") < top("thread-line-${id("cart")}"))
        assertTrue(top("thread-line-${id("cart")}") < top("thread-line-${id("pay")}"))
        gone("item-l3")
        assertEquals("every thread is listed", 0, fake.reads())
        fake.change(thread("cart", "The basket", "resolved", "one"))
        settle()
        assertEquals("Started the thread The basket, resolved", heard("cart"))
        assertEquals("Started the thread The payment page, idle", heard("pay"))
        assertEquals(0, fake.reads())
    }

    @Test
    fun aLineSaysHowItsThreadStandsNow() = runTest {
        val fake = open(begun)
        openChat()
        fun name(text: String) =
            compose.onNode(hasText(text) and !hasTestTag("item-a2"), useUnmergedTree = true)
        val states =
            mapOf(
                "waiting" to "waiting on you",
                "landing" to "landing",
                "review" to "ready for review",
                "queued" to "starts when there is room",
                "suggested" to "suggested",
                "archived" to "archived",
                "resolved" to "resolved",
                "a later word" to "idle",
                "working" to "working",
            )
        for ((state, words) in states) {
            fake.change(thread("cart", cart.second, state, "one"))
            settle()
            assertEquals("Started the thread The cart, $words", heard("cart"))
            name("The cart").assertExists()
            compose
                .onNodeWithTag("thread-sign-${id("cart")}", useUnmergedTree = true)
                .assertWidthIsEqualTo(16.dp)
        }
        fake.change(member("two", "pay", "stopped"))
        settle()
        assertEquals("Started the thread The payment page, stopped", heard("pay"))
        name("Stopped").assertExists()
        fake.change(thread("pay", pay.second, "working", "two"))
        settle()
        assertEquals("Started the thread The payment page, working", heard("pay"))
        name("Stopped").assertDoesNotExist()
    }

    @Test
    fun aHiddenCharacterInANameIsShown() = runTest {
        open(begun, threads = listOf(thread("cart", "One\u202ETwo"), thread("pay", "Pay")))
        openChat()
        assertTrue(heard("cart"), "202E" in heard("cart"))
    }

    @Test
    fun aQuestionInAThreadShowsInItsLineAndInTheOverview() = runTest {
        val fake = open(begun)
        openChat()
        fake.play("one", Turn.QUESTION)
        fake.change(thread("cart", cart.second, "waiting", "one"))
        settle()
        assertEquals("Started the thread The cart, waiting on you", heard("cart"))
        go("project-overview")
        tag("overview-list").performScrollToNode(hasTestTag("threads-WAITING"))
        tag("overview-list").performScrollToNode(hasTestTag("thread-${id("cart")}"))
        assertTrue(top("threads-WAITING") < top("thread-${id("cart")}"))
    }

    @Test
    fun aPressOpensTheThreadAndBackLeadsToTheSamePlace() = runTest {
        val long = (11..40).map { say(it, "Message $it\n\nwith more\n\nto read") }
        open(begun + long)
        openChat()
        tag("timeline").performScrollToNode(hasTestTag("item-a2"))
        tag("message").performTextInput("Half a thought")
        settle()
        val place = top("thread-line-${id("cart")}")
        go("thread-line-${id("cart")}")
        gone("project-overview")
        compose.onNodeWithText("Session one").assertExists()
        systemBack()
        settle()
        tag("project-overview").assertExists()
        assertEquals(place, top("thread-line-${id("cart")}"), 1f)
        tag("message").assertTextContains("Half a thought")
        systemBack()
        settle()
        tag("projects").assertExists()
    }

    @Test
    fun aThreadThatIsNotListedIsReadWithItsProjectOnce() = runTest {
        val fake = open(begun, threads = listOf(thread("pay", pay.second, "idle", "two")))
        openChat()
        assertEquals("Started the thread The cart, working", heard("cart"))
        assertEquals(1, fake.reads())
        threadLine("cart").assertHasClickAction()
        fake.change(member("one", "cart", "idle"))
        settle()
        assertEquals("Started the thread The cart, idle", heard("cart"))
    }

    @Test
    fun aProjectThatCannotBeReadGivesTheNameOnly() = runTest {
        val fake =
            open(begun, threads = emptyList()) {
                shop()
                failNext("missions.get", "internal", "It failed")
            }
        openChat()
        assertEquals("Started the thread The cart", heard("cart"))
        compose
            .onNodeWithTag("thread-sign-${id("cart")}", useUnmergedTree = true)
            .assertDoesNotExist()
        threadLine("cart").assertHasNoClickAction()
        assertEquals(1, fake.reads())
    }

    @Test
    fun aThreadThatTheProjectDoesNotHaveOpensTheSessionOfTheMessage() = runTest {
        open(
            listOf(
                ask(1, "Begin"),
                say(2, "On it."),
                line(3, STARTED, "gone" to "An old thread", session = "two"),
                line(4, STARTED, "lost" to "A lost thread", session = "nowhere"),
            )
        )
        openChat()
        assertEquals("Started the thread An old thread", heard("gone"))
        threadLine("lost").assertHasNoClickAction()
        go("thread-line-${id("gone")}")
        compose.onNodeWithText("Session two").assertExists()
    }

    @Test
    fun anArchivedProjectIsReadForItsLines() = runTest {
        val fake = open(begun, threads = emptyList()) { shop(archivedAt = now) }
        go("place-MISSIONS")
        go("projects-archived", "project-${id("shop")}")
        assertEquals("Started the thread The cart, working", heard("cart"))
        assertEquals(1, fake.reads())
        gone("first-threads")
    }

    @Test
    fun aComputerThatIsAwayKeepsTheLines() = runTest {
        val fake = open(begun)
        openChat()
        fake.disconnect(MachineState.Offline("away"))
        settle()
        assertEquals("Started the thread The cart, working", heard("cart"))
        threadLine("cart").assertHasClickAction()
    }

    @Test
    fun aLineWithoutASentenceStandsAlone() = runTest {
        open(
            listOf(
                ask(1, "Tell the cart to use blue"),
                line(2, SENT, cart),
                line(3, "paused", pay),
            )
        )
        openChat()
        assertEquals("Wrote to the thread The cart, working", heard("cart"))
        assertEquals("Thread The payment page, idle", heard("pay"))
        tag("item-l2").assertExists()
        tag("item-l3").assertExists()
        gone("wrote")
    }

    @Test
    fun aSessionThatWasMovedInOrTakenOutHasALineOfItsOwn() = runTest {
        open(
            listOf(
                ask(1, "Begin"),
                say(2, "On it."),
                line(3, MOVED_ACT, cart),
                line(4, LEFT_ACT, "gone" to "The old basket", session = "two"),
            )
        )
        openChat()
        assertEquals("Moved into the project: The cart, working", heard("cart"))
        assertEquals("Left the project: The old basket", heard("gone"))
        tag("item-l3").assertExists()
        tag("item-l4").assertExists()
        go("thread-line-${id("gone")}")
        compose.onNodeWithText("Session two").assertExists()
    }

    private fun removed(name: String) = buildJsonObject {
        put("id", id(name))
        put("seq", 1)
        put("kind", "mission-thread")
        putJsonObject("data") { put("removed", true) }
    }

    private fun member(name: String, isMovedIn: Boolean) =
        if (isMovedIn) member(name, name)
        else FakeMachine.session(name).sessionData { put("title", "Session $name") }

    @Test
    fun anOpenSessionKeepsItsDraftWhenItIsMovedInAndTakenOut() = runTest {
        val fake = open()
        fake.change(member("mine", isMovedIn = false))
        settle()
        go("session-mine")
        tag("message").performTextInput("Half a thought")
        settle()
        for (isMovedIn in listOf(true, false)) {
            fake.change(member("mine", isMovedIn))
            fake.change(
                if (isMovedIn) thread("mine", "Session mine", "idle", "mine") else removed("mine")
            )
            settle()
            compose.onNodeWithText("Session mine").assertExists()
            tag("message").assertTextContains("Half a thought")
        }
    }

    @Test
    fun anOpenThreadKeepsItsDraftWhenItIsTakenOut() = runTest {
        val fake = open(begun)
        openChat()
        go("thread-line-${id("cart")}")
        tag("message").performTextInput("Half a thought")
        settle()
        fake.change(member("one", isMovedIn = false))
        fake.change(removed("cart"))
        settle()
        compose.onNodeWithText("Session one").assertExists()
        tag("message").assertTextContains("Half a thought")
        systemBack()
        settle()
        assertEquals(0, compose.onAllNodesWithText("Session two").fetchSemanticsNodes().size)
    }

    @Test
    fun moreThanFourLinesFoldAndOpenInPlace() = runTest {
        val many = (1..6).map { "t$it" to "Thread $it" }
        open(
            listOf(ask(1, "Begin"), say(2, "Six threads."), line(3, STARTED, *many.toTypedArray())),
            threads = many.map { (name, title) -> thread(name, title) },
        )
        openChat()
        threadLine("t3").assertExists()
        gone("thread-line-${id("t4")}")
        tag("more-threads").assertTextEquals("and 3 more").assertHeightIsAtLeast(48.dp)
        go("more-threads")
        find("thread-line-${id("t6")}")
        gone("more-threads")
        RuntimeEnvironment.setQualifiers("w900dp-h400dp")
        compose.activityRule.scenario.recreate()
        settle()
        find("thread-line-${id("t6")}")
    }

    @Test
    fun theButtonsOfAnAnswerComeAfterItsLines() = runTest {
        open(begun)
        openChat()
        find("copy-answer")
        assertTrue(top("thread-line-${id("pay")}") < top("copy-answer"))
    }

    @Test
    fun theFirstThreadsSayThatNobodyHasToWait() = runTest {
        val first = begun
        val fake =
            open(
                first,
                threads =
                    listOf(
                        thread("cart", cart.second, "working", "one", createdAt = now + 3000),
                        thread("pay", pay.second, "working", "two", createdAt = now + 4000),
                        thread("mail", mail.second, "suggested"),
                    ),
            )
        openChat()
        find("first-threads")
            .assertTextEquals("Threads work on their own. You can go on writing here.")
        assertEquals(1, compose.onAllNodesWithTag("first-threads").fetchSemanticsNodes().size)
        fake.publish("chat", ask(5, "And the mails?"))
        settle()
        gone("first-threads")
    }

    @Test
    fun aProjectThatWorkedBeforeDoesNotExplainItsThreads() = runTest {
        val fake = open(begun)
        openChat()
        find("item-a2")
        gone("first-threads")
        fake.change(thread("cart", cart.second, "working", "one", createdAt = now + 3000))
        settle()
        gone("first-threads")
    }

    private val answer = say(9, "Both are done.")

    @Test
    fun newsAboutOneThreadStandsAboveTheAnswer() = runTest {
        open(
            listOf(
                news(5, "The cart is done.", cart, merged = 1),
                step(6),
                say(9, "The cart is done and merged."),
            )
        )
        app.phone.projectSteps(true)
        openChat()
        assertEquals("News from the thread The cart, working", heard("cart"))
        assertTrue(top("thread-line-${id("cart")}") < top("item-a9"))
        gone("news-text")
        tag("what-was-reported")
            .assertContentDescriptionEquals("What was reported")
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Collapsed"))
        go("what-was-reported")
        tag("what-was-reported")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Expanded"))
        find("news-text").assertTextEquals("The cart is done.")
        tag("steps").assertExists()
        gone("opened-threads")
        go("thread-line-${id("cart")}")
        compose.onNodeWithText("Session one").assertExists()
    }

    @Test
    fun newsAboutSeveralThreadsCountsThemAndOpensToEach() = runTest {
        open(
            listOf(
                news(5, "The cart is done.", cart, reported = 2),
                news(6, "The page is done.", pay, cart, reported = 3),
                line(7, SENT, mail),
                step(8),
                answer,
            )
        )
        openChat()
        tag("news").assertTextEquals("3 threads").assertHeightIsAtLeast(48.dp)
        gone("wrote")
        go("news")
        for (name in listOf("cart", "pay", "mail")) find("thread-line-${id(name)}")
        assertEquals("Wrote to the thread The mail after an order, suggested", heard("mail"))
        assertEquals("News from the thread The cart, working", heard("cart"))
        tag("timeline").performScrollToNode(hasText("The cart is done."))
        tag("timeline").performScrollToNode(hasText("The page is done."))
        go("news")
        gone("news-text")
        gone("opened-threads")
    }

    @Test
    fun newsStaysQuietUntilASentenceFollowsAndKeepsWhatIsOpen() = runTest {
        val fake =
            open(
                listOf(
                    ask(1, "Go on"),
                    news(5, "Three are done.", cart, pay, mail, merged = 2, decided = 1),
                    step(6),
                )
            )
        openChat()
        tag("news").assertTextEquals("3 threads reported · 2 parts merged · 1 decision")
        go("news")
        find("opened-threads")
        find("news-text")
        val height = tag("news").fetchSemanticsNode().size.height
        fake.publish("chat", say(7, "All", streaming = true))
        settle()
        tag("timeline").performScrollToNode(hasTestTag("news"))
        tag("news").assertTextEquals("3 threads")
        assertEquals(height, tag("news").fetchSemanticsNode().size.height)
        find("opened-threads")
        find("news-text")
    }

    @Test
    fun newsThatNamesNoThreadLooksAsBefore() = runTest {
        open(listOf(news(5, "The cart is done.", reported = 3, merged = 1), answer))
        openChat()
        tag("news").assertTextEquals("3 sessions reported · 1 part merged")
        go("news")
        find("news-text")
    }

    @Test
    fun severalThreadsWrittenToAreOneLine() = runTest {
        open(
            listOf(
                ask(1, "Tell both"),
                line(2, SENT, cart),
                line(3, SENT, pay),
                say(4, "I told them."),
            )
        )
        openChat()
        tag("wrote").assertTextEquals("2 threads")
        go("wrote")
        find("thread-line-${id("cart")}")
        find("thread-line-${id("pay")}")
        assertTrue(top("opened-threads") < top("item-a4"))
    }

    @Test
    fun aLineMovesToASentenceOfAnEarlierDay() = runTest {
        val before = now - 24 * 3_600_000L
        val many = (10..30).map { say(it, "Message $it\n\nof today") }
        open(
            listOf(
                ask(1, "Begin", before),
                say(2, "I start the cart.", before),
                line(3, STARTED, cart),
            ) + many
        )
        openChat()
        find("item-a10")
        assertTrue(top("item-a10") < top("thread-line-${id("cart")}"))
        find("earlier")
        val place = top("item-a10")
        go("earlier")
        assertEquals(place, top("item-a10"), 2f)
        assertTrue(top("thread-line-${id("cart")}") < top("item-a10"))
        find("item-a2")
        assertEquals("Started the thread The cart, working", heard("cart"))
        assertTrue(top("item-a2") < top("thread-line-${id("cart")}"))
    }

    @Test
    fun aLineMovesToASentenceOfAnOlderPage() = runTest {
        val timeline =
            (1..63).map { seq ->
                if (seq == 14) line(seq, STARTED, cart) else say(seq, "Message $seq\n\nof many")
            }
        val fake = open(timeline)
        openChat()
        val gate = fake.hold("timeline.fetch")
        find("item-a15")
        settle()
        assertTrue(top("item-a15") < top("thread-line-${id("cart")}"))
        val place = top("item-a15")
        gate.complete(Unit)
        awaits { !shows("timeline-loading") }
        settle()
        assertEquals("but for the bar that is gone", place, top("item-a15"), 4f)
        find("item-a13")
        assertTrue(top("item-a13") < top("thread-line-${id("cart")}"))
        assertTrue(top("thread-line-${id("cart")}") < top("item-a15"))
    }

    @Test
    fun aLineAtTheTopMovesToAnOlderPageWithoutTheText() = runTest {
        val timeline =
            (1..63).map { seq ->
                if (seq == 14) line(seq, SENT, cart) else say(seq, "Message $seq\n\nof many")
            }
        val fake = open(timeline)
        openChat()
        val gate = fake.hold("timeline.fetch")
        find("thread-line-${id("cart")}")
        settle()
        assertTrue(top("thread-line-${id("cart")}") < top("item-a15"))
        val place = top("item-a15")
        gate.complete(Unit)
        awaits { !shows("timeline-loading") }
        settle()
        assertEquals("but for the bar that is gone", place, top("item-a15"), 4f)
        find("thread-line-${id("cart")}")
        assertTrue(top("thread-line-${id("cart")}") < top("item-a13"))
    }

    @Test
    fun aNewLineAtTheEndOfTheChatStaysInView() = runTest {
        val fake = open((1..30).map { say(it, "Message $it\n\nof many") })
        openChat()
        fake.publish(
            "chat",
            say(31, "I start both."),
            line(32, STARTED, cart),
            line(33, STARTED, pay),
        )
        awaits { threadLine("pay").isDisplayed() && !shows("jump-latest") }
    }

    @Test
    fun aLineOpensTheThreadOfItsOwnComputer() = runTest {
        val fakes =
            listOf("laptop", "office").associateWith { name ->
                val chat = begun + say(9, "This is the $name.")
                FakeMachine(
                        backgroundScope,
                        listOf(
                            FakeMachine.project(),
                            member("chat"),
                            member("one", "cart").sessionData { put("title", "Cart of $name") },
                        ),
                        mapOf("chat" to chat),
                    )
                    .apply {
                        missions(missions.add("shop", "Shop of $name", session = "chat"))
                        connect()
                        change(thread("cart", "Cart of $name", "working", "one"))
                    }
            }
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
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                fakes.keys.map { MachineEntry(it, it, "sam", listOf(Address("$it.example", 22))) }
            )
        shell.load()
        settle()
        go("place-MISSIONS")
        for (name in fakes.keys) {
            compose.onNodeWithContentDescription("Shop of $name", substring = true).performClick()
            settle()
            find("item-a9")
            assertEquals("Started the thread Cart of $name, working", heard("cart"))
            go("thread-line-${id("cart")}")
            assertTrue(
                compose.onAllNodesWithText("Cart of $name").fetchSemanticsNodes().isNotEmpty()
            )
            systemBack()
            settle()
            find("item-a9")
            systemBack()
            settle()
        }
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun everyLineCanBePressedWithLargeTextOnASmallPhone() = runTest {
        val long = "The page where people pay for what they have put into the cart"
        open(
            begun +
                listOf(
                    news(5, "It is done.", mail),
                    say(6, "The mails are done."),
                    ask(7, "Tell the cart"),
                    line(8, SENT, "gone" to long, session = "two"),
                ),
            threads =
                listOf(
                    thread("cart", long, "waiting", "one"),
                    thread("pay", long, "idle", "two"),
                    thread("mail", long, "resolved", "two"),
                    thread("gone", long, "working", "two"),
                ),
        ) {
            shop()
            change(member("two", "pay", "stopped"))
        }
        openChat()
        for (name in listOf("cart", "pay", "mail", "gone")) {
            find("thread-line-${id(name)}").assertHasClickAction().assertHeightIsAtLeast(48.dp)
            val row = threadLine(name).fetchSemanticsNode().boundsInRoot
            val sign =
                compose
                    .onNodeWithTag("thread-sign-${id(name)}", useUnmergedTree = true)
                    .assertWidthIsEqualTo(16.dp)
                    .fetchSemanticsNode()
                    .boundsInRoot
            assertTrue("$name: $sign in $row", sign.left > row.left && sign.right <= row.right)
            assertTrue("$name: $row", row.right <= tag("timeline").fetchSemanticsNode().size.width)
        }
        find("what-was-reported").assertWidthIsAtLeast(48.dp)
    }

    private fun task(seq: Int, text: String, from: String = "chat") = ask(seq, text, from = from)

    private suspend fun TestScope.openThread(vararg timeline: JsonObject) {
        open(begun, others = mapOf("one" to timeline.toList()))
        openChat()
        go("thread-line-${id("cart")}")
    }

    @Test
    fun whatTheCoordinatorSaysToAThreadIsOneLine() = runTest {
        openThread(
            task(1, "Build the cart with these rules"),
            say(2, "On it."),
            task(3, "Use blue"),
            task(4, "From somewhere else", from = "two"),
        )
        compose.onNodeWithText("Build the cart", substring = true).assertDoesNotExist()
        compose
            .onNodeWithText("Task from the coordinator")
            .assertHasClickAction()
            .assertHeightIsAtLeast(48.dp)
        compose.onNodeWithText("From the coordinator").assertExists()
        compose.onNodeWithText("From somewhere else", substring = true).assertExists()
        compose.onNodeWithText("Task from the coordinator").performClick()
        settle()
        compose.onNodeWithText("Build the cart with these rules").assertExists()
        compose.onNodeWithText("Use blue").assertDoesNotExist()
        RuntimeEnvironment.setQualifiers("w900dp-h900dp")
        compose.activityRule.scenario.recreate()
        settle()
        tag("timeline").performScrollToNode(hasText("Build the cart with these rules"))
        find("show-chat")
        go("show-chat")
        tag("project-overview").assertExists()
        find("item-a2")
    }

    @Test
    fun aCoordinatorAnswerOpensTheChatAndReturningLeavesTheRecordClosed() = runTest {
        val record =
            example(45).changed {
                put("seq", 2)
                put("rev", 2)
                put("time", now + 2000)
                putJsonObject("answeredBy") { put("session", "chat") }
            }
        openThread(task(1, "Build the cart"), record, say(3, "I will run those tests."))
        val who = "Answered by the coordinator"
        tag("record").assertTextContains(who, substring = true).performClick()
        compose.onNodeWithText(who).performScrollTo().performClick()
        settle()
        tag("project-overview").assertExists()
        gone("record-sheet")
        go("thread-line-${id("cart")}")
        tag("record").assertTextContains(who, substring = true)
        gone("record-sheet")
        compose.onNodeWithText("I will run those tests.").assertExists()
    }

    @Test
    fun wordsOfThePersonThatWerePassedOnToAThreadAreNoSuchLine() = runTest {
        openThread(
            ask(1, "Build the cart in blue", from = "chat") { putJsonObject("forwarded") {} },
            say(2, "On it."),
        )
        compose.onNodeWithText("Build the cart in blue").assertExists()
        compose.onNodeWithText("Passed on from the project chat").assertExists()
        compose.onNodeWithText("Task from the coordinator").assertDoesNotExist()
    }

    private suspend fun TestScope.beganAs(words: String, changed: Boolean) {
        openThread(
            ask(1, "Build the cart in blue", from = "chat") {
                putJsonObject("suggestion") { if (changed) put("changed", true) }
            },
            say(2, "On it."),
            task(3, "Use blue"),
        )
        compose.onNodeWithText(words).assertHasClickAction().assertHeightIsAtLeast(48.dp)
        compose.onNodeWithText("Task from the coordinator").assertDoesNotExist()
        compose.onNodeWithText("From the coordinator").assertExists()
        compose.onNodeWithText("Build the cart in blue").assertDoesNotExist()
        compose.onNodeWithText(words).performClick()
        settle()
        compose.onNodeWithText("Build the cart in blue").assertExists()
        find("show-chat")
    }

    @Test
    fun aThreadThatBeganAsASuggestionSaysSo() = runTest {
        beganAs("Started from a suggestion", changed = false)
    }

    @Test
    fun aThreadSaysThatThePersonChangedItsSuggestion() = runTest {
        beganAs("Started from a suggestion that you changed", changed = true)
    }

    private fun desk() = shell.machines.value!!.single().sessions!!.missions.desk(id("shop"))

    @Test
    fun onlyAServerWithSuggestionsIsAskedToStartThemOrToChangeTheirTask() = runTest {
        val fake = open(begun)
        openChat()
        for (press in
            listOf<MissionDesk.() -> Unit>(
                { startThreads(listOf(id("mail"))) },
                { changeTask(id("mail"), "Write it", null) {} },
            )) {
            desk().press()
            settle()
            assertEquals(MISSIONS_UPDATE, desk().problem)
            desk().dismissProblem()
        }
        val asked = setOf("missions.startThreads", "missions.changeTask")
        assertTrue(fake.calls.none { it.method in asked })
    }

    @Test
    fun aPressStartsASuggestionAndChangesItsTask() = runTest {
        val fake =
            open(begun) {
                shop()
                features = features + MISSION_SUGGESTIONS
            }
        openChat()
        var started: List<StartedThread>? = null
        desk().startThreads(listOf(id("mail"))) { started = it }
        settle()
        assertEquals(listOf(StartedThread(id("mail"), MissionThreadState.QUEUED)), started)
        var saved = false
        desk().changeTask(id("mail"), "Write it", "") { saved = true }
        settle()
        assertTrue(saved)
        assertNull(desk().problem)
        assertEquals(
            Missions.changeTask(id("shop"), id("mail"), "Write it", "").params,
            fake.calls.last { it.method == "missions.changeTask" }.params,
        )
        fake.failNext("missions.changeTask", "conflict", "It changed")
        desk().changeTask(id("mail"), "Write more", "Old") {}
        settle()
        assertEquals(
            "It was changed in the meantime. Close it to see the new text.",
            desk().problem,
        )
    }

    @Test
    fun suggestedThreadsOpenNothingUntilTheyHaveASession() = runTest {
        val fake =
            open(
                listOf(
                    ask(1, "Begin"),
                    say(2, "Shall I?"),
                    line(3, SUGGESTED_ACT, cart, session = null),
                ),
                threads = listOf(thread("cart", cart.second, "suggested", null)),
            )
        openChat()
        assertEquals("Suggested the thread The cart, suggested", heard("cart"))
        threadLine("cart").assertHasNoClickAction()
        fake.change(thread("cart", cart.second, "working", "one"))
        settle()
        assertEquals("Suggested the thread The cart, working", heard("cart"))
        go("thread-line-${id("cart")}")
        compose.onNodeWithText("Session one").assertExists()
    }

    @Test
    fun aJumpToWhatTheCoordinatorSaidOpensIt() = runTest {
        openThread(
            task(1, "Build the cart"),
            say(2, "On it."),
            ask(3, "Use this picture", from = "chat") {
                putJsonArray("attachments") {
                    addJsonObject {
                        put("id", "f")
                        put("name", "colours.txt")
                        put("size", 12)
                        put("mediaType", JsonNull)
                        put("kind", "file")
                    }
                }
            },
        )
        compose.onNodeWithText("Use this picture").assertDoesNotExist()
        compose.runOnIdle {
            shell.machines.value!!.single().sessions!!.place = SessionPlace("one", "u3", 3)
        }
        settle()
        compose.onNodeWithText("Use this picture").assertExists()
        compose
            .onNodeWithText("colours.txt", substring = true, useUnmergedTree = true)
            .assertExists()
        compose.onNodeWithText("Build the cart").assertDoesNotExist()
    }

    @Test
    fun showTheChatLeadsToWhereItWasRead() = runTest {
        val long = (11..40).map { say(it, "Message $it\n\nwith more\n\nto read") }
        open(begun + long, others = mapOf("one" to listOf(task(1, "Build the cart"))))
        openChat()
        tag("timeline").performScrollToNode(hasTestTag("item-a2"))
        settle()
        val place = top("thread-line-${id("cart")}")
        go("thread-line-${id("cart")}", "told", "show-chat")
        assertEquals(place, top("thread-line-${id("cart")}"), 1f)
        systemBack()
        settle()
        tag("projects").assertExists()
    }
}
