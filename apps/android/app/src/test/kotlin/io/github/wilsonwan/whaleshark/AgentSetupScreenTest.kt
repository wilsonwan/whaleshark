package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import android.os.Bundle
import android.os.Parcel
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.machines.VisibilityWatcher
import io.github.wilsonwan.whaleshark.protocol.SetupAction.*
import io.github.wilsonwan.whaleshark.protocol.SetupState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowLog

class AgentSetupScreenTest : ShellFixture() {
    private suspend fun TestScope.open(prepare: FakeMachine.() -> Unit = {}): FakeMachine {
        val fake = openList()
        testScheduler.runCurrent()
        fake.agents = setupAgents("signed-out")
        fake.prepare()
        openSettings("agents")
        awaitTag("agents")
        testScheduler.runCurrent()
        return fake
    }

    private fun namesTheAgent(start: String) =
        SemanticsMatcher("$start and the agent") { node ->
            val said = node.config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString()
            said != null && said.startsWith(start) && said.length > start.length
        }

    private fun secure() = compose.activity.window.attributes.flags and FLAG_SECURE != 0

    @Test
    fun optionalUpdateDoesNotReplaceSignIn() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                    FakeMachine.settings(
                        "updateAgents" to JsonPrimitive(false),
                        "checkAgentUpdates" to JsonPrimitive(true),
                    ),
                ),
                agents = setupAgents("signed-out", unattended = true, newer = true),
            )
        fake.features += listOf("agent-updates", "agent-update-checks")
        fake.keepsSettings()
        fake.setupStart = setupRun(action = INSTALL)
        openList(fake)
        openSettings("agents")
        loaded("check-agent-updates")
        testScheduler.runCurrent()
        tag("check-agent-updates").assertIsOn()
        tap("check-agent-updates")
        testScheduler.runCurrent()
        assertEquals(
            JsonPrimitive(false),
            fake.params("settings.update").last()["checkAgentUpdates"],
        )
        tag("agents-check-updates").assertIsNotEnabled()
        tap("check-agent-updates")
        testScheduler.runCurrent()
        tap("agents-check-updates")
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(true), fake.params("agents.list").last()["checkUpdates"])
        tag("agent-list").performScrollToNode(hasTestTag("agent-future7"))
        tag("agent-future7").assert(hasContentDescription("Update available", substring = true))
        tap("agent-future7")
        compose.onNodeWithText("Installed 2.5.1 · Latest 2.6.7").assertExists()
        tag("setup-signIn-future7").assertExists()
        tag("setup-install-future7").assertTextEquals("Update")
        tap("setup-install-future7")
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("install"), fake.params("agents.setupStart").single()["action"])
        fake.agents = setupAgents("signed-out", unattended = true, newer = false)
        fake.setupChange(setupRun(action = INSTALL, state = "succeeded"))
        testScheduler.runCurrent()
        compose.onNodeWithText("Installed 2.7.0 · Latest 2.6.7").assertExists()
        tag("setup-install-future7").assertDoesNotExist()
        tag("setup-signIn-future7").assertExists()
        tap("back")
        tag("agent-list").performScrollToNode(hasText("Last checked", substring = true))
        compose.onNodeWithText("information unavailable", substring = true).assertDoesNotExist()
    }

    @Test
    fun onePressInstallBackAndFreshSignIn() = runTest {
        val fake = open {
            agents = setupAgents("outdated", command = "fixture update")
            setupStart = setupRun(action = INSTALL)
        }
        tag("check-agent-updates").assertDoesNotExist()
        tag("setup-install-future7")
            .assertTextEquals("Update")
            .assertHeightIsAtLeast(48.dp)
            .assert(namesTheAgent("Update "))
        tag("setup-signIn-future7").assertDoesNotExist()
        assertFalse(secure())
        tap("setup-install-future7")
        tag("setup-command").assertDoesNotExist()
        tag("setup-start").assertDoesNotExist()
        testScheduler.runCurrent()
        val sent = fake.params("agents.setupStart").single()
        assertEquals(setOf("agent", "action"), sent.keys)
        assertEquals("install", sent.getValue("action").jsonPrimitive.content)
        compose.onNodeWithText("Never enter a secret here.", substring = true).assertExists()
        tap("back")
        fake.output("download")
        testScheduler.runCurrent()
        tap("setup-watch-future7")
        tag("setup-output").assertTextEquals("download")
        val gate = fake.hold("agents.list")
        fake.agents = setupAgents("signed-out")
        fake.setupChange(
            setupRun(action = INSTALL, state = "succeeded").changed { put("exitCode", 0) }
        )
        testScheduler.runCurrent()
        tag("setup-again").assertDoesNotExist()
        compose.onNodeWithText("Command succeeded (exit code 0)").assertExists()
        compose.onNodeWithText("Agent state: Signed out").assertExists()
        tag("setup-output").assertTextEquals("download")
        gate.complete(Unit)
        testScheduler.runCurrent()
        tap("setup-again")
        tag("setup-provider").assertDoesNotExist()
        tag("setup-command").assertTextEquals("fixture login")
        tap("setup-cancel")
    }

    @Test
    fun anInstallStaysInItsRowUntilTheAgentIsReady() = runTest {
        val fake = open {
            agents = setupAgents("missing", unattended = true)
            setupStart = setupRun(action = INSTALL, waiting = true)
        }
        tap("setup-install-future7")
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Installing…")
        testScheduler.runCurrent()
        tag("agent-setup").assertDoesNotExist()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Waiting…")
        fake.setupChange(setupRun(2, INSTALL, agent = "fake"))
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Waiting for fake")
        fake.setupChange(setupRun(2, INSTALL, "succeeded", agent = "fake"))
        fake.setupChange(setupRun(action = INSTALL))
        fake.output("download")
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Installing…")
        tag("setup-output").assertDoesNotExist()
        tag("setup-command").assertDoesNotExist()
        tap("install-details-future7")
        tag("setup-command").assertTextEquals("fixture install")
        tag("setup-output").assertTextEquals("download")
        assertFalse(secure())
        val gate = fake.hold("agents.list")
        fake.agents = setupAgents("ready", unattended = true)
        fake.setupChange(setupRun(action = INSTALL, state = "succeeded"))
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Installing…")
        gate.complete(Unit)
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Ready")
        tag("install-details-future7").assertDoesNotExist()
        assertEquals(1, fake.params("agents.setupStart").size)
    }

    private fun copied() =
        app.getSystemService(ClipboardManager::class.java)
            .primaryClip!!
            .getItemAt(0)
            .text
            .toString()

    @Test
    fun whatAnInstallWillRunIsReadBeforeItAndStartsNothing() = runTest {
        val first = "First gets a runtime from example.test."
        val fake = open {
            agents = setupAgents("missing", unattended = true, preparation = first)
            setupStart = setupRun(action = INSTALL)
        }
        tag("install-command-future7")
            .assertTextEquals("What will run")
            .assertContentDescriptionEquals("What will run: Install Fixture")
            .assertHeightIsAtLeast(48.dp)
        tag("setup-command").assertDoesNotExist()
        tag("setup-preparation").assertDoesNotExist()
        tap("install-command-future7")
        tag("setup-preparation").assertTextEquals(first)
        tag("setup-command").assertTextEquals("fixture install")
        tap("install-copy-future7")
        assertEquals("fixture install", copied())
        tap("install-command-future7")
        tag("setup-command").assertDoesNotExist()
        testScheduler.runCurrent()
        assertTrue(fake.params("agents.setupStart").isEmpty())
        tap("setup-install-future7")
        testScheduler.runCurrent()
        assertEquals(1, fake.params("agents.setupStart").size)
        tag("install-command-future7").assertDoesNotExist()
        tag("install-details-future7").assertExists()
        tag("setup-command").assertDoesNotExist()
    }

    @Test
    fun whatWillRunStaysOpenAsDetailsAndComesBackAfterCancel() = runTest {
        val first = "First gets a runtime from example.test."
        val fake = open {
            agents = setupAgents("missing", unattended = true, preparation = first)
            setupStart = setupRun(action = INSTALL)
        }
        fun isOpen(name: String, other: String) {
            tag("install-$name-future7").assertExists()
            tag("install-$other-future7").assertDoesNotExist()
            tag("setup-preparation").assertTextEquals(first)
            tag("setup-command").assertTextEquals("fixture install")
        }
        tap("install-command-future7")
        val gate = fake.hold("agents.setupStart")
        tap("setup-install-future7")
        testScheduler.runCurrent()
        isOpen("details", "command")
        gate.complete(Unit)
        testScheduler.runCurrent()
        fake.output("download")
        testScheduler.runCurrent()
        isOpen("details", "command")
        tag("setup-output").assertTextEquals("download")
        tap("setup-cancel-future7")
        testScheduler.runCurrent()
        fake.setupChange(setupRun(action = INSTALL, state = "stopped"))
        testScheduler.runCurrent()
        isOpen("command", "details")
        tag("setup-output").assertDoesNotExist()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Not installed")
    }

    @Test
    fun anUpdateShowsItsCommandAndAnUnknownAgentOnlyOnItsPage() = runTest {
        val fake = open {
            agents = setupAgents("outdated", command = "fixture update", unattended = true)
        }
        tag("install-command-future7")
            .assertContentDescriptionEquals("What will run: Update Fixture")
        suspend fun becomes(state: String) {
            fake.agents = setupAgents(state, unattended = true)
            fake.restart()
            testScheduler.runCurrent()
        }
        for (state in listOf("ready", "signed-out", "unknown")) {
            becomes(state)
            tag("install-command-future7").assertDoesNotExist()
        }
        tap("agent-future7")
        tag("setup-install-future7").assertTextEquals("Install")
        tap("install-command-future7")
        tag("setup-command").assertTextEquals("fixture install")
    }

    @Test
    fun aFailedInstallSaysWhyAndTriesAgain() = runTest {
        val fake = open {
            agents = setupAgents("missing", unattended = true)
            setupStart = setupRun(action = INSTALL)
        }
        val reason = "Fixture needs unzip. Install it on this computer, then try again."
        tap("setup-install-future7")
        testScheduler.runCurrent()
        fake.output("no unzip")
        fake.setupChange(setupRun(action = INSTALL, state = "failed", reason = reason))
        testScheduler.runCurrent()
        compose.onNodeWithText(reason).assertExists()
        tag("install-command-future7").assertDoesNotExist()
        tag("setup-output").assertDoesNotExist()
        tap("install-details-future7")
        tag("setup-output").assertTextEquals("no unzip")
        tap("install-copy-future7")
        assertEquals("fixture install\n\nno unzip", copied())
        tap("install-docs-future7")
        assertEquals("https://example.test/docs", shadowOf(app).nextStartedActivity.dataString)
        fake.failNext("agents.setupStart", "session_busy", "Wait for the session.")
        tag("setup-install-future7").assertTextEquals("Try again")
        tap("setup-install-future7")
        testScheduler.runCurrent()
        compose.onNodeWithText("Wait for the session.").assertExists()
        tag("install-details-future7").assertDoesNotExist()
        tag("install-command-future7").assertExists()
        fake.setupStart = setupRun(2, INSTALL)
        tap("setup-install-future7")
        testScheduler.runCurrent()
        compose.onNodeWithText("Wait for the session.").assertDoesNotExist()
        assertEquals(3, fake.params("agents.setupStart").size)
        tag("setup-cancel-future7").assert(namesTheAgent("Cancel the install of "))
        tap("setup-cancel-future7")
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Stopping…")
        fake.setupChange(setupRun(2, INSTALL, "stopped"))
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Not installed")
        tag("setup-install-future7").assertTextEquals("Install")
        tag("install-details-future7").assertDoesNotExist()
    }

    @Test
    fun anAppOpenedLaterShowsWhyAnInstallFailed() = runTest {
        open {
            agents = setupAgents("missing", unattended = true)
            setupRuns =
                listOf(
                    setupRun(action = INSTALL, state = "failed", reason = "No room on the disk.")
                        .changed { put("log", "disk full") }
                )
        }
        compose.onNodeWithText("No room on the disk.").assertExists()
        tap("install-details-future7")
        tag("setup-output").assertTextEquals("disk full")
        tag("setup-install-future7").assertTextEquals("Try again")
    }

    @Test
    fun privateRunLinkOnlyEventRotationSendAndStop() = runTest {
        val fake = open {
            agents = setupAgents("signed-out", provider = true)
            setupStart = setupRun()
        }
        tap("setup-signIn-future7")
        tag("setup-docs").assertDoesNotExist()
        tag("setup-start").assertIsNotEnabled()
        tag("setup-provider").performTextInput("-flag")
        tag("setup-start").assertIsNotEnabled()
        tag("setup-provider").performTextInput("studio")
        tag("setup-command").assertTextEquals("fixture login studio")
        tap("setup-start")
        testScheduler.runCurrent()
        val params = fake.params("agents.setupStart").single()
        assertEquals("studio", params.getValue("provider").jsonPrimitive.content)
        assertEquals("future7", params.getValue("agent").jsonPrimitive.content)
        assertEquals("signIn", params.getValue("action").jsonPrimitive.content)
        fake.output("https://example.test/plain")
        testScheduler.runCurrent()
        tag("setup-link").assertDoesNotExist()
        var writes = 0
        app.getSystemService(ClipboardManager::class.java).addPrimaryClipChangedListener {
            writes++
        }
        val link = "https://example.test/login?q=" + "a".repeat(600)
        fake.output("", link = "https://example.test/old")
        fake.output("", link = link)
        testScheduler.runCurrent()
        assertNull(shadowOf(app).nextStartedActivity)
        compose.onNodeWithText(link).assertExists()
        tap("setup-link")
        val intent = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertTrue(intent.hasCategory(Intent.CATEGORY_BROWSABLE))
        assertEquals(link, intent.dataString)
        fun password() {
            val config = tag("setup-input").fetchSemanticsNode().config
            assertTrue(config.contains(SemanticsProperties.Password))
            assertFalse(config.contains(SemanticsActions.CopyText))
        }
        password()
        tag("setup-input").performTextInput("discard")
        fun rendered(): String {
            val layouts = mutableListOf<TextLayoutResult>()
            tag("setup-input").performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(layouts))
            }
            return layouts.single().layoutInput.text.text
        }
        val mask = rendered()
        assertEquals(7, mask.length)
        assertEquals(1, mask.toSet().size)
        tag("setup-show").performScrollTo().performClick()
        assertTrue(rendered() == "discard")
        password()
        compose.activityRule.scenario.recreate()
        awaitTag("setup-input")
        assertTrue(secure())
        tag("setup-send").assertIsNotEnabled()
        tag("setup-show").assertTextEquals("Show")
        tag("setup-output").assertTextEquals("https://example.test/plain")
        tag("setup-input").performTextInput("a\nb")
        tag("setup-send").assertIsNotEnabled()
        tag("setup-input").performTextInput("fixture")
        tag("setup-send").performScrollTo().performClick()
        testScheduler.runCurrent()
        tag("setup-send").assertIsNotEnabled()
        val line = fake.params("agents.setupInput").single()
        assertEquals(setupId(), line.getValue("run").jsonPrimitive.content)
        assertEquals("fixture", line.getValue("text").jsonPrimitive.content)
        for (key in listOf("up", "down", "enter")) {
            tag("setup-$key").performScrollTo().performClick()
            testScheduler.runCurrent()
            val params = fake.params("agents.setupInput").last()
            assertEquals(setupId(), params.getValue("run").jsonPrimitive.content)
            assertEquals(key, params.getValue("key").jsonPrimitive.content)
            assertFalse("text" in params)
        }
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        awaitTag("setup-dismiss")
        assertEquals(
            FLAG_SECURE,
            ShadowDialog.getLatestDialog().window!!.attributes.flags and FLAG_SECURE,
        )
        tap("setup-dismiss")
        assertTrue(fake.params("agents.setupStop").isEmpty())
        tap("back")
        tap("setup-confirm")
        testScheduler.runCurrent()
        assertEquals(
            setupId(),
            fake.params("agents.setupStop").single().getValue("run").jsonPrimitive.content,
        )
        tag("setup-stop").assertIsNotEnabled()
        fake.setupChange(setupRun(state = "stopped"))
        testScheduler.runCurrent()
        tag("setup-output").assertDoesNotExist()
        tag("setup-link").assertDoesNotExist()
        tag("setup-input").assertDoesNotExist()
        tap("setup-done")
        tag("agents").assertExists()
        assertFalse(secure())
        assertEquals(1, fake.params("agents.setupStart").size)
        assertNull(app.getSystemService(ClipboardManager::class.java).primaryClip)
        assertEquals(0, writes)
    }

    @Test
    fun aGuidedSignInStartsAtOnceAndClosesWhenTheAgentIsReady() = runTest {
        val fake = open {
            agents = setupAgents("signed-out", steps = true)
            setupStart = setupRun()
        }
        val gate = fake.hold("agents.setupStart")
        tap("setup-signIn-future7")
        testScheduler.runCurrent()
        assertEquals(1, fake.params("agents.setupStart").size)
        fake.step(1) { put("code", "ABCD-EFGH") }
        fake.output("Enter ABCD-EFGH", link = "https://example.test/device")
        gate.complete(Unit)
        testScheduler.runCurrent()
        tag("setup-code").assertTextEquals("ABCD-EFGH")
        assertTrue(secure())
        tag("setup-output").assertDoesNotExist()
        tag("setup-line").assertDoesNotExist()
        compose.onNodeWithText("Waiting for you to sign in…").assertExists()
        tap("setup-copy")
        assertEquals(
            "ABCD-EFGH",
            app.getSystemService(ClipboardManager::class.java)
                .primaryClip!!
                .getItemAt(0)
                .text
                .toString(),
        )
        tap("setup-link")
        assertEquals("https://example.test/device", shadowOf(app).nextStartedActivity.dataString)
        fake.step(2) { line("Paste the code", secret = true) }
        testScheduler.runCurrent()
        tag("setup-code").assertDoesNotExist()
        compose.onNodeWithText("Paste the code").assertExists()
        tag("setup-continue").assertIsNotEnabled()
        assertTrue(
            tag("setup-line").fetchSemanticsNode().config.contains(SemanticsProperties.Password)
        )
        tag("setup-line").performTextInput("made-up")
        tap("setup-continue")
        testScheduler.runCurrent()
        val sent = fake.params("agents.setupInput").single()
        assertEquals("made-up", sent.getValue("text").jsonPrimitive.content)
        assertFalse("raw" in sent)
        fake.agents = setupAgents("ready", steps = true)
        fake.setupChange(
            setupRun(state = "succeeded").changed {
                put("exitCode", 0)
                put("check", "ready")
            }
        )
        testScheduler.runCurrent()
        tag("agent-setup").assertDoesNotExist()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Ready")
        assertFalse(secure())
    }

    @Test
    fun choicesEmptyAnswersAndQuestionsItDoesNotKnow() = runTest {
        val fake = open {
            agents = setupAgents("signed-out", steps = true)
            setupStart = setupRun()
        }
        tap("setup-signIn-future7")
        testScheduler.runCurrent()
        fun last() = fake.params("agents.setupInput").last() - "run"
        fake.step(4) {
            putJsonObject("ask") {
                put("kind", "choice")
                put("question", "Select a method")
                putJsonArray("options") {
                    add("Account")
                    add("API key")
                }
            }
        }
        testScheduler.runCurrent()
        tag("setup-choice-1").assertTextEquals("API key")
        tap("setup-choice-1")
        testScheduler.runCurrent()
        assertEquals(mapOf("choice" to JsonPrimitive(1), "step" to JsonPrimitive(4)), last())
        fake.step(5) { line("Domain, or blank", secret = false, optional = true) }
        testScheduler.runCurrent()
        tag("setup-choice-1").assertDoesNotExist()
        tap("setup-continue")
        testScheduler.runCurrent()
        assertEquals(mapOf("key" to JsonPrimitive("enter")), last())
        fake.output("Press the key in the picture")
        fake.step(6) { putJsonObject("ask") { put("kind", "unknown") } }
        testScheduler.runCurrent()
        compose.onNodeWithText("asks for something else", substring = true).assertExists()
        tap("setup-details")
        tag("setup-output").assertTextEquals("Press the key in the picture")
        tap("setup-tab")
        testScheduler.runCurrent()
        assertEquals(mapOf("key" to JsonPrimitive("tab")), last())
        tap("setup-with-enter")
        tag("setup-input").performTextInput("q")
        tap("setup-send")
        testScheduler.runCurrent()
        assertEquals(mapOf("text" to JsonPrimitive("q"), "raw" to JsonPrimitive(true)), last())
    }

    @Test
    fun aGuidedSignInThatFailsSaysWhyAndCancelCloses() = runTest {
        val fake = open {
            agents = setupAgents("signed-out", steps = true)
            setupStart = setupRun()
        }
        tap("setup-signIn-future7")
        testScheduler.runCurrent()
        fake.step(1) { put("problem", "That code was not accepted.") }
        fake.setupChange(setupRun(state = "failed"))
        testScheduler.runCurrent()
        compose.onNodeWithText("Signing in to Fixture did not work.").assertExists()
        compose.onNodeWithText("That code was not accepted.").assertExists()
        fake.setupStart = setupRun(2)
        tap("setup-again")
        testScheduler.runCurrent()
        assertEquals(2, fake.params("agents.setupStart").size)
        tap("setup-stop")
        testScheduler.runCurrent()
        assertEquals(1, fake.params("agents.setupStop").size)
        fake.setupChange(setupRun(2, state = "stopped"))
        testScheduler.runCurrent()
        tag("agent-setup").assertDoesNotExist()
        tag("agents").assertExists()
    }

    private fun provider(id: String, name: String?, account: Boolean, apiKey: Boolean) =
        buildJsonObject {
            put("id", id)
            if (name != null) put("name", name)
            put("account", account)
            put("apiKey", apiKey)
            put("removable", false)
        }

    @Test
    fun addServiceChecksTheAddressAndModelsThenStartsKeySignIn() = runTest {
        val fake = open {
            agents = setupAgents("signed-out", provider = true, steps = true, canAdd = true)
            setupStart = setupRun()
        }
        tap("setup-signIn-future7")
        tap("setup-others")
        testScheduler.runCurrent()
        tap("provider-add")
        tag("service-id").performTextInput("studio")
        tag("service-url").performTextInput("https://user@example.org")
        tag("service-models").performTextInput("one,one")
        tag("service-save").assertIsNotEnabled()
        tag("service-url").performTextReplacement("https://example.org/v1")
        tag("service-save").assertIsNotEnabled()
        tag("service-models").performTextReplacement("one,two")
        fake.setupProviders = listOf(provider("studio", null, account = false, apiKey = true))
        tag("service-save").performScrollTo().performClick()
        repeat(2) { flush() }
        val change = fake.params("agents.setupProviders").last()
        assertEquals(JsonPrimitive("add"), change["action"])
        assertEquals(
            Json.parseToJsonElement(
                """{"id":"studio","baseUrl":"https://example.org/v1","api":"openai-completions","models":["one","two"]}"""
            ),
            change["provider"],
        )
        val login = fake.params("agents.setupStart").single()
        assertEquals(JsonPrimitive(true), login["apiKey"])
        assertEquals(JsonPrimitive("studio"), login["provider"])
    }

    @Test
    fun aProviderIsChosenByAButtonOrFromAListWithASearch() = runTest {
        val fake = open {
            agents = setupAgents("signed-out", provider = true, steps = true)
            setupStart = setupRun()
        }
        fun sent() = fake.params("agents.setupStart").last() - "agent" - "action"
        suspend fun again(n: Int) {
            fake.setupStart = setupRun(n + 1)
            fake.setupChange(setupRun(n, state = "stopped"))
            testScheduler.runCurrent()
            tap("setup-signIn-future7")
        }
        tap("setup-signIn-future7")
        assertTrue(fake.params("agents.setupStart").isEmpty())
        tag("setup-command").assertDoesNotExist()
        tag("setup-provider").assertDoesNotExist()
        tap("setup-provider-acme")
        testScheduler.runCurrent()
        assertEquals(mapOf("provider" to JsonPrimitive("acme")), sent())
        again(1)
        tap("setup-provider-keys")
        testScheduler.runCurrent()
        val key = "apiKey" to JsonPrimitive(true)
        assertEquals(mapOf("provider" to JsonPrimitive("keys"), key), sent())
        again(2)
        fake.setupProviders =
            listOf(
                provider("mistral", "Mistral", account = false, apiKey = true),
                provider("studio", null, account = true, apiKey = true),
                provider("local", null, account = false, apiKey = false),
            )
        fake.failNext("agents.setupProviders", "later", "Not now")
        tap("setup-others")
        testScheduler.runCurrent()
        compose.onNodeWithText("Not now").assertExists()
        tap("providers-again")
        testScheduler.runCurrent()
        tag("provider-add").assertDoesNotExist()
        tag("provider-local").assertDoesNotExist()
        tag("provider-studio").assertExists()
        tag("provider-search").performTextInput("MIST")
        tag("provider-studio").assertDoesNotExist()
        tap("provider-mistral")
        testScheduler.runCurrent()
        assertEquals(mapOf("provider" to JsonPrimitive("mistral"), key), sent())
        again(3)
        tap("setup-others")
        testScheduler.runCurrent()
        tap("provider-studio")
        tap("provider-account")
        testScheduler.runCurrent()
        assertEquals(mapOf("provider" to JsonPrimitive("studio")), sent())
    }

    @Test
    fun readOnlyDevicesAndRetry() = runTest {
        val fake = open {
            agents = setupAgents("missing")
            failNext("agents.setupRuns", "later", "Unavailable")
            setupRuns = listOf(setupRun(action = INSTALL, text = "kept"))
        }
        tag("setup-install-future7").assertIsNotEnabled()
        tap("setup-retry")
        testScheduler.runCurrent()
        tap("setup-watch-future7")
        fake.output(" live")
        testScheduler.runCurrent()
        tag("setup-output").assertTextEquals("kept live")
        tag("setup-input").assertDoesNotExist()
        tag("setup-stop").assertDoesNotExist()
        tap("back")
        fake.setupChange(setupRun(action = INSTALL, state = "failed"))
        fake.setupChange(setupRun(2))
        fake.output("private", 2)
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Signing in on another device")
        compose.onNodeWithText("private").assertDoesNotExist()
        tag("setup-watch-future7").assertDoesNotExist()
    }

    @Test
    fun signInAgainIsOnThePageOfTheAgentAndNotOnAnOlderServer() = runTest {
        val fake = open { agents = setupAgents("ready") }
        tag("setup-signIn-future7").assertDoesNotExist()
        tap("agent-future7")
        tag("setup-signIn-future7").assertTextEquals("Sign in again").performClick()
        tap("setup-cancel")
        tag("agent-page").assertExists()
        fake.failNext("agents.setupRuns", "unknown_method", "Older")
        fake.restart()
        testScheduler.runCurrent()
        tag("setup-signIn-future7").assertDoesNotExist()
        tag("setup-retry").assertDoesNotExist()
    }

    @Test
    fun anInstalledAgentIsSignedInFromItsRow() = runTest {
        val fake = open {
            agents = setupAgents("ready", steps = true, signInUnknown = true)
            setupStart = setupRun()
        }
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Installed")
        tap("agent-future7")
        compose.onNodeWithText("Installed").assertExists()
        compose.onNodeWithText("Check this agent").assertExists()
        compose.onAllNodesWithTag("setup-signIn-future7").assertCountEquals(1)
        tap("back")
        tag("setup-signIn-future7").assertTextEquals("Sign in").performClick()
        testScheduler.runCurrent()
        tag("agent-setup").assertExists()
        fake.agents = setupAgents("ready", steps = true)
        fake.setupChange(
            setupRun(state = "succeeded").changed {
                put("exitCode", 0)
                put("check", "ready")
            }
        )
        testScheduler.runCurrent()
        tag("agent-setup").assertDoesNotExist()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Ready")
        tag("setup-signIn-future7").assertDoesNotExist()
    }

    @Test
    fun anInstallThatLeavesTheSignInUnknownOffersIt() = runTest {
        val fake = open {
            agents = setupAgents("missing")
            setupStart = setupRun(action = INSTALL)
        }
        tap("setup-install-future7")
        testScheduler.runCurrent()
        val gate = fake.hold("agents.list")
        fake.agents = setupAgents("ready", signInUnknown = true)
        fake.setupChange(
            setupRun(action = INSTALL, state = "succeeded").changed { put("check", "ready") }
        )
        testScheduler.runCurrent()
        compose.onNodeWithText("Agent state: Ready").assertDoesNotExist()
        gate.complete(Unit)
        testScheduler.runCurrent()
        compose.onNodeWithText("Agent state: Installed").assertExists()
        tag("setup-again").assertTextEquals("Sign in")
        tap("setup-done")
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Installed")
        tag("setup-signIn-future7").assertExists()
    }

    @Test
    fun documentationOnly() = runTest {
        val fake = open { agents = setupAgents("missing", command = null, sign = false) }
        tag("install-command-future7").assertDoesNotExist()
        tag("setup-install-future7").assertTextEquals("How to install").performClick()
        assertEquals("https://example.test/docs", shadowOf(app).nextStartedActivity.dataString)
        tag("setup-signIn-future7").assertDoesNotExist()
        assertTrue(fake.params("agents.setupStart").isEmpty())
    }

    @Test
    fun anAgentThatCouldNotBeCheckedIsCheckedAgain() = runTest {
        val fake = open { agents = setupAgents("unknown") }
        compose.onNodeWithText("Check this agent").assertExists()
        fake.agents = setupAgents("signed-out")
        tap("agent-check-future7")
        tag("agent-future7").assertExists()
        testScheduler.runCurrent()
        tag("agent-future7").assertContentDescriptionEquals("Fixture, Signed out")
        compose.onNodeWithText("Check this agent").assertDoesNotExist()
    }

    @Test
    fun existingSecureFlagStays() = runTest {
        open()
        compose.runOnUiThread { compose.activity.window.addFlags(FLAG_SECURE) }
        tap("setup-signIn-future7")
        tap("setup-cancel")
        tag("agents").assertExists()
        assertTrue(secure())
    }

    @Test
    fun followUntilScrolledUp() = runTest {
        val fake = open {
            setupRuns = listOf(setupRun(action = INSTALL, text = "line\n".repeat(100)))
        }
        tap("setup-watch-future7")
        fun range() =
            tag("setup-output")
                .fetchSemanticsNode()
                .config[SemanticsProperties.VerticalScrollAxisRange]
        assertTrue(range().maxValue() > 0)
        assertEquals(range().maxValue(), range().value())
        tag("setup-output").performSemanticsAction(SemanticsActions.ScrollBy) {
            assertTrue(it(0f, -200f))
        }
        val held = range().value()
        assertTrue(held < range().maxValue())
        fake.output("line\n".repeat(10))
        testScheduler.runCurrent()
        assertEquals(held, range().value())
    }

    @Test
    fun privateValuesStayOutOfSavedStateAndLogs() = runTest {
        val fake = open {
            agents = setupAgents("signed-out", provider = true)
            setupStart = setupRun()
        }
        val provider = "test-provider-value"
        val line = "test-input-value"
        val output = "test-output-value"
        val link = "https://example.test/secret-query"
        tap("setup-signIn-future7")
        tag("setup-provider").performTextInput(provider)
        tap("setup-start")
        testScheduler.runCurrent()
        fake.output(output, link = link)
        testScheduler.runCurrent()
        tag("setup-input").performTextInput(line)
        val state = Bundle()
        compose.runOnIdle {
            InstrumentationRegistry.getInstrumentation()
                .callActivityOnSaveInstanceState(compose.activity, state)
        }
        state.putString("probe", "positive-control")
        val parcel = Parcel.obtain()
        val bytes =
            try {
                parcel.writeBundle(state)
                parcel.marshall()
            } finally {
                parcel.recycle()
            }
        val saved = bytes.decodeToString() + bytes.toString(Charsets.UTF_16LE)
        assertTrue("positive-control" in saved)
        for (value in listOf(provider, line, output, link)) {
            assertFalse(value in saved)
            assertFalse(ShadowLog.getLogs().any { value in it.msg })
        }
    }

    @Test
    @Config(qualifiers = "w340dp-h240dp")
    fun retryRemainsVisibleWithLongSetupFailure() = runTest {
        val fake = open { failNext("agents.setupRuns", "later", "x".repeat(300)) }
        tag("setup-retry").assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
        testScheduler.runCurrent()
        assertEquals(2, fake.params("agents.setupRuns").size)
        tag("setup-retry").assertDoesNotExist()
    }

    @Test
    fun onlyCurrentLinkOpensAndValidWireLinksKeepConnection() = runTest {
        val fake = open { setupStart = setupRun() }
        tap("setup-signIn-future7")
        tap("setup-start")
        testScheduler.runCurrent()
        fake.output("", link = "https://sso_host.example/login")
        testScheduler.runCurrent()
        val old = tag("setup-link").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        val latest = "https://example.test/?scope=a|b"
        fake.output("", link = latest)
        testScheduler.runCurrent()
        compose.runOnUiThread { assertTrue(old()) }
        assertNull(shadowOf(app).nextStartedActivity)
        tag("setup-link").performScrollTo().performClick()
        assertEquals(latest, shadowOf(app).nextStartedActivity.dataString)
    }

    @Test
    fun awakeOnlyWhileViewingRunningInstall() = runTest {
        val fake = open {
            agents = setupAgents("missing")
            setupStart = setupRun(action = INSTALL)
        }
        fun awake(view: View): Boolean =
            view.keepScreenOn ||
                view is ViewGroup && (0 until view.childCount).any { awake(view.getChildAt(it)) }
        fun checkAwake(expected: Boolean) = compose.runOnIdle {
            assertEquals(expected, awake(compose.activity.window.decorView))
        }
        checkAwake(false)
        tap("setup-install-future7")
        testScheduler.runCurrent()
        checkAwake(true)
        tap("back")
        checkAwake(false)
        tap("setup-watch-future7")
        checkAwake(true)
        fake.setupChange(setupRun(action = INSTALL, state = "succeeded"))
        testScheduler.runCurrent()
        checkAwake(false)
    }

    @Test
    fun browserReturnBeforeAndAfterHiddenLimit() = runTest {
        val scenario = compose.activityRule.scenario
        val address = Address("fixture.example", 22)
        val entry = MachineEntry("fixture", "office", "sam", listOf(address))
        val key = app.offered
        val hosts = app.engine.knownHosts
        hosts.trust(entry.id, address, key)
        val parts =
            ConnectionParts(
                SshClient { _, _, trusts ->
                    check(trusts(key))
                    SshConnectResult.Connected(PanelPeer())
                },
                app.engine.phoneKeys,
                hosts,
                shell.prompts,
                { false },
                {},
                "2.0.0",
            )
        val connections = MachineConnections(backgroundScope, parts)
        connections.update(listOf(entry))
        val connection = checkNotNull(connections.get(entry.id))
        val fake = FakeMachine(backgroundScope, agents = setupAgents("signed-out"))
        fake.connect()
        fake.setupStart = setupRun()
        val link =
            object : MachineLink by fake {
                override val state = connection.state

                override suspend fun callOn(
                    connection: MachineState.Connected,
                    method: String,
                    params: JsonObject,
                ): JsonObject {
                    check(state.value === connection)
                    return fake.call(method, params)
                }
            }
        val sessions =
            MachineSessions(
                link,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        app.sessions = { _, _ -> sessions }
        val application = app
        scenario.moveToState(Lifecycle.State.CREATED)
        VisibilityWatcher(application, connections::appVisible, connections::appHidden).use {
            fun resume() {
                scenario.moveToState(Lifecycle.State.RESUMED)
                compose.waitUntil(10000) {
                    compose.runOnIdle { testScheduler.runCurrent() }
                    val state = connection.state.value
                    check(state !is MachineState.Failed && state !is MachineState.Reconnecting) {
                        state
                    }
                    sessions.connection != null
                }
                testScheduler.runCurrent()
            }
            resume()
            openSavedMachine()
            awaitTag("session-s")
            openSettings("agents")
            awaitTag("agents")
            testScheduler.runCurrent()
            tap("setup-signIn-future7")
            tap("setup-start")
            testScheduler.runCurrent()
            val page = "https://example.test/login"
            fake.output("transient", link = page)
            testScheduler.runCurrent()
            val source = checkNotNull(sessions.connection)
            fun browser() {
                tag("setup-link").performScrollTo().performClick()
                assertEquals(page, shadowOf(application).nextStartedActivity.dataString)
                scenario.moveToState(Lifecycle.State.CREATED)
                testScheduler.runCurrent()
            }
            browser()
            delay(29999)
            resume()
            delay(1)
            testScheduler.runCurrent()
            assertSame(source, sessions.connection)
            tag("setup-output").assertTextEquals("transient")
            tag("setup-input").assertExists()
            browser()
            delay(30000)
            testScheduler.runCurrent()
            assertNull(sessions.connection)
            assertNull(sessions.setups.tail(setupId()))
            fake.setupRuns = listOf(setupRun(state = "stopped"))
            resume()
            assertNotSame(source, sessions.connection)
            assertEquals(SetupState.STOPPED, sessions.setups.view?.run?.state)
            tag("setup-input").assertDoesNotExist()
            tag("setup-link").assertDoesNotExist()
            assertEquals(1, fake.params("agents.setupStart").size)
        }
    }

    @Test
    fun unsupportedHostLosesOnlyItsLink() = runTest {
        val fake = open { setupStart = setupRun() }
        tap("setup-signIn-future7")
        tap("setup-start")
        testScheduler.runCurrent()
        fake.output("", link = "https://example.test/old")
        testScheduler.runCurrent()
        tag("setup-link").assertExists()
        fake.output("still here", link = "https://%65xample.test/login")
        testScheduler.runCurrent()
        tag("setup-output").assertTextEquals("still here")
        tag("setup-link").assertDoesNotExist()
        tag("setup-input").assertExists()
        assertNull(shadowOf(app).nextStartedActivity)
    }
}
