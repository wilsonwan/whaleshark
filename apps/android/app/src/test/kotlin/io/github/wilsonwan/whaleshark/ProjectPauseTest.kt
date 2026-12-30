package io.github.wilsonwan.whaleshark

import android.Manifest
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.QUEUE_ACTIONS
import io.github.wilsonwan.whaleshark.protocol.QUEUE_EDITS
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.protocol.SAY_INSTEAD
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.ask as wish
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.folder
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val REFUSED = "This project is paused. Resume it to go on."

@Config(qualifiers = "w400dp-h900dp")
class ProjectPauseTest : MissionCardFixture() {
    private val chat = listOf(ask(1, "Build the shop"), say(2, "I begin."))

    private fun FakeMachine.pausable(
        cutOff: List<String> = emptyList(),
        news: Int = 0,
        missing: Map<String, String> = emptyMap(),
        asks: List<JsonObject> = emptyList(),
        pausedAt: Long? = null,
        archivedAt: Long? = null,
        pauses: Boolean = true,
    ): JsonObject {
        val entity =
            missions.add(
                "shop",
                "New shop",
                session = "chat",
                parts =
                    listOf(
                        part("cart", cart.second, "working", session = "one"),
                        part("pay", pay.second, "working", session = "two"),
                    ),
                asks = asks,
                cutOff = cutOff,
                newsWaiting = news,
                missing = missing,
                pausedAt = pausedAt,
                archivedAt = archivedAt,
            )
        missions(entity)
        if (pauses) features = features + MISSION_PAUSE
        return entity
    }

    private suspend fun TestScope.shop(prepare: suspend FakeMachine.() -> Unit = { pausable() }) =
        open(chat, prepare = prepare).also { openChat() }

