package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class StartComposerTest : ComputersFixture() {
    private suspend fun TestScope.sharedFolder(voice: Boolean = false): Map<String, FakeMachine> {
        val fakes =
            computers(
                "office" to (SharingExample.office + FakeMachine.session("s")),
                "studio" to SharingExample.studio,
            ) {
                features += ComputerLinks.FEATURE
                if (voice) features += "dictation"
                answers("computerLinks.subscribe") { SharingExample.links }
                answers(SharingExample.CHOOSE) { SharingExample.chosen }
            }
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            app.hub.linked.picture.value.states.size == 2
        }
        press("new-session")
        if (!voice) tag("message").performTextReplacement("On either copy")
        tag("choose-connection").assertContentDescriptionEquals("Connection: Automatic")
        return fakes
    }

    @Test
    fun choosingThisComputerExplicitlyBypassesAutomaticForThisDraft() = runTest {
        val fakes = sharedFolder()
        press("choose-connection")
        tag("connection-automatic").assertIsSelected()
        tag("connection-office").assertIsNotSelected()
        press("connection-office")
        tag("choose-connection").assertContentDescriptionEquals("Connection: office")
        press("choose-connection")
        tag("connection-office").assertIsSelected()
        press("connection-automatic")
        tag("choose-connection").assertContentDescriptionEquals("Connection: Automatic")
        press("choose-connection")
        press("connection-office")
        press("start")
        awaitTag("conversation")
        assertTrue(fakes.values.all { it.params(SharingExample.CHOOSE).isEmpty() })
        assertEquals(
            JsonPrimitive("p"),
            fakes.getValue("office").params("sessions.start").single()["project"],
        )
    }

    @Test
    fun namingAnotherComputerUsesItsCopyWithoutAsking() = runTest {
        val fakes = sharedFolder()
        press("choose-connection")
        press("connection-studio")
        assertDraft("studio", "Renamed", "On either copy")
        press("start")
        awaitTag("conversation")
        assertTrue(fakes.values.all { it.params(SharingExample.CHOOSE).isEmpty() })
        assertEquals(
            JsonPrimitive("copy"),
            fakes.getValue("studio").params("sessions.start").single()["project"],
        )
    }

    @Test
    fun automaticSurvivesRotationAndOpensOnlyTheChosenConversation() = runTest {
        val fakes = sharedFolder()
        val office = fakes.getValue("office")
        val studio = fakes.getValue("studio")
        val choose = office.hold(SharingExample.CHOOSE)
        val start = studio.hold("sessions.start")
        press("start")
        tag("stop-waiting").assertExists()
        compose.activityRule.scenario.recreate()
        loaded("stop-waiting")
        choose.complete(Unit)
        settle()
        tag("stop-waiting").assertDoesNotExist()
        compose.activityRule.scenario.recreate()
        loaded("starting-pane")
        start.complete(Unit)
        settle()
        awaitTag("conversation")
        assertEquals(1, office.params(SharingExample.CHOOSE).size)
        assertTrue(office.params("sessions.start").isEmpty())
        assertTrue(office.timelineCalls().isEmpty())
        assertEquals(JsonPrimitive("copy"), studio.params("sessions.start").single()["project"])
        assertEquals(
            JsonPrimitive("On either copy"),
            studio.params("sessions.send").single()["text"],
        )
        assertEquals(1, studio.timelineCalls().size)
    }

    @Test
    fun backAndStopWaitingBothRestoreTheEditableMessage() = runTest {
        val fakes = sharedFolder()
        for (back in listOf(true, false)) {
            val choose = fakes.getValue("office").hold(SharingExample.CHOOSE)
            press("start")
            tag("stop-waiting").assertExists()
            if (back) systemBack() else tap("stop-waiting")
            settle()
            choose.complete(Unit)
            settle()
            tag("message").assertIsEnabled().assertTextContains("On either copy")
            tag("start").assertIsEnabled()
            assertTrue(fakes.values.all { it.params("sessions.start").isEmpty() })
        }
    }

    @Test
    fun comparingAcrossAgentsKeepsTheNextTaskAndRecoversOnlyTheRefusedMessage() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    buildJsonObject {
                        put("id", "server")
                        put("seq", 5)
                        put("kind", "machine")
                        putJsonObject("data") {
                            put("name", "office")
                            put("hostName", "office")
                            put("icon", "")
                            put("serverId", "01324567-89ab-4123-9123-456789abcdef")
                        }
                    },
                    FakeMachine.project(),
                    FakeMachine.session("one"),
                    FakeMachine.session("two"),
                ),
            )
        fake.features = listOf("model-comparison")
        fake.agents = catalogue(capable("fake", "models"), capable("other", "models"))
        fake.models["fake"] = fullList
        fake.models["other"] = listing(model("o", default = true), model("p"))
        fake.bases["p"] = PlaceSheetTest.bases(byDefault = false)
        fake.answers("sessions.startComparison") {
            buildJsonObject {
                putJsonArray("results") {
                    addJsonObject {
                        put("state", "started")
                        put("session", "one")
                    }
                    addJsonObject {
                        put("state", "not-sent")
                        put("session", "two")
                        putJsonObject("error") {
                            put("code", "failed")
                            put("message", "Turn refused")
                        }
                    }
                }
            }
        }
        openList(fake)
        tap("new-session")
        flush()
        inBox("model").performClick()
        flush()
        tap("compare-models")
        tap("all-models")
        flush()
        tag("model-id-a").assertIsOn()
        tap("agent-other")
        flush()
        tap("model-id-p")
        tag("model-id-p").assertIsOn()
        tap("compare-done")
        flush()
        tap("new-place")
        tag("place-folder").assertDoesNotExist()
        tag("comparison-fetch").assertIsOn().performClick()
        dismissSheet("Where to work")
        inBox("message").performTextInput("Compare this")
        val reply = fake.hold("sessions.startComparison")
        tap("start")
        compose.waitUntil(10_000) {
            testScheduler.runCurrent()
            fake.params("sessions.startComparison").isNotEmpty()
        }
        val request = fake.params("sessions.startComparison").single()
        assertEquals("Compare this", request["text"]?.jsonPrimitive?.content)
        assertEquals(PlaceSheetTest.remote("main", fetch = false), request["base"])
        assertEquals(
            listOf("a", "p"),
            request.getValue("choices").jsonArray.map {
                it.jsonObject.getValue("model").jsonPrimitive.content
            },
        )
        inBox("message").performTextInput("Next task")
        fake.restart()
        reply.cancel()
        flush()
        val check = "compare-check-" + request.getValue("key").jsonPrimitive.content
        loaded(check)
        tag(check).performScrollTo().performClick()
        compose.waitUntil(10_000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("compare-recover-two").fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals(listOf(request, request), fake.params("sessions.startComparison"))
        fake.restart()
        flush()
        inBox("message").assertTextContains("Next task")
        tag("compare-recover-two").performScrollTo().performClick()
        flush()
        loaded("conversation")
        tag("message").assertTextContains("Compare this")
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun physicalReturnCanStartASessionOnlyWithASendableMessage() = runTest {
        val fake = openList()
        tap("new-session")
        flush()
        val field = tag("message").performClick()
        field.performKeyInput { pressKey(Key.Enter) }
        flush()
        assertTrue(fake.params("sessions.start").isEmpty())
        field.performTextInput("Review the plan")
        tag("start").assertIsEnabled()
        field.performKeyInput { pressKey(Key.Enter) }
        flush()
        awaitTag("conversation")
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(
            JsonPrimitive("Review the plan"),
            fake.params("sessions.send").single()["text"],
        )
    }

    @Test
    fun aLockWithoutItsValueBlocksStartingByButtonAndReturn() = runTest {
        val fake = openList()
        tap("new-session")
        flush()
        val field = tag("message").performClick()
        field.performTextReplacement("use 🔒TOKEN")
        tag("start")
            .assertIsNotEnabled()
            .assert(state("Add the secret value again or remove its lock before sending."))
        field.performKeyInput { pressKey(Key.Enter) }
        flush()
        assertTrue(fake.params("sessions.start").isEmpty())
        field.performTextReplacement("Continue")
        tag("start").assertIsEnabled()
    }

    @Test
    @Config(qualifiers = "w800dp-h400dp")
    fun addStaysOpenWhenTheUnfocusedBoxBecomesCompact() = runTest {
        openList()
        flush()
        inBox("message").assertIsNotFocused()
        inBox("attach").performClick()
        tag("add-prompt").assertExists()
        RuntimeEnvironment.setQualifiers("w400dp-h800dp")
        compose.activityRule.scenario.recreate()
        loaded("new-session")
        tag("add-prompt").assertExists()
        tap("close-sheet")
        tag("new-session").assertIsNotFocused()
        tag("add-prompt").assertDoesNotExist()
    }

    @Test
    fun olderComputerOffersOnlyItsFolders() = runTest {
        openList()
        tap("new-session")
        testScheduler.runCurrent()
        tap("new-project")
        tag("new-project-p").assertExists()
        tag("new-project-none").assertDoesNotExist()
    }

    @Test
    fun noFolderIsOfferedOnlyByAComputerThatCanStartThere() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.features = listOf("no-folder")
        openList(fake)
        tap("new-session")
        testScheduler.runCurrent()
        tap("new-project")
        tap("new-project-none")
        tag("new-project").assertContentDescriptionEquals("Folder: No folder")
        tag("new-place").assertDoesNotExist()
    }

    @Test
    fun aFolderIsNamedInAMessageThatStartsASession() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.features = listOf("no-folder")
        fake.folders[null] = folderResult("/home")
        fake.folders["/demo"] = folderResult("/demo")
        openList(fake)
        tap("new-session")
        flush()
        fun name(begins: String?) {
            tap("attach")
            tap("add-folder")
            flush()
            assertEquals(begins, fake.params("folders.list").last()["path"]?.jsonPrimitive?.content)
            tap("place-use")
            flush()
        }
        name("/demo")
        tag("message").assertTextContains("@/demo ")
        tap("new-project")
        tap("new-project-none")
        name(null)
        tag("message").assertTextContains("@/demo @/home ")
        assertTrue(fake.params("projects.add").isEmpty())
    }

    private suspend fun TestScope.disconnectNoFolderDraft(): FakeMachine {
        val fake = FakeMachine(backgroundScope)
        fake.features = listOf("no-folder")
        openList(fake)
        tap("new-session")
        testScheduler.runCurrent()
        tap("new-project")
        tap("new-project-none")
        tag("message").performTextReplacement("Question")
        fake.drop()
        testScheduler.runCurrent()
        return fake
    }

    @Test
    fun draftKeepsNoFolderAcrossReconnect() = runTest {
        val fake = disconnectNoFolderDraft()
        tag("new-project").assertContentDescriptionEquals("Folder: No folder")
        fake.connect()
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: No folder")
        tap("start")
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("no-folder"), fake.params("sessions.start").single()["project"])
    }

    @Test
    fun draftNeedsAChoiceWhenNoFolderIsNoLongerOffered() = runTest {
        val fake = disconnectNoFolderDraft()
        fake.features = emptyList()
        fake.connect()
        testScheduler.runCurrent()
        tag("start").assertIsNotEnabled().assert(state("Choose a folder."))
        tag("message").assertTextContains("Question")
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun anArchivedFolderLeavesThePickerAndItsDraftWaitsForTheFolderToComeBack() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.features = listOf("folder-archive", "no-folder")
        openList(fake)
        fake.change(projectEntry("q", "Other"))
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("Check this")
        fake.change(FakeMachine.project(archived = true))
        testScheduler.runCurrent()
        tag("start").assertIsNotEnabled().assert(state(ARCHIVED_DRAFT))
        compose.onNodeWithText(ARCHIVED_DRAFT).assertExists()
        tag("message").assertTextContains("Check this")
        tap("new-project")
        tag("new-project-p").assertDoesNotExist()
        tag("new-project-q").assertExists()
        tag("new-project-add").assertExists()
        tag("new-project-none").assertExists()
        fake.change(FakeMachine.project())
        testScheduler.runCurrent()
        tag("new-project-p").assertIsSelected()
        dismissSheet("Folder")
        tag("start").assertIsEnabled()
        tag("message").assertTextContains("Check this")
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun draftWaitsForAChoiceWhenItsFolderIsRemoved() = runTest {
        val fake = openList()
        fake.change(projectEntry("q", "Other"))
        testScheduler.runCurrent()
        tap("new-session")
        testScheduler.runCurrent()
        tap("new-project")
        tap("new-project-q")
        tag("message").performTextReplacement("Work")
        fake.change(
            buildJsonObject {
                put("kind", "project")
                put("id", "q")
                putJsonObject("data") { put("removed", true) }
            }
        )
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: none")
        tag("message").assertTextContains("Work")
        tag("start").assertIsNotEnabled().assert(state("Choose a folder."))
        systemBack()
        tap("new-session")
        testScheduler.runCurrent()
        tag("start").assertIsNotEnabled()
        assertTrue(fake.params("sessions.start").isEmpty())
        tap("new-project")
        tap("new-project-p")
        testScheduler.runCurrent()
        tag("start").assertIsEnabled()
    }

    private fun state(value: String) =
        SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, value)

    private fun inBox(name: String) =
        compose.onNode(hasTestTag(name) and hasAnyAncestor(hasTestTag("start-composer")))

    private fun inModels(act: () -> Unit) {
        inBox("model").performClick()
        act()
        dismissSheet("Model")
    }

    private fun chooseMode(mode: String) = inModels {
        tap("sheet-mode")
        tap("sheet-mode-$mode")
    }

    private fun assertMode(name: String) = inModels {
        tag("sheet-mode").assertTextEquals("Permissions", name)
    }

    private suspend fun TestScope.leaveTwoDrafts(launcher: String): Map<String, FakeMachine> {
        val machines =
            computers(
                "studio" to
                    listOf(
                        FakeMachine.project("base", "Base", "/base"),
                        FakeMachine.project("garden", "Garden", "/garden"),
                        FakeMachine.session("home", "base"),
                    ),
                "attic" to listOf(FakeMachine.project("maps", "Maps", "/maps")),
            ) {
                capabilities("files")
            }
        fun form(name: String) =
            shell.machines.value!!.single { it.entry.id == name }.sessions!!.newSession
        press(launcher)
        tag("choose-connection").assertContentDescriptionEquals("Connection: studio")
        press("new-project")
        press("new-project-garden")
        inBox("message").performTextReplacement("Plant trees\nStart outside.")
        chooseMode("ask")
        form("studio").input.add(picked("photo"))
        settle()
        compose.onNodeWithText("Attachment ready", substring = true).assertExists()
        systemBack()
        settle()
        compose.runOnIdle {
            form("attic").apply {
                open("maps")
                edit("Draw paths")
                close()
            }
        }
        settle()
        tag("draft-studio").assertTextEquals("Plant trees", "Draft · Garden · studio")
        tag("draft-attic").assertTextEquals("Draw paths", "Draft · Maps · attic")
        return machines
    }

    private fun assertDraft(computer: String, folder: String, message: String) {
        tag("choose-connection").assertContentDescriptionEquals("Connection: $computer")
        tag("new-project").assertContentDescriptionEquals("Folder: $folder")
        inBox("message").assertTextContains(message)
    }

    @Test
    fun returningToEitherDraftKeepsItsOwnFilesChoicesAndTextUntilSent() = runTest {
        val machines = leaveTwoDrafts("new-session")
        press("draft-attic")
        assertDraft("attic", "Maps", "Draw paths")
        compose.onNodeWithText("Attachment ready", substring = true).assertDoesNotExist()
        systemBack()
        settle()
        press("draft-studio")
        assertDraft("studio", "Garden", "Plant trees\nStart outside.")
        assertMode("Ask for everything")
        compose.onNodeWithText("Attachment ready", substring = true).assertExists()
        for (machine in machines.values) {
            assertTrue(machine.params("sessions.start").isEmpty())
            assertTrue(machine.params("sessions.send").isEmpty())
        }
        press("start")
        loaded("conversation")
        val studio = machines.getValue("studio")
        assertEquals(JsonPrimitive("garden"), studio.params("sessions.start").single()["project"])
        assertEquals(1, studio.params("attachments.upload").size)
        val sent = studio.params("sessions.send").single()
        assertEquals(JsonPrimitive("Plant trees\nStart outside."), sent["text"])
        assertEquals(JsonArray(listOf(JsonPrimitive("upload-1"))), sent["attachments"])
        press("back")
        tag("draft-studio").assertDoesNotExist()
        press("draft-attic")
        assertDraft("attic", "Maps", "Draw paths")
        val attic = machines.getValue("attic")
        assertTrue(attic.params("sessions.start").isEmpty())
        assertTrue(attic.params("sessions.send").isEmpty())
    }

    @Test
    @Config(qualifiers = "w900dp-h900dp")
    fun wideListCanOpenEitherDraftOverAConversationOrAnotherComposer() = runTest {
        val machines = leaveTwoDrafts("message")
        press("session-home")
        loaded("conversation")
        press("draft-studio")
        assertDraft("studio", "Garden", "Plant trees\nStart outside.")
        assertMode("Ask for everything")
        press("draft-attic")
        assertDraft("attic", "Maps", "Draw paths")
        press("draft-studio")
        assertDraft("studio", "Garden", "Plant trees\nStart outside.")
        tag("draft-attic").assertTextEquals("Draw paths", "Draft · Maps · attic")
        for (machine in machines.values) {
            assertTrue(machine.params("sessions.start").isEmpty())
            assertTrue(machine.params("sessions.send").isEmpty())
        }
    }

    @Test
    fun rotationKeepsOneUploadAndAnAttachmentOnlyStart() = runTest {
        val fake = openList()
        fake.capabilities("files")
        tap("new-session")
        testScheduler.runCurrent()
        awaitTag("attach")
        val form = shell.machines.value!!.single().sessions!!.newSession
        val gate = fake.hold("attachments.upload")
        form.input.add(picked("photo"))
        testScheduler.runCurrent()
        tag("start").assertIsNotEnabled()
        compose.activityRule.scenario.recreate()
        awaitTag("start-composer")
        compose.onNodeWithText("Waiting for uploads").assertExists()
        gate.complete(Unit)
        testScheduler.runCurrent()
        compose.onNodeWithText("Attachment ready", substring = true).assertExists()
        tag("start").assertIsEnabled().performClick()
        testScheduler.runCurrent()
        awaitTag("conversation")
        assertEquals(1, fake.params("attachments.upload").size)
        assertEquals(1, fake.params("sessions.start").size)
        val sent = fake.params("sessions.send").single()
        assertEquals(JsonPrimitive(""), sent["text"])
        assertEquals(JsonArray(listOf(JsonPrimitive("upload-1"))), sent["attachments"])
    }

    @Test
    @Config(qualifiers = "w599dp-h900dp")
    fun newSessionKeepsTheListAndFormAcrossWidthsAndBack() = runTest {
        val fake = openList(200)
        testScheduler.runCurrent()
        filterBy("project-p")
        tag("sessions").performScrollToKey("m/s70")
        fun place() =
            tag("session-s70").getUnclippedBoundsInRoot().top -
                tag("sessions").getUnclippedBoundsInRoot().top
        val before = place()
        tag("new-session")
            .assertContentDescriptionEquals("Start a session")
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        testScheduler.runCurrent()
        tag("sessions").assertDoesNotExist()
        tag("places").assertDoesNotExist()
        tag("new-project").assertContentDescriptionEquals("Folder: Demo")
        tag("model").assertContentDescriptionEquals("Agent and model")
        tag("start").assertIsNotEnabled()
        assertControls()
        val message = tag("message")
        message.performClick()
        compose
            .onNode(
                hasText("Start a session") and hasAnyAncestor(hasTestTag("start-composer")),
                useUnmergedTree = true,
            )
            .assertExists()
        message.performTextReplacement("\ufeff\u00a0")
        tag("start").assertIsNotEnabled()
        val long = (1..30).joinToString("\n")
        message.performTextReplacement(long)
        val height = message.getUnclippedBoundsInRoot().let { it.bottom - it.top }
        assertTrue(height <= 300.dp)
        message.performTextReplacement("$long\n31")
        assertEquals(height, message.getUnclippedBoundsInRoot().let { it.bottom - it.top })
        message.performTextReplacement("🦈".repeat(100001))
        message.assertTextContains("$long\n31")
        tag("start").assertIsNotEnabled()
        compose
            .onNodeWithText("Messages are limited to 100,000 characters. You entered 100,001.")
            .assertExists()
        message.performTextReplacement("first\nmessage")
        chooseMode("ask")
        RuntimeEnvironment.setQualifiers("w600dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("start-composer")
        assertMode("Ask for everything")
        tag("message").assertTextContains("first\nmessage")
        tag("start").assertIsEnabled()
        testScheduler.runCurrent()
        assertTrue(fake.timelineCalls().isEmpty())
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
        systemBack()
        tag("start-composer").assertIsDisplayed()
        tag("message").assertIsNotFocused().assertTextContains("first\nmessage")
        tag("new-project").assertIsDisplayed()
        tag("model").assertDoesNotExist()
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Demo")
        assertEquals(before, place())
        tag("new-session").assertDoesNotExist()
        tap("session-s70")
        tap("new-session")
        testScheduler.runCurrent()
        inBox("message").assertTextContains("first\nmessage")
        assertMode("Ask for everything")
        systemBack()
        tag("message").assertIsNotFocused()
        tag("session-s70").assertIsNotSelected()
    }

    @Test
    fun thePhoneComposerKeepsTheDraftWhenTheShadeClosesIt() = runTest {
        openList()
        tag("new-session").assertIsNotFocused().performClick()
        testScheduler.runCurrent()
        tag("message").assertIsFocused().performTextReplacement("first draft")
        tag("shade").performTouchInput { click(Offset(40f, 40f)) }
        tag("new-session").assertIsNotFocused().assertTextContains("first draft")
        tag("new-project").assertDoesNotExist()
        tag("model").assertDoesNotExist()
        tap("new-session")
        tag("message").assertIsFocused().assertTextContains("first draft")
    }

    @Test
    fun aDoubleTapAndRotationDuringBothCallsCreateAndOpenExactlyOneSession() = runTest {
        val fake = openList()
        val start = fake.hold("sessions.start")
        val send = fake.hold("sessions.send")
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("  build\nthis ")
        chooseMode("auto")
        val tapStart = tag("start").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { repeat(2) { assertTrue(tapStart()) } }
        fun rotate() {
            testScheduler.runCurrent()
            compose.activityRule.scenario.recreate()
            awaitTag("starting-pane")
            compose.onNodeWithText("  build\nthis ").assertIsDisplayed()
            compose.onNodeWithText("office · Demo").assertIsDisplayed()
        }
        rotate()
        assertTrue(fake.params("sessions.send").isEmpty())
        start.complete(Unit)
        rotate()
        assertTrue(fake.timelineCalls().isEmpty())
        send.complete(Unit)
        testScheduler.runCurrent()
        awaitTag("conversation")
        testScheduler.runCurrent()
        tag("message").assertTextContains("")
        assertEquals(listOf("timeline.subscribe s-3"), fake.timelineCalls())
        assertEquals(
            listOf("sessions.start", "sessions.send"),
            fake.calls.map { it.method }.filter { it.startsWith("sessions.") },
        )
        assertEquals(
            buildJsonObject {
                put("project", "p")
                put("agent", "fake")
                put("mode", "auto")
            },
            fake.params("sessions.start").single(),
        )
        assertEquals(
            buildJsonObject {
                put("session", "s-3")
                put("text", "  build\nthis ")
            },
            fake.params("sessions.send").single(),
        )
        tap("back")
        tag("start-composer").assertDoesNotExist()
        tag("new-session")
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription))
    }

    @Test
    fun leavingDuringStartAndSendStillTransfersTheFailedMessageOnce() = runTest {
        val fake = openList()
        val start = fake.hold("sessions.start")
        val send = fake.hold("sessions.send")
        fake.failNext("sessions.send", "internal", "send failed")
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("try me")
        tap("start")
        testScheduler.runCurrent()
        tap("back")
        tap("new-session")
        tag("start").assertIsNotEnabled()
        start.complete(Unit)
        testScheduler.runCurrent()
        systemBack()
        tap("session-s1")
        compose.waitForIdle()
        testScheduler.runCurrent()
        send.complete(Unit)
        testScheduler.runCurrent()
        tag("message").assertTextContains("")
        tap("back")
        tag("draft-m").assertDoesNotExist()
        tag("session-s-3").assertContentDescriptionContains("Draft", substring = true)
        tap("session-s-3")
        compose.waitForIdle()
        testScheduler.runCurrent()
        tag("message").assertTextContains("try me")
        compose
            .onNodeWithText("send failed")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        tag("message").performTextReplacement("my edit")
        fake.restart()
        testScheduler.runCurrent()
        tag("message").assertTextContains("my edit")
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(1, fake.params("sessions.send").size)
    }

    @Test
    fun theDirectoryMustLoadAndListAProjectBeforeTheActionAppears() = runTest {
        val fake = FakeMachine(backgroundScope, emptyList())
        supply(fake)
        openSavedMachine()
        val hint = compose.onNodeWithText("Add a folder on office to start a session.")
        hint.assertDoesNotExist()
        tag("new-session").assertDoesNotExist()
        fake.connect()
        testScheduler.runCurrent()
        hint.assertIsDisplayed()
        tag("new-session").assertDoesNotExist()
        fake.change(FakeMachine.project())
        testScheduler.runCurrent()
        hint.assertDoesNotExist()
        compose.onNodeWithText("No sessions yet. Start one below.").assertIsDisplayed()
        tag("new-session").assertIsDisplayed()
    }

    @Test
    fun retryAndReconnectOnlyReadTheListAndExplainDisabledStart() = runTest {
        val fake = openList()
        testScheduler.runCurrent()
        fake.failNext("agents.list", "internal", "cannot list agents")
        tap("new-session")
        tag("message").performTextReplacement("work")
        testScheduler.runCurrent()
        val polite =
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        compose.onNodeWithText("cannot list agents").assert(polite)
        tag("start").assertIsNotEnabled()
        val gate = fake.hold("agents.list")
        tap("retry-agents")
        testScheduler.runCurrent()
        tag("loading-agents").assertIsDisplayed()
        tag("start").assertIsNotEnabled()
        gate.complete(Unit)
        testScheduler.runCurrent()
        tag("start").assertIsEnabled()
        fake.drop()
        testScheduler.runCurrent()
        systemBack()
        tap("new-session")
        compose.onNodeWithText("Not connected to office.").assertIsDisplayed()
        tag("model").assert(state("Fake agent"))
        tag("start")
            .assertIsNotEnabled()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Not connected to office.",
                )
            )
        fake.connect()
        testScheduler.runCurrent()
        tag("start").assertIsEnabled()
        assertEquals(4, fake.params("agents.list").size)
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
        fake.failNext("sessions.start", "agent_unavailable", "signed out")
        tap("start")
        testScheduler.runCurrent()
        awaitTag("start-composer")
        compose.onNodeWithText("signed out").assert(polite)
        tag("message").assertTextContains("work")
        assertEquals(5, fake.params("agents.list").size)
        assertEquals(1, fake.params("sessions.start").size)
        assertTrue(fake.params("sessions.send").isEmpty())
        systemBack()
        tag("draft-m").assertTextEquals("work", "Draft · Demo")
    }

    @Test
    fun offlineWithoutACacheThenNoRunnableAgent() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                agents = catalogue(agentEntry("a", "missing", "Install it")),
            )
        fake.connect()
        fake.drop()
        supply(fake)
        openSavedMachine()
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("go")
        tag("start").assertIsNotEnabled()
        tag("model").assertIsNotEnabled()
        compose.onNodeWithText("Not connected to office.").assertIsDisplayed()
        fake.connect()
        testScheduler.runCurrent()
        compose.onNodeWithText("No agent can run").assertExists()
        compose.onNodeWithText("Install it").assertExists()
        tag("start-agent-setup").assertTextEquals("Set up Agent a")
        tag("start").assertIsNotEnabled()
        tap("model")
        tap("all-models")
        tag("agent-a").assertTextEquals("Agent a").assert(state("Install it"))
        tap("agent-a")
        compose.onNodeWithText("Agent a\nInstall it").assertIsDisplayed()
    }

    @Test
    fun pickByIdInServerOrderWithoutChangingTheFilterOrSendingAMode() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    projectEntry("a", "Demo"),
                    projectEntry("b", "Demo"),
                    FakeMachine.session("s", "b"),
                ),
                agents =
                    catalogue(
                        agentEntry("z", "missing", "Install this"),
                        agentEntry("c", "outdated", "Update this"),
                        agentEntry("b", "signed-out", "Please sign in"),
                        agentEntry("a", "future"),
                        agentEntry("newer", modes = listOf("auto")),
                        JsonObject(agentEntry("older") - "permissionModes"),
                    ),
            )
        fake.connect()
        supply(fake)
        openSavedMachine()
        filterBy("project-b")
        tap("new-session")
        testScheduler.runCurrent()
        tap("new-project")
        tag("new-project-a").assertTextEquals("D", "Demo").performClick()
        tag("model").assert(state("Agent newer")).performClick()
        tap("all-models")
        val reasons =
            mapOf(
                "z" to "Install this",
                "c" to "Update this",
                "b" to "Please sign in",
                "a" to "UNKNOWN",
            )
        var before = 0.dp
        for ((id, reason) in reasons) {
            val node = tag("agent-$id").assert(state(reason)).performScrollTo().performClick()
            compose.onNodeWithText("Agent $id\n$reason").assertIsDisplayed()
            node.assertHeightIsAtLeast(48.dp)
            val next = node.getUnclippedBoundsInRoot().top
            compose.onNodeWithTag("agent-z").performScrollTo()
            val start = compose.onNodeWithTag("agent-z").getUnclippedBoundsInRoot().top
            val place = node.getUnclippedBoundsInRoot().top - start
            assertTrue(id == "z" || place > before)
            before = place
        }
        tag("agent-older").performScrollTo().performClick()
        tap("model-default")
        testScheduler.runCurrent()
        tap("model")
        tag("sheet-mode").assertDoesNotExist()
        dismissSheet("Model")
        tag("message").performTextReplacement("go")
        testScheduler.runCurrent()
        tap("start")
        testScheduler.runCurrent()
        awaitTag("conversation")
        assertEquals(
            buildJsonObject {
                put("project", "a")
                put("agent", "older")
            },
            fake.params("sessions.start").single(),
        )
        tap("back")
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Demo")
        tag("session-s").assertExists()
    }

    @Test
    fun aLateStartLeavesTheReopenedFormInPlace() = runTest {
        val fake = openList()
        val start = fake.hold("sessions.start")
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("first")
        tap("start")
        testScheduler.runCurrent()
        tap("back")
        tag("draft-m").assertTextEquals("first", "Draft · Demo")
        tap("new-session")
        tag("message").assertIsNotEnabled().assertTextContains("first")
        start.complete(Unit)
        testScheduler.runCurrent()
        compose.waitForIdle()
        testScheduler.runCurrent()
        tag("start-composer").assertIsDisplayed()
        tag("message").assertIsEnabled().assertTextContains("")
        tag("message").performTextReplacement("another")
        tag("start").assertIsEnabled()
        assertTrue(fake.timelineCalls().isEmpty())
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(1, fake.params("sessions.send").size)
    }

    @Test
    fun attachingFromTheCompactComposerOpensThePickerForTheActiveProject() = runTest {
        val fake = openList()
        fake.capabilities("files")
        tap("new-session")
        testScheduler.runCurrent()
        awaitTag("attach")
        systemBack()
        tag("new-session").assertIsNotFocused()
        tap("attach")
        testScheduler.runCurrent()
        awaitTag("attach-file")
        tag("start-composer").assertDoesNotExist()
        dismissSheet("Add")
        tag("new-session").assertIsNotFocused()
        tap("attach")
        tap("add-project-file")
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: Demo")
        tag("message").assertIsNotFocused().assertTextContains("@")
        tag("suggestions").assertExists()
    }

    @Test
    fun theMicrophoneIsInTheBoxWhereTheServerOffersDictation() = runTest {
        val fake = openList()
        tap("new-session")
        testScheduler.runCurrent()
        tag("dictate").assertDoesNotExist()
        fake.drop()
        fake.features = listOf("dictation")
        fake.connect()
        testScheduler.runCurrent()
        tag("dictate").assertContentDescriptionEquals("Dictate").assertIsEnabled()
        systemBack()
        tag("new-session").assertIsNotFocused()
        tag("dictate").assertContentDescriptionEquals("Dictate").assertIsEnabled()
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("typed")
        tag("start").assertIsEnabled()
    }

    @Test
    fun aProjectOfAnotherConnectionTakesTheTextThere() = runTest {
        fun fake(vararg projects: JsonObject) = FakeMachine(backgroundScope, projects.toList())
        val studio =
            fake(
                FakeMachine.project("p1", "Both", sharedKey = "folder:both"),
                projectEntry("p2", "Here"),
                FakeMachine.session("s", "p1"),
            )
        val attic =
            fake(
                FakeMachine.project("q1", "Both", sharedKey = "folder:both"),
                projectEntry("q2", "There"),
            )
        app.sessions = { connection, project ->
            MachineSessions(
                if (connection.entry.id == "m") studio else attic,
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        }
        studio.connect()
        attic.connect()
        val entries =
            listOf("m" to "studio", "n" to "attic").map { (id, name) ->
                MachineEntry(id, name, "sam", listOf(Address("$name.example", 22)))
            }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        shell.load()
        awaitTag("new-session")
        testScheduler.runCurrent()
        tap("new-session")
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: Both").performClick()
        tag("new-project-p1").assertTextEquals("B", "Both", "studio, attic").assertIsSelected()
        tag("new-project-p2").assertTextEquals("H", "Here", "studio")
        dismissSheet("Folder")
        tag("message").performTextReplacement("go there")
        tap("new-project")
        tag("new-project-q2").assertTextEquals("T", "There", "attic").performClick()
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: There")
        tag("choose-connection").assertContentDescriptionEquals("Connection: attic").performClick()
        tag("message").assertTextContains("go there")
        tap("connection-m")
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: Both")
        tag("message").assertTextContains("go there")
        tap("start")
        testScheduler.runCurrent()
        awaitTag("conversation")
        assertEquals(JsonPrimitive("p1"), studio.params("sessions.start").single()["project"])
        assertTrue(attic.params("sessions.start").isEmpty())
    }

    @Test
    fun aProjectMadeOnAnotherConnectionTakesTheMessageBoxThere() = runTest {
        val studio =
            FakeMachine(
                backgroundScope,
                listOf(projectEntry("p", "Here"), FakeMachine.session("s", "p")),
            )
        val attic = FakeMachine(backgroundScope, listOf(projectEntry("q", "There")))
        val machines =
            mapOf("m" to studio, "n" to attic).mapValues { (id, fake) ->
                fake.connect()
                MachineSessions(
                    fake,
                    id,
                    backgroundScope,
                    MutableStateFlow(null),
                    StandardTestDispatcher(testScheduler),
                    clock = testScheduler.timeSource,
                )
            }
        app.sessions = { connection, _ -> machines.getValue(connection.entry.id) }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                listOf("m", "n").map {
                    MachineEntry(it, it, "sam", listOf(Address("$it.example", 22)))
                }
            )
        shell.load()
        awaitTag("new-session")
        testScheduler.runCurrent()
        tap("new-session")
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: Here")
        tag("message").performTextReplacement("begin")
        attic.change(projectEntry("made", "Made"))
        compose.runOnIdle { machines.getValue("n").newSession.startIn("made") }
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: Made")
        tag("message").assertTextContains("begin")
    }

    @Test
    fun startingWaitsForAPermissionLevelWhenTheAgentHasNoneAsStrict() = runTest {
        val fake =
            openList().also {
                it.agents = catalogue(agentEntry("fake", modes = listOf("full-access")))
                it.change(settings("ask"))
                it.drop()
                it.connect()
            }
        flush()
        tap("new-session")
        flush()
        tag("message").performTextReplacement("go")
        tag("start").assertIsNotEnabled()
        compose
            .onNodeWithText(
                "Agent fake does not offer Ask for everything. Choose a permission level to start."
            )
            .assertExists()
        chooseMode("full-access")
        flush()
        tag("start").assertIsEnabled()
        assertMode("Full access")
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    private suspend fun TestScope.openWithModels(): FakeMachine {
        val fake = openList()
        fake.agents =
            catalogue(
                capable("fake", "models"),
                capable("other", "models"),
                agentEntry("out", state = "signed-out"),
            )
        fake.models["fake"] = fullList
        fake.models["other"] = listing(model("o", default = true), model("p"))
        fake.drop()
        fake.connect()
        flush()
        return fake
    }

    private suspend fun TestScope.openAllModels() {
        openWithModels()
        tap("new-session")
        flush()
        inBox("model").performClick()
        flush()
        tap("all-models")
        flush()
    }

    private fun TestScope.fold(qualifiers: String) {
        RuntimeEnvironment.setQualifiers(qualifiers)
        compose.activityRule.scenario.recreate()
        flush()
        awaitTag("all-models-back")
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun foldingKeepsAllModelsItsAgentAndItsSearch() = runTest {
        openAllModels()
        tap("agent-other")
        flush()
        fold("w752dp-h835dp")
        tag("agent-other").assertIsSelected()
        tag("model-id-p").assertExists()
        tag("model-search").performTextInput("name p")
        flush()
        fold("w411dp-h960dp")
        tag("model-search").assertTextContains("name p")
        tag("found-other-p").assertExists()
        tap("model-search-clear")
        flush()
        tag("agent-other").assertIsSelected()
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun foldingKeepsAllModelsOpenInAConversation() = runTest {
        openWithModels()
        tap("session-s1")
        flush()
        tap("message")
        tap("model")
        flush()
        tap("all-models")
        flush()
        tag("agent-other").performClick()
        flush()
        fold("w752dp-h835dp")
        tag("agent-other").assertIsSelected()
        tag("model-search").performTextInput("name p")
        flush()
        fold("w411dp-h960dp")
        tag("model-search").assertTextContains("name p")
        tag("found-other-p").assertExists()
    }

    @Test
    fun anAgentThatIsNotReadySaysWhyAndOpensItsPage() = runTest {
        openAllModels()
        tag("agent-out").performScrollTo().performClick()
        flush()
        compose.onNodeWithText("Agent out\nSIGNED_OUT").assertExists()
        tap("open-agent")
        flush()
        awaitTag("agent-page")
        tag("all-models-back").assertDoesNotExist()
    }

    @Test
    fun oneSendWhileItListensWritesTheWordsAndStartsTheSession() = runTest {
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake = openList()
        fake.drop()
        fake.features = listOf("dictation")
        fake.connect()
        flush()
        val microphone = TestMicrophone()
        shell.machines.value!!.single().sessions!!.microphone = microphone
        tap("new-session")
        loaded("dictate")
        val place = tag("dictate").getBoundsInRoot().left
        tap("dictate")
        flush()
        assertEquals(place, tag("dictate").getBoundsInRoot().left)
        assertEquals(1, microphone.starts)
        tag("start").assertIsEnabled().performClick()
        flush()
        tag("start").assertIsNotEnabled()
        assertTrue(fake.params("sessions.start").isEmpty())
        fake.piece("begin here")
        fake.ended()
        flush()
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(
            "begin here",
            fake.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
    }

    private suspend fun TestScope.listen(): Triple<FakeMachine, MachineSessions, TestMicrophone> {
        val fake = openList()
        fake.drop()
        fake.features = listOf("dictation")
        fake.connect()
        flush()
        val sessions = shell.machines.value!!.single().sessions!!
        val microphone = TestMicrophone()
        sessions.microphone = microphone
        sessions.speaker = ::SilentSpeaker
        tap("new-session")
        loaded("talk")
        flush()
        tag("talk")
            .assertContentDescriptionEquals("Voice conversation")
            .assertIsEnabled()
            .performClick()
        flush()
        assertEquals(1, microphone.starts)
        tag("conversation-phase").assertTextEquals("Listening")
        return Triple(fake, sessions, microphone)
    }

    @Test
    fun backEndsTheListeningConversation() = runTest {
        val (_, sessions, microphone) = listen()
        systemBack()
        flush()
        tag("new-session").assertIsNotFocused()
        tag("conversation-phase").assertDoesNotExist()
        assertNull(sessions.newSession.conversation)
        assertEquals(1, microphone.releases)
    }

    @Test
    fun attachmentFailureIsVisibleWithoutOpeningTheBox() = runTest {
        val fake = openList()
        fake.capabilities("images")
        tap("new-session")
        flush()
        systemBack()
        tap("attach")
        tag("attach-camera").assertIsDisplayed()
        dismissSheet("Add")
        val input = shell.machines.value!!.single().sessions!!.newSession.input
        val failure = "Allow camera access to take a photo."
        compose.runOnIdle {
            input.attach(checkNotNull(input.attachmentTarget()), emptyList(), listOf(failure))
        }
        compose.onNodeWithText(failure).assertIsDisplayed()
        tag("new-session").assertIsNotFocused()
    }

    private suspend fun TestScope.sayFirstMessage(fake: FakeMachine, microphone: TestMicrophone) {
        tag("start").assertDoesNotExist()
        assertTrue(microphone.samples(ShortArray(16 * 400)))
        assertTrue(microphone.samples(ShortArray(16 * 400) { if (it % 2 == 0) 4000 else -4000 }))
        fake.piece("begin here")
        flush()
        repeat(3) { assertTrue(microphone.samples(ShortArray(16 * 400))) }
        flush()
        fake.ended()
        flush()
        flush()
    }

    @Test
    fun aVoiceConversationStaysOnItsComputerEvenWhenAutomaticWouldSendItElsewhere() = runTest {
        val fakes = sharedFolder(voice = true)
        val office = fakes.getValue("office")
        val sessions = shell.machines.value!!.single { it.entry.id == "office" }.sessions!!
        val microphone = TestMicrophone()
        val speaker = SilentSpeaker()
        sessions.microphone = microphone
        sessions.speaker = { speaker }
        press("talk")
        tag("conversation-phase").assertTextEquals("Listening")
        sayFirstMessage(office, microphone)
        assertTrue(fakes.values.all { it.params(SharingExample.CHOOSE).isEmpty() })
        assertTrue(fakes.getValue("studio").params("sessions.start").isEmpty())
        assertEquals(1, office.params("sessions.start").size)
        loaded("conversation-phase")
        tag("conversation-phase").assertTextEquals("The agent is working")
        val composer = checkNotNull(sessions.composer)
        assertNotNull(composer.conversation)
        office.play(composer.id, Turn.REPLY)
        settle()
        assertEquals(listOf("Hello world"), speaker.said)
        kotlinx.coroutines.delay(1_000)
        settle()
        tag("conversation-phase").assertTextEquals("Listening")
        assertEquals(2, microphone.starts)
        press("conversation-end")
    }

    @Test
    fun theEmptyFormStartsAVoiceConversationThatOpensItsSession() = runTest {
        val (fake, sessions, microphone) = listen()
        sayFirstMessage(fake, microphone)
        loaded("conversation-phase")
        tag("conversation-phase").assertTextEquals("The agent is working")
        assertEquals(1, fake.params("sessions.start").size)
        assertNotNull(sessions.composer!!.conversation)
        tap("conversation-end")
        flush()
        tag("conversation-phase").assertDoesNotExist()
        tag("stop").assertIsEnabled()
    }

    private suspend fun TestScope.offerModel(): FakeMachine {
        val fake = openList()
        fake.drop()
        fake.features = listOf("dictation")
        val absent =
            fake.dictation.state.getValue("models").jsonArray.map { model ->
                JsonObject(
                    model.jsonObject +
                        ("download" to
                            buildJsonObject {
                                put("state", "absent")
                                put("received", 0)
                                put("total", 1234)
                            })
                )
            }
        fake.dictation.state = JsonObject(fake.dictation.state + ("models" to JsonArray(absent)))
        fake.connect()
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        shell.machines.value!!.single().sessions!!.microphone = TestMicrophone()
        tap("new-session")
        flush()
        loaded("dictate")
        tap("dictate")
        flush()
        awaitTag("download")
        return fake
    }

    @Test
    fun backFromChoosingASpeechModelReturnsToTheOpenComposer() = runTest {
        offerModel()
        tap("choose-speech-model")
        flush()
        tag("dictation-settings").assertIsDisplayed()
        systemBack()
        flush()
        tag("start-composer").assertIsDisplayed()
        tag("download").assertDoesNotExist()
    }

    @Test
    fun connectingTheChosenSpeechComputerKeepsTheOpenComposer() = runTest {
        val fake = openList()
        fake.drop()
        fake.features = listOf("dictation")
        fake.connect()
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        app.voice.chooseModel()
        app.voice.chooseComputer(false, "away")
        shell.machines.value!!.single().sessions!!.apply {
            microphone = TestMicrophone()
            dictationMachine = { null }
            missingSpeech = { cloud, name -> SpeechProblem("away", name, cloud, false) }
        }
        tap("new-session")
        flush()
        loaded("dictate")
        tap("dictate")
        flush()
        awaitTag("dictation-computer-connect")
        tap("dictation-computer-connect")
        flush()
        tag("connections").assertIsDisplayed()
        systemBack()
        systemBack()
        flush()
        tag("start-composer").assertIsDisplayed()
    }

    @Test
    fun theOfferOfASpeechModelCanBeClosed() = runTest {
        offerModel()
        dismissSheet("Talk instead of typing")
        flush()
        tag("download").assertDoesNotExist()
        tag("start-composer").assertExists()
    }

    @Test
    fun theOfferOfASpeechModelGoesWhenThePersonLeavesButNotOnRotation() = runTest {
        offerModel()
        compose.activityRule.scenario.recreate()
        awaitTag("start-composer")
        tag("download").assertExists()
        systemBack()
        flush()
        tap("new-session")
        flush()
        tag("start-composer").assertExists()
        tag("download").assertDoesNotExist()
    }
}
