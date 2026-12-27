package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.ask
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.decision
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedTerminals
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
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

    private fun FakeMachine.shop(archivedAt: Long? = null, blocks: Boolean = false) =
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
    fun theListLeadsToTheChatAndItsOverview() = runTest {
        open()
        tag("session-mine").assertExists()
        tag("session-chat").assertDoesNotExist()
        tag("session-worker").assertDoesNotExist()
        tag("place-MISSIONS").assertContentDescriptionEquals("Projects, 2 for you")
        go("place-MISSIONS")
        tag("project-${id("shop")}")
            .assert(hasText("New shop"))
            .assert(hasText("1 of 3 parts done"))
            .assert(hasText("2 for you"))
        go("project-${id("shop")}")
        compose.onNodeWithText("Message the coordinator").assertExists()
        tag("project-overview").assertContentDescriptionEquals("Overview, 2 for you")
        go("project-overview")
        tag("project-progress").assertTextEquals("1 of 3 parts done")
        compose.onNodeWithText("People can order in the new shop.").assertExists()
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
        scrollTo("part-${id("pay")}").performClick()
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
        overview()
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

    @Test
    fun aRequestOfASessionIsAnsweredOnTheOverview() = runTest {
        val fake = open()
        overview()
        fake.play("worker", Turn.APPROVAL)
        settle()
        scrollTo("request").assertExists()
        tag("asking-worker").assert(hasText("The payment page"))
        tag("part-${id("pay")}").assertDoesNotExist()
        scrollTo("choice-0")
        compose.mainClock.advanceTimeBy(ANSWER_DELAY)
        tag("choice-0").performClick()
        settle()
        assertEquals(
            JsonPrimitive("worker"),
            fake.params("sessions.answer").single()["session"],
        )
        tag("asking-worker").assertDoesNotExist()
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
        go("overview-RULES")
        scrollTo("change-index.md").performClick()
        settle()
        scrollTo("edit-index.md").performTextReplacement("My draft")
        val original =
            fake.missions.detail("shop")!!["files"]!!.jsonArray.single().jsonObject["updatedAt"]
        fake.change(
            fake.missions.add(
                "shop",
                "New shop",
                "🌱",
                session = "chat",
                files = mapOf("index.md" to "New memory"),
            )
        )
        settle()
        assertEquals(2, fake.params("missions.readFile").size)
        tag("edit-index.md").assertTextContains("My draft")
        scrollTo("save-index.md").performClick()
        settle()
        assertEquals(original, fake.params("missions.writeFile").single()["ifUpdatedAt"])
    }

    @Test
    fun savingMemoryKeepsLaterWordsAndUsesTheSavedTime() = runTest {
        val fake = open()
        overview()
        go("overview-RULES")
        scrollTo("change-index.md").performClick()
        settle()
        val refresh = fake.hold("missions.readFile")
        val gate = fake.hold("missions.writeFile")
        scrollTo("edit-index.md").performTextReplacement("One")
        scrollTo("save-index.md").performClick()
        settle()
        scrollTo("edit-index.md").performTextReplacement("One more")
        gate.complete(Unit)
        settle()
        val saved =
            fake.missions.detail("shop")!!["files"]!!.jsonArray.single().jsonObject["updatedAt"]
        scrollTo("edit-index.md").assertTextContains("One more")
        scrollTo("save-index.md").assertIsNotEnabled()
        refresh.complete(Unit)
        settle()
        scrollTo("save-index.md").performClick()
        settle()
        assertEquals(saved, fake.params("missions.writeFile").last()["ifUpdatedAt"])
    }

    @Test
    fun savingRulesKeepsLaterWords() = runTest {
        val fake = open()
        overview()
        go("overview-RULES")
        scrollTo("change-rules").performClick()
        settle()
        val gate = fake.hold("missions.update")
        tag("edit-rules").performTextReplacement("One")
        go("save-rules")
        tag("edit-rules").performTextReplacement("One more")
        gate.complete(Unit)
        settle()
        tag("edit-rules").assertTextContains("One more")
        go("save-rules")
        assertEquals(2, fake.params("missions.update").size)
    }

    @Test
    fun editingRulesKeepsTheDraftWhenAnotherDeviceChangesThem() = runTest {
        val fake = open()
        overview()
        go("overview-RULES")
        scrollTo("change-rules").performClick()
        settle()
        tag("edit-rules").performTextReplacement("My draft")
        fake.change(fake.missions.add("shop", session = "chat", rules = "New rules"))
        settle()
        go("save-rules")
        assertTrue(fake.params("missions.update").isEmpty())
        tag("edit-rules").assertTextContains("My draft")
        scrollTo("project-problem").assertExists()
    }

    @Test
    fun rulesAndMemoryAreReadAndChanged() = runTest {
        val fake = open()
        overview()
        go("overview-RULES")
        compose.onNodeWithText("- Ask before a release.").assertExists()
        scrollTo("text-index.md")
        compose.onNodeWithText("The shop sells kites.").assertExists()
        scrollTo("change-rules").performClick()
        settle()
        tag("edit-rules").performTextReplacement("- Never on a Friday.")
        go("save-rules")
        val change = fake.params("missions.update").single()
        assertEquals(setOf("id", "rules"), change.keys)
        tag("edit-rules").assertDoesNotExist()
        compose.onNodeWithText("- Never on a Friday.").assertExists()
        scrollTo("change-index.md").performClick()
        settle()
        scrollTo("edit-index.md").performTextReplacement("The shop sells reefs.")
        scrollTo("save-index.md").performClick()
        settle()
        assertEquals(
            JsonPrimitive("The shop sells reefs."),
            fake.params("missions.writeFile").single()["text"],
        )
        compose.onNodeWithText("The shop sells reefs.").assertExists()
    }

    @Test
    fun aProjectIsArchivedAndComesBack() = runTest {
        val fake = open()
        overview()
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("overview")))
            .performClick()
        go("project-archive")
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
        tag("project-${id("shop")}").assert(hasText("Archived"))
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
        go("place-MISSIONS", "project-new", "project-send")
        tag("project-form-problem").assert(hasAnyDescendant(hasText("Give it a title.")))
        tag("project-title").performTextInput("Kite school")
        tag("project-goal").performTextInput("People can book a lesson.")
        go("project-send")
        val plan = fake.params("missions.create").single()
        assertEquals(JsonPrimitive("Kite school"), plan["title"])
        assertEquals(JsonPrimitive("People can book a lesson."), plan["goal"])
        assertEquals(JsonArray(listOf(JsonPrimitive("p"))), plan["folders"])
        assertEquals(JsonPrimitive(4), plan["maxSessions"])
        assertEquals(JsonPrimitive(false), plan["endless"])
        tag("overview").assertExists()
        compose.onNodeWithText("The coordinator has not started yet.").assertExists()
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
        tag("timeline").performScrollToNode(hasTestTag("news"))
        compose.onNodeWithText("The cart is done.").assertDoesNotExist()
        tag("news").assertTextContains("3 sessions reported · 2 parts merged", substring = true)
        go("news")
        compose.onNodeWithText("The cart is done.").assertExists()
        compose.onNodeWithText("Start with the cart").assertDoesNotExist()
        go("earlier")
        tag("timeline").performScrollToNode(hasText("Start with the cart"))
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
}
