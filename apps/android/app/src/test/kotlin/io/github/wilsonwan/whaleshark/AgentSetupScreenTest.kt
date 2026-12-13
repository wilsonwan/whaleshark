package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import android.os.Bundle
import android.os.Parcel
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.protocol.SetupAction.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowLog

class AgentSetupScreenTest : ShellFixture() {
    private suspend fun TestScope.open(prepare: FakeMachine.() -> Unit = {}): FakeMachine {
        val fake = openList()
        testScheduler.runCurrent()
        fake.agents = setupAgents()
        fake.prepare()
        tap("menu-office")
        tap("menu-Agents")
        awaitTag("agents")
        testScheduler.runCurrent()
        return fake
    }

    private fun secure() = compose.activity.window.attributes.flags and FLAG_SECURE != 0

    @Test
    fun reviewCancelDocsInstallBackAndFreshSignIn() = runTest {
        val fake = open {
            agents = setupAgents("outdated", command = "fixture\u200b update")
            setupStart = setupRun(action = INSTALL)
        }
        tag("setup-install-future7").assertTextEquals("Update").assertHeightIsAtLeast(48.dp)
        tag("setup-signIn-future7").assertDoesNotExist()
        tap("setup-install-future7")
        tag("setup-command").assertTextContains("hidden character U+200B", substring = true)
        assertTrue(secure())
        tap("setup-docs")
        val intent = shadowOf(app).nextStartedActivity
        assertEquals("https://example.test/docs", intent.dataString)
        assertTrue(intent.hasCategory(Intent.CATEGORY_BROWSABLE))
        tap("setup-cancel")
        tag("agents").assertExists()
        assertFalse(secure())
        assertTrue(fake.params("agents.setupStart").isEmpty())
        tap("setup-install-future7")
        tap("setup-start")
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
        val link = "https://example.test/login?q=" + "a".repeat(600)
        fake.output("", link = "https://example.test/old")
        fake.output("", link = link)
        testScheduler.runCurrent()
        assertNull(shadowOf(app).nextStartedActivity)
        compose.onNodeWithText(link).assertExists()
        compose.onNodeWithText("30 seconds", substring = true).assertExists()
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
        tap("setup-show")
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
    }

    @Test
    fun readOnlyDevicesAndRetry() = runTest {
        val fake = open {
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
        compose.onNodeWithText("Signing in on another device.").assertExists()
        compose.onNodeWithText("private").assertDoesNotExist()
        tag("setup-watch-future7").assertDoesNotExist()
    }

    @Test
    fun readyMenuAndOlderServer() = runTest {
        val fake = open { agents = setupAgents("ready") }
        tap("setup-menu-future7")
        tag("setup-signIn-future7").assertTextEquals("Sign in again").performClick()
        tap("setup-cancel")
        fake.failNext("agents.setupRuns", "unknown_method", "Older")
        fake.restart()
        testScheduler.runCurrent()
        tag("agent-future7").assertExists()
        tag("setup-menu-future7").assertDoesNotExist()
        tag("setup-retry").assertDoesNotExist()
    }

    @Test
    fun documentationOnly() = runTest {
        val fake = open { agents = setupAgents(command = null, sign = false) }
        tag("setup-install-future7").assertTextEquals("How to install Fixture").performClick()
        assertEquals("https://example.test/docs", shadowOf(app).nextStartedActivity.dataString)
        tag("setup-signIn-future7").assertDoesNotExist()
        assertTrue(fake.params("agents.setupStart").isEmpty())
    }

    @Test
    fun noBrowserAndExistingSecureFlag() = runTest {
        open()
        compose.runOnUiThread { compose.activity.window.addFlags(FLAG_SECURE) }
        tap("setup-install-future7")
        shadowOf(app).checkActivities(true)
        try {
            tap("setup-docs")
            compose.onNodeWithText("No browser is available.").assertExists()
        } finally {
            shadowOf(app).checkActivities(false)
        }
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
}
