package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.SKILLS
import io.github.wilsonwan.whaleshark.protocol.SKILL_TEXT
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SuggestionListTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private val message
        get() = tag("message")

    private val first
        get() = tag("suggestion-0")

    private fun insertNewLineOnReturn() {
        val phone = PhoneSettings().apply { returnKey("newline") }
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) { content() }
        }
    }

    private fun checkList(label: String) {
        await(hasTestTag("suggestion-0"))
        tag("suggestions")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, label))
        first
            .assertHasClickAction()
            .assertIsSelected()
            .assertHeightIsAtLeast(48.dp)
            .assertWidthIsAtLeast(48.dp)
    }

    private suspend fun FakeMachine.withSkills(vararg names: String) {
        skills = skillReply(*names, readable = names.toSet())
        drop()
        features = listOf(SKILLS, SKILL_TEXT)
        connect()
    }

    @Test
    fun tappingInsertAsTextLetsMeEditOneLineAndSendOnlyTheCopy() = runTest {
        val body = "Read the change\nList the risks\nGive a verdict"
        val fake =
            open(0) {
                withSkills("brief")
                skillTexts = mapOf("brief" to body)
            }
        message.performClick().performTextInput("Please /brief today.")
        message.performTextInputSelection(TextRange(9))
        settle()
        checkList("Skills")
        first.assertTextContains("/brief").assertTextContains("About brief")
        assertTrue(fake.params("skills.read").isEmpty())
        tag("insert-skill-0").assertTextContains("Insert as text").performClick()
        settle()
        message
            .assertIsFocused()
            .assertTextContains("Please $body today.")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.TextSelectionRange,
                    TextRange(7 + body.length),
                )
            )
        tag("suggestions").assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
        val second = 7 + body.indexOf("List")
        message.performTextInputSelection(TextRange(second, second + "List the risks".length))
        message.performTextInput("Check the tests")
        tag("send").performClick()
        settle()
        assertEquals(
            JsonPrimitive("Please Read the change\nCheck the tests\nGive a verdict today."),
            fake.params("sessions.send").single()["text"],
        )
        message.performClick().performTextReplacement(":br")
        settle()
        first.assertTextContains("brief").performClick()
        settle()
        message.assertIsFocused().assertTextContains(body)
        assertEquals(2, fake.params("skills.read").size)
        assertEquals(1, fake.params("sessions.send").size)
    }

    @Test
    fun enterChoosesASkillAndCannotSendDuringEitherRead() = runTest {
        val fake =
            open(0) {
                withSkills("map", "make", "match")
                skillTexts = mapOf("make" to "Use 🚢\n  - Deliver")
            }
        val listing = fake.hold("skills.list")
        message.performClick().performTextInput(":ma")
        settle()
        tag("suggestions-loading").assertExists()
        message.performKeyInput { pressKey(Key.Enter) }
        message.assertTextContains(":ma")
        listing.complete(Unit)
        settle()
        checkList("Skills")
        tag("insert-skill-0").assertDoesNotExist()
        val reading = fake.hold("skills.read")
        message.performKeyInput {
            pressKey(Key.DirectionDown)
            pressKey(Key.DirectionDown)
            pressKey(Key.DirectionUp)
        }
        tag("suggestion-1").assertIsSelected()
        message.performKeyInput { pressKey(Key.Enter) }
        settle()
        tag("suggestions-loading").assertTextContains("Reading skill…")
        message.performKeyInput { pressKey(Key.Enter) }
        message.assertIsFocused().assertTextContains(":ma")
        assertTrue(fake.params("sessions.send").isEmpty())
        assertEquals(JsonPrimitive("make"), fake.params("skills.read").single()["name"])
        reading.complete(Unit)
        settle()
        message.assertIsFocused().assertTextContains("Use 🚢\n  - Deliver")
        message.performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.Z)
            keyUp(Key.CtrlLeft)
        }
        message.assertTextContains(":ma")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun aFailedLocalLookupKeepsInvocationAndOffersRetryForInsertion() = runTest {
        val problem = "Could not read the local skills. Try again."
        val fake =
            open(0) {
                withSkills("plan")
                skills = JsonObject(skillReply("plan") + ("localFailure" to JsonPrimitive(problem)))
            }
        message.performClick().performTextInput("/")
        settle()
        tag("insert-skill-0").assertDoesNotExist()
        first.assertTextContains("/plan").performClick()
        message.assertTextContains("/plan ").performTextReplacement("Use :pl")
        settle()
        text(problem).assertExists()
        text("No skills to insert.").assertDoesNotExist()
        fake.skills = skillReply("plan", readable = setOf("plan"))
        text("Retry").performClick()
        settle()
        first.assertTextContains("plan")
        message.assertIsFocused().assertTextContains("Use :pl")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun readingCanBeCancelledAndAFailureCanBeRetriedWithTheKeyboardStillUp() = runTest {
        val fake = open(0) { withSkills("plan") }
        val gate = fake.hold("skills.read")
        message.performClick().performTextInput(":")
        settle()
        first.performClick()
        settle()
        message.performKeyInput { pressKey(Key.Escape) }
        gate.complete(Unit)
        settle()
        tag("suggestions").assertDoesNotExist()
        message.assertIsFocused().assertTextContains(":").performTextInput("p")
        settle()
        fake.failNext("skills.read", "not_found", "The file is gone.")
        first.performClick()
        settle()
        text("The file is gone.").assertExists()
        message.assertIsFocused().assertTextContains(":p")
        fake.skillTexts = mapOf("plan" to "Write a plan.")
        text("Retry").performClick()
        settle()
        message.assertIsFocused().assertTextContains("Write a plan.")
        tag("suggestions").assertDoesNotExist()
        message.performTextReplacement(":p")
        settle()
        fake.failNext("skills.read", "not_found", "No such skill.")
        first.performClick()
        settle()
        text("Dismiss").performClick()
        message.assertIsFocused().assertTextContains(":p")
        tag("suggestions").assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun aHiddenSkillCanStillBeInvokedFromThePlusMenu() = runTest {
        val phone = PhoneSettings()
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) { content() }
        }
        val fake =
            open(0) {
                capabilities("commands")
                commands = commandReply("run")
                withSkills("plan")
            }
        message.performClick().performTextInput("/")
        settle()
        first.assertTextContains("/plan")
        compose.runOnUiThread { phone.showSkillsInSlash(false) }
        settle()
        first.assertTextContains("/run")
        tag("insert-skill-0").assertDoesNotExist()
        message.performTextReplacement("Use")
        tag("attach").performClick()
        tag("add-skill").performClick()
        settle()
        checkList("Skills")
        tag("insert-skill-0").assertExists()
        first.assertTextContains("/plan").performClick()
        message.assertIsFocused().assertTextContains("Use /plan ")
        assertTrue(fake.params("skills.read").isEmpty())
    }

    @Test
    fun tabPicksTheActiveCommandAndEnterStillInsertsANewline() = runTest {
        insertNewLineOnReturn()
        val fake =
            open(0) {
                capabilities("commands")
                commands = commandReply("one", "two")
            }
        message.performClick().performTextInput("/")
        settle()
        checkList("Skills")
        message.performKeyInput { pressKey(Key.Enter) }
        message.assertTextContains("/\n")
        tag("suggestions").assertDoesNotExist()
        message.performTextReplacement("/")
        settle()
        checkList("Skills")
        message.performKeyInput { pressKey(Key.DirectionDown) }
        tag("suggestion-1").assertIsSelected()
        message.performKeyInput { pressKey(Key.Tab) }
        message.assertIsFocused().assertTextContains("/two ")
        tag("suggestions").assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun enterSendsAfterAFinishedFileLookupFailsAndRetryRemainsAnExplicitChoice() = runTest {
        val fake = open(0) { failNext("files.find", "files_busy", "Folder busy") }
        message.performClick().performTextInput("Check @zebra")
        settle()
        text("Retry").assertExists()
        message.performKeyInput { pressKey(Key.Enter) }
        settle()
        assertEquals(JsonPrimitive("Check @zebra"), fake.params("sessions.send").single()["text"])
        assertEquals(1, fake.params("files.find").size)
    }

    @Test
    fun enterPicksAReferenceAndCannotSendWhileTheSearchIsPending() = runTest {
        val fake = open(0) { foundFiles = fileReply("notes") }
        val gate = fake.hold("files.find")
        message.performClick().performTextInput("Read @notes")
        settle()
        message.performKeyInput { pressKey(Key.Enter) }
        message.assertTextContains("Read @notes")
        gate.complete(Unit)
        settle()
        checkList("Files")
        first.assertTextContains("File")
        message.performKeyInput { pressKey(Key.Enter) }
        message.assertIsFocused().assertTextContains("Read @notes ")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun bothProjectPathsAreReadableAndTabInsertsTheChosenOne() = runTest {
        val fake =
            open(0) {
                change(FakeMachine.project("one", "shop", "/north/shop"))
                change(FakeMachine.project("two", "shop", "/south/shop"))
            }
        message.performClick().performTextInput("@shop")
        settle()
        checkList("Files")
        first.assertTextContains("Project folder").assertTextContains("/north/shop")
        tag("suggestion-1").assertTextContains("/south/shop")
        message.performKeyInput {
            pressKey(Key.DirectionDown)
            pressKey(Key.Tab)
        }
        message.assertIsFocused().assertTextContains("@/south/shop ")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun sideActionOpensTheSameSheetAsTheMenu() = runTest {
        val fake =
            open(0) {
                drop()
                haveSideChats()
                connect()
            }
        message.performClick().performTextInput("Keep /side")
        settle()
        first.assertTextContains("/side").performClick()
        repeat(3) { settle() }
        tag("side-chat").assertIsDisplayed()
        assertEquals("Keep ", sessions.composer!!.draft.text)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun compactActionLeavesTheDecisionInDetails() = runTest {
        val fake =
            open(0) {
                capabilities("compact")
                change(conversation())
            }
        message.performClick().performTextInput("Keep /compact")
        settle()
        first.assertTextContains("/compact").performClick()
        repeat(3) { settle() }
        tag("compact").assertIsEnabled()
        assertEquals("Keep ", sessions.composer!!.draft.text)
        assertTrue(fake.params("sessions.compact").isEmpty())
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun modelActionOpensTheChooserAndKeepsTheDraft() = runTest {
        val fake =
            open(0) {
                capabilities("models")
                models["fake"] = fullList
            }
        message.performClick().performTextInput("Keep /model")
        settle()
        checkList("Skills")
        first.assertTextContains("/model").performClick()
        settle()
        assertTrue(sessions.composer!!.modelSheet.open)
        assertEquals("Keep ", sessions.composer!!.draft.text)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun tabPicksTheActiveFileAfterMovingDownAndUp() = runTest {
        val fake = open(0) { foundFiles = fileReply("first", "two words", "third") }
        message.performClick().performTextInput("@")
        settle()
        checkList("Files")
        message.performKeyInput {
            pressKey(Key.DirectionDown)
            pressKey(Key.DirectionDown)
        }
        tag("suggestion-2").assertIsSelected()
        message.performKeyInput { pressKey(Key.DirectionUp) }
        tag("suggestion-1").assertIsSelected()
        message.performKeyInput { pressKey(Key.Tab) }
        message.assertIsFocused().assertTextContains("@\"two words\" ")
        tag("suggestions").assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun tabNeedsAnActiveRowAndNoModifiers() = runTest {
        val fake = open(0) { foundFiles = fileReply("file") }
        val gate = fake.hold("files.find")
        message.performClick().performTextInput("@")
        settle()
        tag("suggestions-loading").assertExists()
        message.performKeyInput { pressKey(Key.Tab) }
        message.assertTextContains("@\t")
        gate.complete(Unit)
        message.performTextReplacement("@f")
        delay(150)
        settle()
        checkList("Files")
        message.performKeyInput {
            keyDown(Key.ShiftLeft)
            pressKey(Key.Tab)
            keyUp(Key.ShiftLeft)
        }
        message.assertTextContains("@f", substring = true)
        message.assert(hasText("@file ").not())
    }

    @Test
    fun theConversationHeaderDismissesFilesWithoutLeavingTheDraft() = runTest {
        open(0) { foundFiles = fileReply("file") }
        message.performClick().performTextInput("@f")
        settle()
        checkList("Files")
        first.assertTextEquals("File", "file")
        tag("back").performClick()
        tag("suggestions").assertDoesNotExist()
        message.assertTextContains("@f")
    }

    @Test
    fun aCaretBetweenTheWhaleSurrogatesDismissesFileSuggestions() = runTest {
        val fake = open(0) { foundFiles = fileReply("file") }
        message.performClick().performTextInput("@🐋")
        settle()
        checkList("Files")
        message.performTextInputSelection(TextRange(2))
        delay(150)
        settle()
        tag("suggestions").assertDoesNotExist()
        first.assertDoesNotExist()
        message.assertTextContains("@🐋")
        assertEquals(listOf(JsonPrimitive("🐋")), fake.params("files.find").map { it["query"] })
        message.performTextInputSelection(TextRange(1))
        settle()
        checkList("Files")
        first.performClick()
        message.assertTextContains("@file 🐋")
    }

    @Test
    fun commandProgressBackAndAccessiblePickKeepEditingUntilSend() = runTest {
        insertNewLineOnReturn()
        val fake =
            open(0) {
                capabilities("commands")
                commands = commandReply("re\u202eview", "replay")
            }
        val gate = fake.hold("sessions.commands")
        message.performClick().performTextInput("/")
        settle()
        tag("suggestions-loading").assertExists()
        message.performTextInput("re")
        tag("suggestions-loading").assertExists()
        gate.complete(Unit)
        settle()
        checkList("Skills")
        first
            .assertTextContains("/rehidden character U+202Eview")
            .assertTextContains("Run rehidden character U+202Eview")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        tag("suggestions").assertDoesNotExist()
        message.assertIsFocused().assertTextContains("/re")
        message.performTextInputSelection(TextRange(0))
        message.performTextInputSelection(TextRange(3))
        settle()
        checkList("Skills")
        message.performKeyInput { pressKey(Key.DirectionDown) }
        tag("suggestion-1").assertIsSelected()
        first.performSemanticsAction(SemanticsActions.OnClick)
        message.assertIsFocused().assertTextContains("/re\u202eview ")
        tag("suggestions").assertDoesNotExist()
        message.performKeyInput { pressKey(Key.Enter) }
        message.performTextInput("test")
        assertTrue(fake.params("sessions.send").isEmpty())
        tag("send").performClick()
        settle()
        assertEquals(
            JsonPrimitive("/re\u202eview \ntest"),
            fake.params("sessions.send").single()["text"],
        )
    }

    @Test
    fun incompleteMentionSearchCannotRuleOutMatches() = runTest {
        open(0) { foundFiles = fileReply(complete = false) }
        message.performClick().performTextInput("@settings")
        settle()
        text("Not every file was searched.").assertExists()
        text("No file matches.").assertDoesNotExist()
    }

    @Test
    fun fileProgressHiddenMarksAndIncompleteSearchLeadToAnOrdinaryMessage() = runTest {
        val fake =
            open(0) {
                foundFiles = fileReply("fo\u202elder/a\u202e b", complete = false)
            }
        val gate = fake.hold("files.find")
        message.performClick().performTextInput("ask @")
        settle()
        tag("suggestions-loading").assertExists()
        gate.complete(Unit)
        settle()
        checkList("Files")
        text("Not every file was searched.").assertExists()
        first
            .assertTextContains("fohidden character U+202Elder")
            .assertTextContains("ahidden character U+202E b")
            .performScrollTo()
            .performClick()
        tag("suggestions").assertDoesNotExist()
        val mention = "ask @\"fo\u202elder/a\u202e b\" "
        message.assertTextContains(mention)
        assertTrue(fake.params("sessions.send").isEmpty())
        message.performTextInput("now")
        tag("send").performClick()
        settle()
        assertEquals(JsonPrimitive(mention + "now"), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun rotationDuringEitherLookupKeepsTheDraftAndDropsTheOldList() = runTest {
        val app = compose.activity.application as ScriptedApp
        val fake = FakeMachine(backgroundScope)
        fake.capabilities("commands")
        fake.commands = commandReply("go")
        fake.foundFiles = fileReply("go")
        fake.connect()
        app.sessions = { _, project ->
            MachineSessions(
                fake,
                "desk",
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        }
        val entry = MachineEntry("m", "desk", "dev", listOf(Address("desk.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        await(hasTestTag("search"))
        await(hasTestTag("session-s"))
        tag("session-s").performClick()
        settle()
        await(hasTestTag("message"))
        for ((word, method) in listOf("/" to "sessions.commands", "@g" to "files.find")) {
            val gate = fake.hold(method)
            message.performClick().performTextReplacement(word)
            settle()
            await(hasTestTag("suggestions-loading"))
            compose.activityRule.scenario.recreate()
            await(hasTestTag("message"))
            gate.complete(Unit)
            settle()
            message.assertTextContains(word)
            tag("suggestions").assertDoesNotExist()
            assertEquals(1, fake.params(method).size)
        }
    }

    @Test
    fun lookupFailuresUseTheMachineMessageAndLeavingTheFieldClosesTheList() = runTest {
        val fake =
            open(0) {
                capabilities("commands")
                play("s", Turn.QUESTION)
            }
        await(hasTestTag("written-0"))
        compose.collapseRequest()
        fake.failNext("sessions.commands", "unsupported", "No commands yet")
        message.performClick().performTextInput("/")
        settle()
        text("No commands yet").assertExists()
        fake.failNext("files.find", "permission_denied", "Cannot list this folder")
        message.performTextReplacement("@f")
        settle()
        text("Cannot list this folder").assertExists()
        compose.showRequest()
        tag("written-0").performScrollTo().performClick().assertIsFocused().performTextInput("@a")
        tag("suggestions").assertDoesNotExist()
        compose.collapseRequest()
        message.assertTextContains("@f")
    }
}

class NewSessionSuggestionsTest : ShellFixture() {
    @Test
    fun addedAgentSuggestsBeforeSendingAndCanWithdrawItsCommands() = runTest {
        val fake = openList()
        fake.features += listOf("custom-acp", "acp-offers", "no-folder", SKILLS)
        fake.agents =
            catalogue(
                capable("acpink", "commands").changed {
                    put("name", "Ink")
                    putJsonObject("acp") { putJsonArray("auth") {} }
                }
            )
        var commands = """[{"name":"draw","description":null,"hint":"color"}]"""
        fake.answers("agents.acpOffers") {
            Json.parseToJsonElement(
                    """{"known":true,"commands":$commands,"options":[],"auth":[]}"""
                )
                .jsonObject
        }
        fake.drop()
        fake.connect()
        tap("new-session")
        testScheduler.runCurrent()
        val message = tag("message")
        message.performClick().performTextInput("/dr")
        testScheduler.runCurrent()
        awaitTag("suggestion-0")
        tag("suggestion-0").assertTextContains("Ink · color").performClick()
        message.assertTextContains("/draw ")
        commands = "[]"
        message.performTextReplacement("/dr")
        testScheduler.runCurrent()
        tag("suggestion-0").assertDoesNotExist()
        message.performTextClearance()
        tap("new-project")
        tap("new-project-none")
        commands = """[{"name":"mix","description":null,"hint":"colors"}]"""
        message.performClick().performTextInput("/mi")
        testScheduler.runCurrent()
        awaitTag("suggestion-0")
        tag("suggestion-0").assertTextContains("Ink · colors")
        assertNull(fake.params("agents.acpOffers").last()["target"])
        message.performTextReplacement("@")
        testScheduler.runCurrent()
        assertTrue(fake.params("files.find").isEmpty())
        tap("attach")
        tag("add-project-file").assertDoesNotExist()
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun noFolderHasNoProjectFilesOrLocalSkills() = runTest {
        val fake = openList()
        fake.features += listOf("no-folder", "acp-offers", SKILLS)
        fake.capabilities("commands")
        fake.drop()
        fake.connect()
        tap("new-session")
        testScheduler.runCurrent()
        tap("new-project")
        tap("new-project-none")
        val message = tag("message")
        message.performClick().performTextInput("/")
        testScheduler.runCurrent()
        assertTrue(fake.params("skills.list").isEmpty())
        message.performTextReplacement("@")
        testScheduler.runCurrent()
        assertTrue(fake.params("files.find").isEmpty())
        tap("attach")
        tag("add-project-file").assertDoesNotExist()
    }

    @Test
    fun projectMentionsSurviveRotationAndStartOnlyWhenAsked() = runTest {
        val fake = openList()
        fake.capabilities("commands")
        fake.foundFiles = fileReply("notes.txt")
        fake.skills = skillReply("review", "plan")
        fake.features = listOf(SKILLS)
        fake.drop()
        fake.connect()
        tap("new-session")
        testScheduler.runCurrent()
        val message = tag("message")
        message.performClick().performTextInput("First /")
        testScheduler.runCurrent()
        awaitTag("suggestion-2")
        tag("suggestion-0").assertTextContains("/model")
        assertEquals(
            buildJsonObject { put("project", "p") },
            fake.params("skills.list").single()["target"],
        )
        tag("suggestion-2").assertTextContains("About plan").performClick()
        message.assertTextContains("First /plan ")
        assertTrue(fake.params("sessions.commands").isEmpty())
        message.performTextReplacement("@n")
        testScheduler.runCurrent()
        awaitTag("suggestion-0")
        assertEquals(
            buildJsonObject { put("project", "p") },
            fake.params("files.find").single()["target"],
        )
        systemBack()
        tag("suggestions").assertDoesNotExist()
        message.assertTextContains("@n")
        message.performTextInput("o")
        delay(150)
        testScheduler.runCurrent()
        awaitTag("suggestion-0")
        tag("suggestion-0").performScrollTo().performClick()
        assertTrue(fake.params("sessions.start").isEmpty())
        compose.activityRule.scenario.recreate()
        awaitTag("start-composer")
        tag("message").assertTextContains("@notes.txt ")
        tag("suggestions").assertDoesNotExist()
        tap("start")
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("@notes.txt "), fake.params("sessions.send").single()["text"])
    }
}
