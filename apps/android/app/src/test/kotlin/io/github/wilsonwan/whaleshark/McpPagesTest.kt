package io.github.wilsonwan.whaleshark

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.activity.compose.setContent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMcp
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.net.InetAddress
import java.net.Socket
import java.net.URLDecoder
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class McpPagesTest : ShellFixture() {
    private val servers = ScriptedMcp()

    private suspend fun TestScope.open(
        servers: ScriptedMcp? = this@McpPagesTest.servers,
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s"), FakeMachine.settings()),
            )
        servers?.let { fake.mcpServers(it) }
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        tap("side-sheet-open")
        tap("settings-open")
        tag("settings-list").performScrollToNode(hasTestTag("settings-mcp"))
        tap("settings-mcp")
        flush()
        return fake
    }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun type(field: String, value: String) =
        tag(field).performScrollTo().performTextReplacement(value)

    private fun press(name: String) {
        tag(name).performScrollTo().performClick()
    }

    private fun TestScope.until(met: () -> Boolean) {
        repeat(500) {
            flush()
            if (met()) return
            Thread.sleep(10)
        }
        throw AssertionError("It did not happen.")
    }

    private fun shown(name: String) =
        compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()

    private fun opened(): Intent? = shadowOf(compose.activity).nextStartedActivity

    private fun hasBrowser() {
        val browser = ComponentName("com.example.browser", "com.example.browser.Pages")
        val pages =
            IntentFilter(Intent.ACTION_VIEW).apply {
                addCategory(Intent.CATEGORY_DEFAULT)
                addCategory(Intent.CATEGORY_BROWSABLE)
                addDataScheme("https")
            }
        shadowOf(app.packageManager).apply {
            addActivityIfNotPresent(browser)
            addIntentFilterForActivity(browser, pages)
        }
    }

    private fun FakeMachine.only(method: String) = params(method).single()

    private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content

    private fun signedOut() = servers.has("docs", ScriptedMcp.remote(signIn = true))

    private fun browserReturns(page: Intent, query: String): String {
        val redirect =
            URLDecoder.decode(
                checkNotNull(page.data).getQueryParameter("redirect_uri"),
                Charsets.UTF_8,
            )
        val address = redirect.removePrefix("http://")
        val host = address.substringBefore('/')
        return Socket(InetAddress.getByName("127.0.0.1"), host.substringAfter(':').toInt()).use {
            it.soTimeout = 5000
            it.getOutputStream()
                .write(
                    "GET /${address.substringAfter('/')}?$query HTTP/1.1\r\nHost: $host\r\n\r\n"
                        .toByteArray()
                )
            it.getInputStream().readBytes().decodeToString()
        }
    }

    @Test
    fun aRestoredEditWaitsForItsProgram() = runTest {
        val fake = open()
        val machine = shell.machines.value!!.single()
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme { McpFormPage(machine, listOf(machine), "m0", null) {} }
            }
        }
        flush()
        servers.has("files", ScriptedMcp.program())
        fake.change(servers.entity())
        flush()
        tag("mcp-name").assertTextContains("files")
        tag("mcp-program").assertTextContains("npx")
    }

    @Test
    fun aRenameSendsOnlyTheNameAfterAnOutsideChange() = runTest {
        servers.has("files", ScriptedMcp.program())
        val fake = open()
        tap("mcp-m0")
        tap("mcp-edit")
        type("mcp-name", "papers")
        val other = ScriptedMcp()
        other.has("files", enabled = false)
        fake.change(other.entity())
        flush()
        tap("mcp-save")
        flush()
        assertEquals(setOf("id", "name"), fake.only("mcp.update").keys)
    }

    @Test
    fun aNewFolderProgramShowsItsScopeAndKeyImmediately() = runTest {
        val fake = open()
        val id =
            servers.has(
                "notes",
                ScriptedMcp.program("notes-reader", keys = listOf("NOTES_KEY")),
                enabled = false,
                keysSet = true,
            )
        servers.switch(id, "project", "p", true)
        fake.change(servers.entity())
        flush()
        tag("mcp-$id").assertTextContains("Only in Demo · NOTES_KEY set")
    }

    @Test
    fun aRowSaysWhatItIsAndWhatItNeedsAndSwitchesTheServer() = runTest {
        servers.has("files", ScriptedMcp.program(args = listOf("-y", "files")))
        servers.has("tickets", ScriptedMcp.remote(keys = listOf("Authorization")), enabled = false)
        signedOut()
        val fake = open()
        tag("mcp-m0").assertTextContains("npx -y files").assertTextContains("All folders")
        tag("mcp-solve-m0").assertDoesNotExist()
        tag("mcp-m1").assertTextContains("docs.example.com").assertTextContains("Needs a key")
        tag("mcp-solve-m1").assertContentDescriptionEquals("Add the key: tickets")
        tag("mcp-m2").assertTextContains("Signed out")
        tag("mcp-solve-m2").assertContentDescriptionEquals("Sign in: docs")
        tag("mcp-on-m1")
            .assertContentDescriptionEquals("tickets on for every session")
            .assertIsOff()
            .performClick()
        flush()
        assertTrue(fake.only("mcp.update").getValue("enabled").jsonPrimitive.boolean)
        tag("mcp-on-m1").assertIsOn()
    }

    @Test
    fun signInWaitsForTheRequiredHeader() = runTest {
        servers.has("docs", ScriptedMcp.remote(signIn = true, keys = listOf("Token")))
        open()
        tap("mcp-m0")
        flush()
        text("Signed in").assertDoesNotExist()
        tag("mcp-sign-out").assertDoesNotExist()
        text("Add the key to check sign-in.").assertExists()
        press("mcp-key-Token")
        tag("mcp-key").performTextInput("example-only")
        press("mcp-key-save")
        flush()
        text("Signed in").assertDoesNotExist()
        tag("mcp-sign-out").assertDoesNotExist()
        text("Signed out").assertExists()
        tag("mcp-sign-in").assertExists()
    }

    @Test
    fun anOutsideSignOutDismissesTheConfirmation() = runTest {
        servers.has("docs", ScriptedMcp.remote(signIn = true), signedIn = true)
        val fake = open()
        tap("mcp-m0")
        press("mcp-sign-out")
        tag("mcp-confirm-sign-out").assertExists()
        val other = ScriptedMcp()
        other.has("docs", ScriptedMcp.remote(signIn = true))
        fake.change(other.entity())
        flush()
        tag("mcp-confirm-sign-out").assertDoesNotExist()
        tag("mcp-sign-in").assertExists()
        fake.change(servers.entity())
        flush()
        tag("mcp-confirm-sign-out").assertDoesNotExist()
    }

    @Test
    fun anUnknownSignInStatusOffersNeitherAction() = runTest {
        signedOut()
        val fake = open()
        tap("mcp-m0")
        val entity = servers.entity()
        val data = entity.getValue("data").jsonObject
        val server = data.getValue("servers").jsonArray.single().jsonObject
        val unknown = server.changed { put("status", "unknown") }
        fake.change(
            entity.changed {
                put("data", data.changed { put("servers", JsonArray(listOf(unknown))) })
            }
        )
        flush()
        text("Sign-in status unknown.").assertExists()
        tag("mcp-sign-in").assertDoesNotExist()
        tag("mcp-sign-out").assertDoesNotExist()
    }

    @Test
    fun aRefusedSwitchSaysWhyInItsRow() = runTest {
        servers.has("files")
        val fake = open()
        fake.failNext("mcp.update", "failed", "The disk is full.")
        tap("mcp-on-m0")
        flush()
        text("The disk is full.").assertExists()
        tag("mcp-on-m0").assertIsOn().performClick()
        flush()
        text("The disk is full.").assertDoesNotExist()
        tag("mcp-on-m0").assertIsOff()
    }

    @Test
    fun anEmptyListSaysWhatTheseAreForAndAddsOneWithANameAndAnAddress() = runTest {
        val fake = open()
        text("MCP servers give agents extra tools").assertExists()
        text("A hub can hold MCP servers for all your computers.").assertExists()
        tap("mcp-first")
        tap("mcp-save")
        text("Use 1 to").assertExists()
        assertTrue(fake.params("mcp.add").isEmpty())
        type("mcp-name", "notes")
        type("mcp-url", "https://notes.example.com/mcp")
        press("mcp-more")
        press("mcp-access-open")
        tap("mcp-save")
        flush()
        val sent = fake.only("mcp.add")
        assertEquals("notes", sent.string("name"))
        assertTrue(sent.getValue("enabled").jsonPrimitive.boolean)
        assertEquals(
            "https://notes.example.com/mcp",
            sent.getValue("transport").jsonObject.string("url"),
        )
        tag("mcp-form").assertDoesNotExist()
        text("notes.example.com").assertExists()
        tag("mcp-sign-in-dialog").assertDoesNotExist()
    }

    @Test
    fun aNewServerIsOfferedItsSignInNextAndThePageOpensInTheBrowserWhenAsked() = runTest {
        hasBrowser()
        val fake = open()
        tap("mcp-first")
        type("mcp-name", "docs")
        type("mcp-url", "https://docs.example.com/mcp")
        tap("mcp-save")
        until { shown("mcp-sign-in-open") }
        assertNull(opened())
        tap("mcp-sign-in-open")
        val page = checkNotNull(opened())
        assertEquals("login.example.com", page.data?.host)
        assertEquals("com.example.browser", page.`package`)
        assertEquals(0, page.flags and Intent.FLAG_ACTIVITY_NEW_TASK)
        assertTrue(page.hasExtra("android.support.customtabs.extra.SESSION"))
        text("Whaleshark waits for it for ten minutes.").assertExists()
        assertTrue(
            browserReturns(page, "code=example&state=${servers.state}").startsWith("HTTP/1.1 200")
        )
        until { !shown("mcp-sign-in-dialog") }
        assertEquals(1, fake.params("mcp.signInFinish").size)
        text("Signed out").assertDoesNotExist()
    }

    @Test
    fun theButtonOfARowOpensThePageAtOnceAndCancelEndsIt() = runTest {
        signedOut()
        val fake = open()
        tap("mcp-solve-m0")
        var page: Intent? = null
        until { opened()?.also { page = it } != null }
        assertTrue(page?.selector?.hasCategory(Intent.CATEGORY_APP_BROWSER) == true)
        tap("mcp-sign-in-close")
        flush()
        tag("mcp-sign-in-dialog").assertDoesNotExist()
        assertEquals(1, fake.params("mcp.signInCancel").size)
        tag("mcp-m0").assertTextContains("Signed out")
    }

    @Test
    fun aSignInThatTookTooLongOrLostItsConnectionSaysSo() = runTest {
        signedOut()
        val fake = open()
        tap("mcp-solve-m0")
        until { opened() != null }
        testScheduler.advanceTimeBy(11.minutes)
        flush()
        text("The sign-in took too long").assertExists()
        tap("mcp-sign-in-start")
        until { opened() != null }
        fake.disconnect(MachineState.Idle)
        flush()
        text("was lost, and that stopped the sign-in").assertExists()
    }

    @Test
    fun aClientSecretIsConfirmedWithBothAddressesBeforeThePageOpens() = runTest {
        servers.signInPage = { servers.signIn(it, confirm = true) }
        signedOut()
        open()
        tap("mcp-solve-m0")
        until { shown("mcp-sign-in-confirm") }
        text("https://login.example.com/token").assertExists()
        compose.onNodeWithText("https://login.example.com").assertExists()
        assertNull(opened())
        tap("mcp-sign-in-confirm")
        until { opened() != null }
    }

    @Test
    fun aServerWithoutASignInCanBeUsedAsItIsOrWithAKey() = runTest {
        signedOut()
        val fake = open()
        fake.failNext("mcp.signInStart", "unsupported", "None.")
        tap("mcp-solve-m0")
        until { shown("mcp-use-key") }
        assertNull(opened())
        press("mcp-use-key")
        until { shown("mcp-key") }
        val sent = fake.only("mcp.update").getValue("transport").jsonObject
        assertEquals("none", sent.string("auth"))
        assertEquals("[\"Authorization\"]", sent.getValue("secretHeaders").toString())
    }

    @Test
    fun aSignInOfAnEarlierStartOfTheAppSaysThatItWasStopped() = runTest {
        signedOut()
        val fake = open()
        tap("mcp-solve-m0")
        until { opened() != null }
        val before = thisProcess
        try {
            compose.runOnIdle {
                thisProcess = "another"
                checkNotNull(shell.machines.value?.single()?.sessions).mcp.signIn.cancel()
            }
            compose.activityRule.scenario.recreate()
            flush()
            text("The sign-in was stopped").assertExists()
            tap("mcp-sign-in-start")
            until { fake.params("mcp.signInStart").size == 2 }
        } finally {
            thisProcess = before
        }
    }

    @Test
    fun aKeyIsHiddenSentOnceAndErasedWhenTheAppIsLeft() = runTest {
        servers.has("tickets", ScriptedMcp.remote(keys = listOf("Authorization")))
        val fake = open()
        var sent: String? = null
        fake.inspectSecret = { sent = it.jsonPrimitive.contentOrNull }
        tap("mcp-solve-m0")
        flush()
        assertTrue(compose.activity.window.attributes.flags and FLAG_SECURE != 0)
        tag("mcp-key").assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
        tag("mcp-key-save").assertIsNotEnabled()
        tag("mcp-key").performTextInput("example-only")
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        flush()
        tag("mcp-key-save").assertIsNotEnabled()
        tag("mcp-key").performTextInput("example-only")
        press("mcp-key-save")
        flush()
        assertEquals("Bearer example-only", sent)
        assertEquals("Authorization", fake.only("mcp.setSecret").string("name"))
        tag("mcp-key").assertDoesNotExist()
        tag("mcp-m0").assert(!hasText("Needs a key"))
    }

    @Test
    fun bearerIsPutBeforeAKeyOnlyWhereItIsMissing() {
        assertEquals("Bearer example", withBearer("example", true))
        assertEquals("example", withBearer("example", false))
        assertEquals("Token example", withBearer("Token example", true))
        assertEquals("", withBearer("", true))
    }

    @Test
    @Config(qualifiers = "w320dp-h700dp")
    fun startingAProgramEarlyIsSeparateFromWhichSessionsGetIt() = runTest {
        val fake = open { features = features + "mcp-command-startup" }
        tap("mcp-first")
        tag("mcp-start-with-session").assertDoesNotExist()
        press("mcp-kind-program")
        type("mcp-name", "files")
        type("mcp-program", "watch")
        val startup = tag("mcp-start-with-session")
        startup.performScrollTo().assertIsDisplayed().assertIsOff()
        startup.assertTextContains("Start with every session")
        startup.assertTextContains("when an agent uses a tool", substring = true)
        startup.assertTextContains("file watcher", substring = true)
        press("mcp-more")
        tag("mcp-new-on").assertIsOn()
        press("mcp-new-on")
        startup.assertIsOff()
        press("mcp-start-with-session")
        tag("mcp-new-on").assertIsOff()
        tap("mcp-save")
        flush()
        val sent = fake.only("mcp.add")
        assertFalse(sent.getValue("enabled").jsonPrimitive.boolean)
        val transport = sent.getValue("transport").jsonObject
        assertTrue(transport.getValue("startWithSession").jsonPrimitive.boolean)
    }

    @Test
    fun savingOnlyStartupKeepsTheKeyAndChecksTheOriginalArguments() = runTest {
        val program =
            ScriptedMcp.program(args = listOf("  "), keys = listOf("TOKEN")).changed {
                put("startWithSession", true)
            }
        servers.has("files", program, enabled = false, keysSet = true)
        val fake = open { features = features + "mcp-command-startup" + "mcp-edits" }
        tap("mcp-m0")
        tap("mcp-edit")
        tag("mcp-start-with-session").assertIsOn()
        press("mcp-start-with-session")
        tap("mcp-save")
        flush()
        val sent = fake.only("mcp.update")
        assertEquals(setOf("id", "transport", "ifUnchanged"), sent.keys)
        val guard = sent.getValue("ifUnchanged").jsonObject
        assertEquals(program, guard.getValue("transport"))
        assertEquals(program.changed { put("startWithSession", false) }, sent.getValue("transport"))
        assertTrue(fake.params("mcp.setSecret").isEmpty())
        tag("mcp-key").assertDoesNotExist()
        tap("mcp-edit")
        tag("mcp-start-with-session").assertIsOff()
    }

    @Test
    fun anOlderComputerStillEditsAProgramWithoutAStartupField() = runTest {
        servers.has("files", ScriptedMcp.program())
        val fake = open { features = features + "mcp-edits" }
        tap("mcp-m0")
        tap("mcp-edit")
        tag("mcp-start-with-session").assertDoesNotExist()
        type("mcp-program", "watch")
        tap("mcp-save")
        flush()
        assertFalse("startWithSession" in fake.only("mcp.update").toString())
    }

    @Test
    fun aProgramHasArgumentsAndIsAskedForEachSecretVariable() = runTest {
        val fake = open()
        tap("mcp-first")
        press("mcp-kind-program")
        type("mcp-name", "issues")
        type("mcp-program", "npx")
        type("mcp-args", "-y\nissues server")
        press("mcp-more")
        press("mcp-field-add")
        type("mcp-field-0", "TOKEN")
        press("mcp-secret-0")
        tag("mcp-value-0").assertDoesNotExist()
        tap("mcp-save")
        flush()
        val sent = fake.only("mcp.add").getValue("transport").jsonObject
        assertEquals("""["-y","issues server"]""", sent.getValue("args").toString())
        assertEquals("""["TOKEN"]""", sent.getValue("secretEnv").toString())
        text("as the variable TOKEN").assertExists()
        tag("mcp-bearer").assertDoesNotExist()
        tap("mcp-key-cancel")
        text("Needs a key").assertExists()
    }

    @Test
    fun aProblemInTheClosedPartOpensIt() = runTest {
        servers.has("issues", ScriptedMcp.program(env = mapOf("PLACE" to "here")))
        open()
        tap("mcp-m0")
        tap("mcp-edit")
        type("mcp-field-0", "NOT VALID")
        press("mcp-more")
        tag("mcp-field-0").assertDoesNotExist()
        tap("mcp-save")
        tag("mcp-field-0").assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Error))
    }

    @Test
    fun aRefusedServerStaysInTheForm() = runTest {
        val fake = open()
        fake.failNext("mcp.add", "failed", "The disk is full.")
        tap("mcp-first")
        type("mcp-name", "docs")
        type("mcp-url", "https://docs.example.com/mcp")
        tap("mcp-save")
        flush()
        text("The disk is full.").assertExists()
        compose.activityRule.scenario.recreate()
        flush()
        tag("mcp-name").assertTextContains("docs")
    }

    @Test
    fun oneAgentAndOneProjectCanBeOnOffOrAsUsual() = runTest {
        servers.has("files")
        val fake = open { agents = catalogue(capable("fake"), capable("other", "relayedServers")) }
        tap("mcp-m0")
        flush()
        press("mcp-agent-other")
        tag("mcp-choice-null").assertIsSelected()
        tap("mcp-choice-false")
        flush()
        val sent = fake.only("mcp.setSwitch")
        assertEquals("agent", sent.string("scope"))
        assertFalse(sent.getValue("on").jsonPrimitive.boolean)
        tag("mcp-agent-other").assertTextContains("Off")
        press("mcp-pick-project")
        val project = FakeMachine.project().string("id")
        tap("mcp-pick-$project")
        tap("mcp-choice-true")
        flush()
        tag("mcp-project-$project").performScrollTo().assertTextContains("On").performClick()
        tap("mcp-choice-null")
        flush()
        assertEquals(JsonNull, fake.params("mcp.setSwitch").last()["on"])
        tag("mcp-project-$project").assertDoesNotExist()
    }

    @Test
    fun removeAsksOnceAndSignOutKeepsTheServer() = runTest {
        servers.has("docs", ScriptedMcp.remote(signIn = true), signedIn = true)
        val fake = open()
        tap("mcp-m0")
        press("mcp-sign-out")
        tap("mcp-confirm-sign-out")
        flush()
        text("Signed out").assertExists()
        press("mcp-remove")
        text("Its saved keys").assertExists()
        text("Agents lose access").assertExists()
        text("processes stop").assertExists()
        assertTrue(fake.params("mcp.remove").isEmpty())
        tap("mcp-confirm-remove")
        flush()
        assertEquals("m0", fake.only("mcp.remove").string("id"))
        text("MCP servers give agents extra tools").assertExists()
    }

    private fun found(id: String, name: String) =
        ScriptedMcp.offer(name, ScriptedMcp.remote(keys = listOf("Authorization"))).changed {
            put("id", id)
            put("agent", "fake")
            put("file", "~/.fake/settings.json")
        }

    @Test
    fun serversOfTheAgentsAreChosenAndImported() = runTest {
        servers.has("docs")
        servers.found =
            listOf(
                found("f0", "docs"),
                found("f1", "issues"),
                buildJsonObject {
                    put("agent", "fake")
                    put("file", "~/.fake/other.json")
                    put("reason", "This file is not valid.")
                },
            )
        val fake = open()
        press("mcp-import")
        until { shown("mcp-found-f0") }
        tag("mcp-found-f0").assertIsNotEnabled().assertTextContains("Name already in use")
        text("This file is not valid.").assertExists()
        tag("mcp-import-chosen").assertIsNotEnabled()
        press("mcp-found-f1")
        tap("mcp-import-chosen")
        flush()
        assertEquals("""["f1"]""", fake.only("mcp.importServers").getValue("found").toString())
        tag("mcp-import-page").assertDoesNotExist()
        text("issues").assertExists()
    }

    @Test
    fun aServerThatCouldNotBeImportedSaysWhyInItsRow() = runTest {
        servers.found = listOf(found("f1", "issues"))
        open()
        tap("mcp-import")
        until { shown("mcp-found-f1") }
        servers.found = emptyList()
        press("mcp-found-f1")
        tap("mcp-import-chosen")
        flush()
        tag("mcp-found-f1").assertTextContains("Look again", substring = true)
    }

    @Test
    fun aServerInAProjectsFileFillsTheForm() = runTest {
        servers.files =
            listOf(
                buildJsonObject {
                    put("file", ".mcp.json")
                    putJsonArray("servers") {
                        add(ScriptedMcp.offer("notes", ScriptedMcp.program("notes-server")))
                    }
                }
            )
        val fake = open()
        tap("mcp-import")
        flush()
        press("mcp-from-project")
        press("mcp-project-${FakeMachine.project().string("id")}")
        until { shown("mcp-copy-notes") }
        press("mcp-copy-notes")
        flush()
        tag("mcp-name").assertTextContains("notes")
        tag("mcp-program").assertTextContains("notes-server")
        assertTrue(fake.params("mcp.add").isEmpty())
    }

    @Test
    fun aServerThatIsTooOldSaysSo() = runTest {
        open(servers = null)
        text("is too old to give its agents extra tools").assertExists()
        tag("mcp-first").assertDoesNotExist()
        tag("mcp-add").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w320dp-h700dp")
    fun everythingCanBeReachedOnANarrowPhoneWithLargeText() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        servers.has("tickets", ScriptedMcp.remote(keys = listOf("Authorization")))
        signedOut()
        open()
        assertControls()
        tag("mcp-solve-m1").performScrollTo().assertIsDisplayed()
        press("mcp-m0")
        flush()
        assertControls()
        tag("mcp-remove").performScrollTo().assertIsDisplayed()
        tap("mcp-edit")
        assertControls()
        press("mcp-field-add")
        tag("mcp-secret-1").performScrollTo().assertIsDisplayed()
    }
}
