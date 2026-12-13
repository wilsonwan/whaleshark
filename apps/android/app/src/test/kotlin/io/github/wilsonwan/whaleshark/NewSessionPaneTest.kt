package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class NewSessionPaneTest : ShellFixture() {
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
        awaitTag("new-session-pane")
        compose.onNodeWithText("Waiting for uploads").assertExists()
        gate.complete(Unit)
        testScheduler.runCurrent()
        compose.onNodeWithText("Attachment ready").assertExists()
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
        tap("project")
        tap("project-p")
        tag("sessions").performScrollToKey("s70")
        val before = tag("session-s70").getUnclippedBoundsInRoot().top
        tag("new-session")
            .assertTextEquals("New session")
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        testScheduler.runCurrent()
        tag("machine").assertDoesNotExist()
        tag("new-project").assertContentDescriptionEquals("Project")
        tag("new-agent").assertContentDescriptionEquals("Agent")
        tag("permission-mode").assertContentDescriptionEquals("Permission mode")
        tag("start")
            .assertTextEquals("Start")
            .assertIsNotEnabled()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Enter a message.",
                )
            )
        assertControls()
        val message = tag("message").assertTextContains("Message")
        message.performClick()
        compose
            .onNodeWithText("Describe a task or ask a question", useUnmergedTree = true)
            .assertExists()
        message.performTextReplacement("\ufeff\u00a0")
        tag("start").assertIsNotEnabled()
        val eight = (1..8).joinToString("\n")
        message.performTextReplacement(eight)
        val height = message.getUnclippedBoundsInRoot().let { it.bottom - it.top }
        message.performTextReplacement("$eight\n9")
        assertEquals(height, message.getUnclippedBoundsInRoot().let { it.bottom - it.top })
        message.performTextReplacement("🦈".repeat(100001))
        message.assertTextContains("$eight\n9")
        tag("start").assertIsNotEnabled()
        compose
            .onNodeWithText("Messages are limited to 100,000 characters. You entered 100,001.")
            .assertExists()
        message.performTextReplacement("first\nmessage")
        tap("permission-mode")
        tap("mode-ask")
        RuntimeEnvironment.setQualifiers("w600dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("new-session-pane")
        tag("session-s70").assertIsDisplayed()
        tag("project").assertTextEquals("Project: Demo (200)")
        tag("permission-mode").assertTextEquals("Permission mode · Ask for everything")
        tag("message").assertTextContains("first\nmessage")
        tag("start").assertIsEnabled()
        testScheduler.runCurrent()
        assertTrue(fake.timelineCalls().isEmpty())
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
        tap("back")
        tag("new-session-pane").assertDoesNotExist()
        assertEquals(before, tag("session-s70").getUnclippedBoundsInRoot().top)
        tap("session-s70")
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").assertTextContains("first\nmessage")
        tag("permission-mode").assertTextEquals("Permission mode · Full access")
        tap("back")
        tag("session-s70").assertIsSelected()
        tap("new-session")
        tap("session-s71")
        tag("session-s71").assertIsSelected()
        tag("new-session-pane").assertDoesNotExist()
    }

    @Test
    fun aDoubleTapAndRotationDuringBothCallsCreateAndOpenExactlyOneSession() = runTest {
        val fake = openList()
        val start = fake.hold("sessions.start")
        val send = fake.hold("sessions.send")
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("  build\nthis ")
        tap("permission-mode")
        tap("mode-auto")
        val tapStart = tag("start").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { repeat(2) { assertTrue(tapStart()) } }
        fun rotate() {
            testScheduler.runCurrent()
            compose.activityRule.scenario.recreate()
            awaitTag("starting")
            tag("start").assertIsNotEnabled()
            tag("message").assertIsNotEnabled().assertTextContains("  build\nthis ")
            tag("new-project").assertIsNotEnabled()
            tag("new-agent").assertIsNotEnabled()
            tag("permission-mode").assertIsNotEnabled().assertTextEquals("Permission mode · Auto")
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
        tag("new-session-pane").assertDoesNotExist()
        tap("new-session")
        tag("message").assertTextContains("")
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
        tap("back")
        tap("session-s1")
        compose.waitForIdle()
        testScheduler.runCurrent()
        send.complete(Unit)
        testScheduler.runCurrent()
        tag("message").assertTextContains("")
        tap("back")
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
        tap("open-m")
        val hint = compose.onNodeWithText("Add a project on office to start a session.")
        hint.assertDoesNotExist()
        tag("new-session").assertDoesNotExist()
        fake.connect()
        testScheduler.runCurrent()
        hint.assertIsDisplayed()
        tag("new-session").assertDoesNotExist()
        fake.change(FakeMachine.project())
        testScheduler.runCurrent()
        hint.assertDoesNotExist()
        compose.onNodeWithText("No sessions on office yet.").assertIsDisplayed()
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
        tap("back")
        tap("new-session")
        compose.onNodeWithText("Not up to date").assertIsDisplayed()
        tag("new-agent").assertTextEquals("Agent · Fake agent")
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
        compose.onNodeWithText("signed out").assert(polite)
        tag("message").assertTextContains("work")
        assertEquals(5, fake.params("agents.list").size)
        assertEquals(1, fake.params("sessions.start").size)
        assertTrue(fake.params("sessions.send").isEmpty())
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
        tap("open-m")
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("go")
        tag("start").assertIsNotEnabled()
        tag("new-agent").assertIsNotEnabled()
        compose.onNodeWithText("Not connected to office.").assertIsDisplayed()
        fake.connect()
        testScheduler.runCurrent()
        compose.onNodeWithText("No agent can run").assertExists()
        compose.onNodeWithText("Install it").assertExists()
        tag("start").assertIsNotEnabled()
        tap("new-agent")
        tag("agent-a").assertIsNotEnabled().assertContentDescriptionEquals("Agent a, Install it")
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
        tap("open-m")
        tap("project")
        tap("project-b")
        tap("new-session")
        testScheduler.runCurrent()
        tap("new-project")
        tag("new-project-a").assertTextEquals("Demo").performClick()
        tag("new-agent").assertTextEquals("Agent · Agent newer").performClick()
        val reasons =
            mapOf(
                "z" to "Install this",
                "c" to "Update this",
                "b" to "Please sign in",
                "a" to "UNKNOWN",
            )
        var top = 0.dp
        for ((id, reason) in reasons) {
            val node =
                tag("agent-$id")
                    .assertIsNotEnabled()
                    .assertContentDescriptionEquals("Agent $id, $reason")
            node.assertHeightIsAtLeast(48.dp)
            val next = node.getUnclippedBoundsInRoot().top
            assertTrue(next > top)
            top = next
        }
        tap("agent-older")
        tag("permission-mode").assertDoesNotExist()
        tag("message").performTextReplacement("go")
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
        tag("project").assertTextEquals("Project: Demo (1)")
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
        tap("new-session")
        tag("message").assertIsNotEnabled().assertTextContains("first")
        start.complete(Unit)
        testScheduler.runCurrent()
        compose.waitForIdle()
        testScheduler.runCurrent()
        tag("new-session-pane").assertIsDisplayed()
        tag("message").assertIsEnabled().assertTextContains("")
        tag("message").performTextReplacement("another")
        tag("start").assertIsEnabled()
        assertTrue(fake.timelineCalls().isEmpty())
        assertEquals(1, fake.params("sessions.start").size)
        assertEquals(1, fake.params("sessions.send").size)
    }
}