    private fun TestScope.menu(page: String = "conversation") {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag(page)))
            .performClick()
        settle()
    }

    private fun TestScope.choose(entry: String) {
        menu()
        go(entry)
    }

    private fun FakeMachine.pauses() =
        params("missions.pause").map { it.getValue("paused").jsonPrimitive.boolean }

    private suspend fun TestScope.told(fake: FakeMachine, entity: JsonObject) {
        fake.change(entity)
        settle()
    }

    private suspend fun TestScope.visit(fake: FakeMachine, session: String) {
        fake.change(member(session, if (session == "one") "cart" else null))
        notice(session)
    }

    private fun TestScope.notice(session: String) {
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", session))) }
        settle()
    }

    private fun mark() =
        compose
            .onAllNodesWithTag("title-mark", useUnmergedTree = true)
            .fetchSemanticsNodes()
            .mapNotNull {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.single()
            }

    @Test
    fun theMenuPausesWithoutAQuestionAndTheBarResumes() = runTest {
        val fake = shop()
        tag("message").performTextInput("And the logo")
        settle()
        choose("project-pause")
        assertEquals(listOf(true), fake.pauses())
        gone("message")
        compose.onNodeWithText(PROJECT_PAUSED_LINE).assertExists()
        assertEquals(listOf("paused"), mark())
        go("bar-resume")
        assertEquals(listOf(true, false), fake.pauses())
        gone("pause-bar")
        tag("message").assertTextContains("And the logo").assertIsNotFocused()
        assertEquals(emptyList<String>(), mark())
        choose("project-pause")
        choose("project-resume")
        assertEquals(listOf(true, false, true, false), fake.pauses())
    }

    @Test
    fun theEntityCountsBeforeTheAnswer() = runTest {
        val fake = shop()
        val gate = fake.hold("missions.pause")
        choose("project-pause")
        tag("pause-bar").assertExists()
        tag("bar-resume").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        tag("bar-resume").assertIsEnabled()
    }

    @Test
    fun aPauseThatCouldNotStopEverythingSaysSoInTheBar() = runTest {
        val fake = shop()
        fake.sends("missions.pause") {
            fake.change(fake.pausable(pausedAt = 9))
            ReplyError("internal", "The agent did not end.")
        }
        choose("project-pause")
        inBar("The agent did not end.").assertExists()
        fake.sends("missions.pause") { null }
        val asked = fake.pauses().size
        go("bar-again")
        assertEquals(listOf(true), fake.pauses().drop(asked))
    }

    private fun inBar(text: String) =
        compose.onNode(hasText(text, substring = true) and hasAnyAncestor(hasTestTag("pause-bar")))

    @Test
    fun retryingARefusedResumeAsksToResumeAgain() = runTest {
        val fake = shop { pausable(pausedAt = 5) }
        fake.failNext("missions.pause", "internal", "The disk is full.")
        go("bar-resume")
        inBar("The disk is full.").assertExists()
        go("bar-again")
        assertEquals(listOf(false, false), fake.pauses())
        gone("pause-bar")
    }

    @Test
    fun theBarStandsInEveryConversationOfTheProject() = runTest {
        val fake = shop { pausable(pausedAt = 5) }
        tag("pause-bar").assertExists()
        for (session in listOf("one", "other")) {
            visit(fake, session)
            tag("pause-bar").assertExists()
            gone("message")
            assertEquals("only the project has the mark", emptyList<String>(), mark())
        }
        fake.change(
            FakeMachine.session("helper").sessionData {
                put("title", "Helper")
                put("parent", "one")
            }
        )
        notice("helper")
        tag("pause-bar").assertExists()
        notice("mine")
        gone("pause-bar")
        tag("message").assertExists()
    }

    @Test
    fun aPauseFromAnotherDeviceWhileThePersonTypesKeepsTheWords() = runTest {
        val fake = shop()
        tag("message").performClick().performTextInput("Half a sen")
        settle()
        told(fake, fake.pausable(pausedAt = 5))
        gone("message")
        told(fake, fake.pausable())
        tag("message").assertTextContains("Half a sen").assertIsNotFocused()
    }

    @Test
    fun aQueuedMessageAndTheEditWithItsFilesStayWhilePaused() = runTest {
        val fake = shop {
            features += listOf(QUEUE_EDITS, QUEUE_ACTIONS)
            capabilities("files", "images")
            pausable()
        }
        fake.setQueue(
            "chat",
            listOf(queued("a", "Draw a kite", files = true), queued("b", "And a tail")),
        )
        settle()
        go("edit-a")
        tag("message").performTextReplacement("Draw two kites")
        settle()
        val controls = checkNotNull(sessions.composer)
        val before = controls.draft
        assertEquals(2, before.chips.size)
        told(fake, fake.pausable(pausedAt = 5))
        tag("waiting").assertExists()
        compose.onNodeWithText("And a tail").assertExists()
        gone("now-b")
        gone("message")
        go("bar-resume")
        tag("message").assertTextContains("Draw two kites")
        tag("edit-b").assertExists()
        assertEquals(before, controls.draft)
        assertEquals("a", controls.editing)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun theLastWordsOfDictationStayInTheBoxWithoutSending() = runTest {
        val fake = shop {
            features += "dictation"
            pausable()
        }
        val controls = checkNotNull(sessions.composer)
        val mic = TestMicrophone()
        val dictation = sessions.dictation
        compose.runOnIdle {
            dictation.toggle(controls, checkNotNull(sessions.connection), mic) { true }
        }
        settle()
        assertEquals(1, mic.starts)
        fake.piece("The first words")
        settle()
        told(fake, fake.pausable(pausedAt = 5))
        assertEquals(1, mic.releases)
        fake.piece("and the last", number = 1)
        fake.ended()
        settle()
        go("bar-resume")
        tag("message").assertTextContains("The first words and the last").assertIsNotFocused()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun pausingStopsDictationOnAThreadCardAndKeepsItsWordsThere() = runTest {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val fake = shop {
            features = features + SAY_INSTEAD + "dictation"
            pausable()
        }
        val mic = TestMicrophone()
        sessions.microphone = mic
        fake.asks("one", "cart", command)
        val key = card("one")
        rest()
        press(key, "dictate")
        assertEquals(1, mic.starts)
        fake.piece("Run the tests")
        settle()
        told(fake, fake.pausable(pausedAt = 5))
        assertEquals(1, mic.releases)
        inCard(key, "cancel-dictation").assertDoesNotExist()
        fake.piece("first", number = 1)
        fake.ended()
        rest()
        inCard(key, "instead").assertIsNotEnabled().assertTextContains("Run the tests first")
        inCard(key, "dictate").assertIsNotEnabled()
        inCard(key, "send-instead").assertIsNotEnabled()
        assertTrue(fake.answers("one").isEmpty())
        press(key, "note-resume")
        rest()
        inCard(key, "dictate").assertIsEnabled()
        press(key, "send-instead")
        assertEquals(JsonPrimitive("Run the tests first"), fake.answers("one").single()["instead"])
    }

    @Test
    fun pausingStopsASpokenAnswerAndKeepsItsWordsUnsent() = runTest {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val fake = shop {
            features += "dictation"
            pausable()
        }
        val mic = TestMicrophone()
        sessions.microphone = mic
        fake.asks("one", "cart", tea)
        val key = card("one")
        rest()
        press(key, "write-answer")
        press(key, "dictate")
        assertEquals(1, mic.starts)
        fake.piece("Water")
        settle()
        inCard(key, "send-answer").performScrollTo()
        rest()
        press(key, "send-answer")
        told(fake, fake.pausable(pausedAt = 5))
        assertEquals(1, mic.releases)
        fake.piece("please", number = 1)
        fake.ended()
        rest()
        inCard(key, "written-0").assertTextContains("Water please")
        assertTrue(fake.answers("one").isEmpty())
        press(key, "note-resume")
        rest()
        inCard(key, "dictate").assertIsEnabled()
        assertTrue(fake.answers("one").isEmpty())
    }

    @Test
    fun pausingEndsTheVoiceConversationAndKeepsWhatItHeard() = runTest {
        val fake = shop {
            features += "dictation"
            pausable()
        }
        val controls = checkNotNull(sessions.composer)
        val speaker = SilentSpeaker()
        val mic = TestMicrophone()
        compose.runOnIdle {
            val talk =
                VoiceConversation(
                    controls,
                    checkNotNull(sessions.connection),
                    mic,
                    speaker,
                    { 600 },
                    { false },
                )
            controls.conversation = talk
            talk.start()
        }
        settle()
        assertEquals(1, mic.starts)
        fake.piece("Keep the receipt")
        settle()
        told(fake, fake.pausable(pausedAt = 5))
        fake.ended()
        settle()
        assertTrue(speaker.closed)
        assertNull(controls.conversation)
        go("bar-resume")
        tag("message").assertTextContains("Keep the receipt")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun anArchivedProjectComesBackFromAThread() = runTest {
        val fake = open(chat) { pausable(archivedAt = 5) }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}")
        compose.onNodeWithText(PROJECT_ARCHIVED_LINE).assertExists()
        assertEquals(listOf("archived"), mark())
        visit(fake, "one")
        tag("archived-bar").assertExists()
        go("bar-bring-back")
        assertEquals(
            JsonPrimitive(false),
            fake.params("missions.archive").single()["archived"],
        )
        tag("message").assertExists()
    }

    @Test
    fun anOldServerHasNoPause() = runTest {
        shop { pausable(pauses = false) }
        menu()
        tag("project-settings").assertExists()
        gone("project-pause")
        gone("project-resume")
    }

    @Test
    fun aPauseWithoutResumeSupportReplacesAnEmptyBoxUntilTheProjectGoesOn() = runTest {
        val fake = shop { pausable(pausedAt = 5, pauses = false) }
        tag("paused-bar").assertExists()
        compose.onNodeWithText(PROJECT_PAUSED_LINE).assertExists()
        gone("bar-resume")
        gone("message")
        told(fake, fake.pausable(pauses = false))
        gone("paused-bar")
        tag("message").assertExists()
        assertTrue(fake.pauses().isEmpty())
    }

    @Test
    fun aPauseWithoutResumeSupportKeepsTheDraftAndAllowsNoSend() = runTest {
        val fake = shop { pausable(pauses = false) }
        tag("message").performTextInput("The next step")
        told(fake, fake.pausable(pausedAt = 5, pauses = false))
        compose.onNodeWithText(PROJECT_PAUSED_LINE).assertExists()
        tag("message").assertTextContains("The next step")
        tag("attach").assertExists()
        gone("send")
        gone("bar-resume")
        told(fake, fake.pausable(pauses = false))
        tag("message").assertTextContains("The next step")
        tag("send").assertExists()
    }

    @Test
    fun aQuestionInTheChatIsLockedUntilTheProjectGoesOn() = runTest {
        val fake = shop()
        fake.asks("one", "cart", tea)
        told(fake, fake.pausable(pausedAt = 5))
        val one = card("one")
        rest()
        inCard(one, "pick-0").assertIsNotEnabled()
        inCard(one, "card-thread").assertExists()
        assertTrue(inCardText(one, "The project is paused."))
        press(one, "note-resume")
        rest()
        assertEquals(listOf(false), fake.pauses())
        inCard(one, "pick-0").assertIsEnabled()
        press(one, "pick-0")
        rest()
        assertEquals(1, fake.answers("one").size)
    }

    @Test
    fun aPausedChatReadsCoordinatorCardsButCannotSendTheirAnswers() = runTest {
        val asks =
            listOf(wish("name", "Which name?", choices = listOf("Kite", "Reef"), at = now + 2100))
        val fake = shop { pausable(asks = asks, pausedAt = 5) }
        pass(300)
        rest()
        val choice = "ask-choice-${id("name")}-0"
        val key = askCard("name")
        inCard(key, choice).assertIsNotEnabled()
        assertTrue(inCardText(key, "The project is paused."))
        val cards = checkNotNull(sessions.cards.chat)
        assertNotNull(cards.reading)
        assertNull(cards.connection)
        var refused: String? = null
        compose.runOnIdle {
            cards.desk.act(Missions.answer(cards.mission, id("name"), "Kite"), { refused = it })
        }
        assertEquals(REFUSED, refused)
        assertTrue(fake.said().isEmpty())
        go("bar-resume")
        rest()
        assertNotNull(cards.connection)
        inCard(key, choice).assertIsEnabled()
        press(key, choice)
        assertEquals(JsonPrimitive("Kite"), fake.said().single()["text"])
    }

    @Test
    fun aFolderRequestCanResumeTheProjectWithoutLosingTheChoice() = runTest {
        val asks =
            listOf(
                wish(
                    "site",
                    "May the thread work here?",
                    choices = listOf("Allow once", "No"),
                    at = now + 2100,
                    folder = folder("Build the site", "/site" to true, "/old" to false),
                )
            )
        val fake = shop { pausable(asks = asks) }
        val key = askCard("site")
        rest()
        press(key, "folder-place-0")
        press(key, "folder-worktree")
        told(fake, fake.pausable(asks = asks, pausedAt = 5))
        rest()
        inCard(key, "folder-place-0").assertIsSelected().assertIsNotEnabled()
        inCard(key, "folder-worktree").assertIsOff().assertIsNotEnabled()
        inCard(key, "folder-allow").assertIsNotEnabled()
        assertTrue(inCardText(key, "The project is paused."))
        press(key, "note-resume")
        rest()
        inCard(key, "paused-note").assertDoesNotExist()
        inCard(key, "folder-worktree").assertIsOff().assertIsEnabled()
        press(key, "folder-allow")
        val given = fake.said().single().getValue("folder").jsonObject
        assertEquals(JsonPrimitive("/site"), given["path"])
        assertEquals(JsonPrimitive(false), given["worktree"])
    }

    @Test
    fun anAnswerThatThePauseRefusedStaysChosen() = runTest {
        val fake = shop()
        fake.asks("one", "cart", tea)
        rest()
        fake.sends("sessions.answer") {
            fake.change(fake.pausable(pausedAt = 5))
            ReplyError(
                ErrorCodes.PROJECT_PAUSED,
                REFUSED,
            )
        }
        val one = card("one")
        press(one, "pick-0")
        rest()
        inCard(one, "pick-0").assertIsNotEnabled()
        assertEquals(
            "Not sent",
            inCard(one, "pick-0").fetchSemanticsNode().config[SemanticsProperties.StateDescription],
        )
        told(fake, fake.pausable())
        rest()
        inCard(one, "pick-0").assertIsEnabled()
    }

    @Test
    fun pausingLocksEachFileInAGroupAndKeepsTheTicks() = runTest {
        val fake = shop()
        visit(fake, "one")
        val read = example(374)
        val details = read.getValue("details").jsonObject
        fake.asks("one", "cart", details.changed { put("reads", "/a") })
        fake.publish("one", read.changed { put("details", details.changed { put("reads", "/b") }) })
        rest()
        go("file-1")
        told(fake, fake.pausable(pausedAt = 5))
        tag("file-0").assertIsOn().assertIsNotEnabled()
        tag("file-1").assertIsOff().assertIsNotEnabled()
        tag("allow-files").assertIsNotEnabled()
        go("note-resume")
        tag("file-0").assertIsOn().assertIsEnabled()
        tag("file-1").assertIsOff().assertIsEnabled()
        tag("allow-files").assertTextContains("Allow 1")
    }

    @Test
    fun everyKindOfRequestIsLockedInItsThread() = runTest {
        val fake = shop()
        visit(fake, "one")
        val kinds =
            listOf(
                tea to "pick-0",
                questions(
                    question("Which sizes?", choice("Small"), choice("Large")),
                    question("Which colours?", choice("Red"), choice("Blue")),
                ) to "option-0-0",
                command to "choice-0",
                trust to "trust-folder",
                secret to "give-secret",
            )
        for ((index, kind) in kinds.withIndex()) {
            val (details, button) = kind
            fake.asks("one", "cart", details, seq = 100 + 10 * index)
            rest()
            tag(button).assertIsEnabled()
            told(fake, fake.pausable(pausedAt = 5))
            tag(button).assertIsNotEnabled()
            tag("paused-note").assertExists()
            gone("pause-bar")
            go("note-resume")
            tag(button).assertIsEnabled()
            gone("paused-note")
            fake.withdraws("one", details, seq = 100 + 10 * index)
            settle()
        }
    }

    @Test
    fun aQuestionOfTheCoordinatorIsLockedInTheOverview() = runTest {
        val asks = listOf(wish("name", "What is it called?", choices = listOf("Kite", "Reef")))
        val fake = shop { pausable(asks = asks, pausedAt = 5) }
        go("project-overview")
        assertEquals(listOf("paused"), mark().distinct())
        val choice = "ask-choice-${id("name")}-0"
        tag("overview-list").performScrollToNode(hasTestTag(choice))
        tag(choice).assertIsNotEnabled()
        go("note-resume")
        assertEquals(listOf(false), fake.pauses())
        go(choice)
        assertEquals(JsonPrimitive("Kite"), fake.said().single()["text"])
    }

    @Test
    fun theOverviewKeepsTheChoiceAndTheWordsWhenAPauseRefusesAnAnswer() = runTest {
        val asks = listOf(wish("name", "What is it called?", choices = listOf("Kite", "Reef")))
        val fake = shop { pausable(asks = asks) }
        go("project-overview")
        val words = "ask-words-${id("name")}"
        val choice = "ask-choice-${id("name")}-1"
        tag("overview-list").performScrollToNode(hasTestTag(words))
        tag(words).performTextReplacement("Winds")
        fake.sends("missions.answer") {
            fake.change(fake.pausable(asks = asks, pausedAt = 5))
            ReplyError(ErrorCodes.PROJECT_PAUSED, REFUSED)
        }
        go(choice)
        tag(words).assertIsNotEnabled()
        tag(choice).assertIsNotEnabled()
        assertEquals(
            "Not sent",
            tag(choice).fetchSemanticsNode().config[SemanticsProperties.StateDescription],
        )
        fake.sends("missions.answer") { null }
        go("note-resume")
        tag(words).assertIsEnabled().assertTextContains("Winds")
        go(choice)
        assertEquals(JsonPrimitive("Reef"), fake.said().last()["text"])
    }

    @Test
    fun whatWasCutOffGoesOnTogetherOrOneByOne() = runTest {
        val fake = shop {
            pausable(cutOff = listOf("chat", "one", "two"))
        }
        val line = "The pause stopped 3: the coordinator, The cart, The payment page"
        compose.onNodeWithText(line).assertExists()
        go("project-line")
        go("go-on-one")
        assertEquals(
            buildJsonArray { add("one") },
            fake.params("missions.goOn").single()["sessions"],
        )
        gone("stopped-one")
        tag("stopped-two").assertExists()
        dismissSheet("Stopped by the pause")
        settle()
        compose
            .onNodeWithText("The pause stopped 2: the coordinator, The payment page")
            .assertExists()
        go("go-on")
        assertFalse("sessions" in fake.params("missions.goOn").last())
        gone("project-line")
    }

    @Test
    fun aThreadThatWasCutOffGoesOnFromItsPage() = runTest {
        val fake = shop { pausable(cutOff = listOf("one", "two")) }
        visit(fake, "one")
        compose.onNodeWithText("The pause stopped this thread.").assertExists()
        gone("project-line-away")
        go("go-on")
        assertEquals(
            buildJsonArray { add("one") },
            fake.params("missions.goOn").single()["sessions"],
        )
        gone("project-line")
    }

    @Test
    fun theCrossPutsTheLineAwayUntilTheNextPause() = runTest {
        val fake = shop { pausable(cutOff = listOf("one")) }
        fun stopped(at: Long) = member("one", "cart").sessionData { put("lastActivity", at) }
        told(fake, stopped(1))
        compose.onNodeWithText("The pause stopped The cart").assertExists()
        go("project-line-away")
        gone("project-line")
        notice("one")
        tag("go-on").assertExists()
        assertTrue(fake.params("missions.goOn").isEmpty())
        notice("chat")
        gone("project-line")
        told(fake, stopped(System.currentTimeMillis() + 60_000))
        gone("project-line")
        told(fake, fake.pausable(pausedAt = 5, cutOff = listOf("one")))
        told(fake, fake.pausable(cutOff = listOf("one")))
        tag("project-line-stopped").assertExists()
    }

    @Test
    fun theLinesStandOneAtATimeInTheirOrder() = runTest {
        val gone = mapOf("g" to "shop")
        val fake = shop { pausable(cutOff = listOf("one"), news = 2, missing = gone) }
        tag("project-line-stopped").assertExists()
        told(fake, fake.pausable(news = 2, missing = gone))
        gone("project-line-stopped")
        compose.onNodeWithText("2 reports wait for the coordinator.").assertExists()
        gone("project-line-folder")
        go("tell-news")
        assertEquals(1, fake.params("missions.tellNews").size)
        gone("project-line-news")
        compose.onNodeWithText("The folder shop is gone").assertExists()
        go("folder-gone-choose")
        tag("folder-gone-g").assertExists()
        go("settings-close")
        told(fake, fake.pausable(news = 1, pausedAt = 5))
        gone("project-line")
        tag("pause-bar").assertExists()
    }

    @Test
    fun aFolderThatAnotherDeviceReplacedDisappearsFromTheChat() = runTest {
        val fake = shop { pausable(missing = mapOf("g" to "shop")) }
        tag("project-line").assertTextContains("The folder shop is gone")
        told(fake, fake.pausable())
        gone("project-line")
        told(fake, fake.pausable(missing = mapOf("h" to "colours")))
        tag("project-line").assertTextContains("The folder colours is gone")
    }

    @Test
    fun theOverviewAndTheSettingsPauseToo() = runTest {
        val fake = shop()
        go("project-overview")
        menu("overview")
        go("project-pause")
        assertEquals(listOf(true), fake.pauses())
        go("title-press")
        tag("settings-list").performScrollToNode(hasTestTag("settings-pause"))
        tag("settings-pause").assert(hasText("Resume"))
        go("settings-pause")
        assertEquals(listOf(true, false), fake.pauses())
        tag("settings-pause").assert(hasText("Pause this project"))
    }

    @Test
    fun theListPausesSeveral() = runTest {
        val fake =
            open(chat) {
                pausable()
                missions(missions.add("garden", "Garden", session = null))
            }
        go("place-MISSIONS")
        tag("project-${id("shop")}").performTouchInput { longClick() }
        settle()
        go("project-${id("garden")}", "menu-2 selected", "selected-PAUSE")
        assertEquals(listOf(true, true), fake.pauses())
        for (name in listOf("shop", "garden")) assertTrue(
            tag("project-${id(name)}")
                .fetchSemanticsNode()
                .config[SemanticsProperties.ContentDescription]
                .single()
                .contains("paused")
        )
    }
}
