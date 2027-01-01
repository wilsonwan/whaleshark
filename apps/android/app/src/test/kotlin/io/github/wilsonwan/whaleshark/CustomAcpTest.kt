package io.github.wilsonwan.whaleshark

import android.view.View
import android.view.ViewGroup
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import android.view.inputmethod.EditorInfo
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class CustomAcpTest : ComputersFixture() {
    private val method = "agents.acp"

    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    private val installed =
        json(
            """{"agents":[{"id":"acp123","name":"Orchid","state":"signed-out","version":"1.2","message":null,"acp":{"program":{"command":"orchid","args":["--run"],"variables":["MODE"]},"auth":[{"id":"browser","name":"Browser"},{"id":"device","name":"Login with Orchid"}]}}]}"""
        )

    private suspend fun TestScope.open(
        downloads: Boolean = false,
        offers: Boolean = false,
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s"),
                    FakeMachine.settings("agentPreferences" to buildJsonObject {}),
                ),
            )
        fake.features += "custom-acp"
        if (downloads) fake.features += "acp-downloads"
        if (offers) fake.features += "acp-offers"
        fake.answers(method) { params ->
            if (params["action"] == JsonPrimitive("registry"))
                json(
                    """{"entries":[{"key":"orchid","name":"Orchid","description":"Work with code and tests","command":"npx","args":["-y","orchid@2","two words"],"version":"2.0","defaults":{"MODE":"quiet"},"missing":false${if(fake.agents==installed) ""","update":"acp123"""" else ""}},{"key":"fern","name":"Fern","description":"Review a change","command":"uvx","args":[],"version":"1.0","missing":true}],"cached":false}"""
                )
            else {
                fake.agents =
                    if (params["action"] == JsonPrimitive("remove")) json("""{"agents":[]}""")
                    else installed
                json("""{"id":"acp123"}""")
            }
        }
        openList(fake)
        flush()
        openSettings("agents")
        flush()
        return fake
    }

    @Test
    fun missingFieldsAndExcessArgumentsHaveSeparateMessages() = runTest {
        val fake = open()
        tap("add-agent")
        flush()
        tap("acp-own")
        tag("acp-args").performTextInput("x\n".repeat(64))
        tag("acp-review").performScrollTo().performClick()
        compose.onNodeWithText("Enter a name", substring = true).assertExists()
        compose.onNodeWithText("Enter a program name", substring = true).assertExists()
        compose.onNodeWithText("64 arguments", substring = true).assertExists()
        assertEquals(1, fake.params(method).size)
    }

    private val registry =
        json(
            """{"entries":[{"key":"blue-flower","name":"Orchid","version":"1.2.3","description":"Writes tests","command":"./orchid","args":["two words"],"missing":false,"download":{"bytes":321},"defaults":{"TOKEN":"not-shown","MODE":"quiet"},"docs":"https://example.org/docs","source":"https://example.org/src"}],"cached":false}"""
        )

    @Test
    fun aLostDownloadStaysVisibleUntilRetryWithoutChangingComputers() = runTest {
        val machines =
            computers("desk" to emptyList(), "office" to emptyList()) {
                features += "custom-acp"
                features += "acp-downloads"
                answers(method) { registry }
            }
        val office = machines.getValue("office")
        openSettings("agents")
        settle()
        press("add-agent")
        press("acp-computer-office")
        tag("acp-search").performTextInput("flower")
        press("acp-blue-flower")
        val gate = office.stall(method)
        tag("acp-confirm").performScrollTo().performClick()
        settle()
        compose.onNodeWithText("Downloading…").assertExists()
        office.drop()
        settle()
        val lost = compose.onNodeWithText("Connection lost. Check the list before trying again.")
        lost.assertIsDisplayed()
        compose.onNodeWithText("Reconnect to office to add an agent.").assertExists()
        tag("acp-cancel").assertDoesNotExist()
        office.connect()
        gate.complete(Unit)
        settle()
        lost.assertIsDisplayed()
        tag("acp-search").assertTextContains("flower")
        tag("acp-computer-office").assertIsSelected()
        tag("acp-confirm").assertDoesNotExist()
        fun downloads() = office.params(method).filter { it["action"] == JsonPrimitive("download") }
        val first = downloads().single()
        val desk = machines.getValue("desk")
        assertTrue(desk.params(method).all { it["action"] == JsonPrimitive("registry") })
        press("acp-blue-flower")
        val retry = office.hold(method)
        office.failNext(method, "invalid_params", "Download cancelled.")
        tag("acp-confirm").performScrollTo().performClick()
        settle()
        lost.assertDoesNotExist()
        compose.onNodeWithText("Downloading…").assertExists()
        assertEquals(2, downloads().size)
        assertNotEquals(first["requestId"], downloads().last()["requestId"])
        retry.complete(Unit)
        settle()
        compose.onNodeWithText("Download cancelled.").assertExists()
    }

    @Test
    fun reviewCancelRetryAndSwitchTheInstalledProgram() = runTest {
        val fake = open(downloads = true)
        fake.answers(method) { params ->
            when (params["action"]) {
                JsonPrimitive("registry") -> registry
                JsonPrimitive("cancelDownload") -> json("{}")
                else -> {
                    val local = params["program"] is JsonObject
                    fake.agents =
                        json(
                            """{"agents":[{"id":"acp123","name":"Orchid","state":"ready","version":"1.2.3","message":null,"acp":{"auth":[],"registry":{"key":"blue-flower","version":"1.2.3","overridden":$local}}}]}"""
                        )
                    json("""{"id":"acp123"}""")
                }
            }
        }
        tap("add-agent")
        flush()
        tag("acp-search").performTextInput("none")
        compose.onNodeWithText("Shorten or clear your search.").assertExists()
        tag("acp-search").performTextReplacement("FlOWer")
        compose.onNodeWithText("1 match").assertExists()
        tap("acp-blue-flower")
        compose.onNodeWithText("321 bytes").assertExists()
        compose.onNodeWithText("Version 1.2.3").assertExists()
        compose.onNodeWithText("./orchid \"two words\"").assertExists()
        compose.onNodeWithText("not-shown", substring = true).assertDoesNotExist()
        tap("back")
        tag("acp-search").assertTextContains("FlOWer")
        tap("acp-blue-flower")
        assertEquals(1, fake.params(method).size)
        val gate = fake.hold(method)
        fake.failNext(method, "invalid_params", "Download cancelled.")
        tag("acp-confirm").performScrollTo().performClick()
        flush()
        val download = fake.params(method).last()
        val request = download.getValue("requestId").jsonPrimitive.content
        assertEquals(
            json(
                """{"action":"download","key":"blue-flower","version":"1.2.3","requestId":"$request"}"""
            ),
            download,
        )
        tag("acp-confirm").assertIsNotEnabled()
        compose.onNodeWithText("Downloading…").assertExists()
        compose.activityRule.scenario.recreate()
        settle()
        compose.onNodeWithText("Downloading…").assertExists()
        tag("acp-cancel").assertIsEnabled()
        tag("acp-confirm").assertIsNotEnabled()
        fake.emit(Event("agents.setupOutput", json("""{"run":"$request","text":"Checking…"}""")))
        flush()
        compose.onNodeWithText("Checking…").assertExists()
        tag("acp-cancel").performScrollTo().performClick()
        flush()
        assertEquals(
            json("""{"action":"cancelDownload","requestId":"$request"}"""),
            fake.params(method).last(),
        )
        gate.complete(Unit)
        flush()
        compose.onNodeWithText("Download cancelled.").assertExists()
        val retry = fake.hold(method)
        tag("acp-confirm").performScrollTo().performClick()
        flush()
        compose.activityRule.scenario.recreate()
        settle()
        tag("acp-cancel").assertIsEnabled()
        retry.complete(Unit)
        settle()
        tag("agent-page").assertExists()
        val attempts = fake.params(method).filter { it["action"] == JsonPrimitive("download") }
        assertEquals(2, attempts.size)
        assertNotEquals(download, attempts.last())
        fun press(tagName: String) {
            tag(tagName).performScrollTo().performClick()
            flush()
        }
        press("acp-local")
        press("acp-save-program")
        compose.onNodeWithText("Enter a program name", substring = true).assertExists()
        tag("acp-command").performScrollTo().performTextInput("/opt/orchid")
        tag("acp-args").performScrollTo().performTextInput("two words\n\"literal\"")
        press("acp-save-program")
        fun switch() = fake.params(method).last { it["action"] == JsonPrimitive("setProgram") }
        assertEquals(
            json(
                """{"action":"setProgram","id":"acp123","program":{"command":"/opt/orchid","args":["two words","\"literal\""]}}"""
            ),
            switch(),
        )
        compose.onNodeWithText("Local command", substring = true).assertExists()
        press("acp-restore")
        assertEquals(json("""{"action":"setProgram","id":"acp123","program":null}"""), switch())
        compose.onNodeWithText("Registry program", substring = true).assertExists()
    }

    private suspend fun TestScope.reviewUpdate(): FakeMachine {
        val fake = open(downloads = true)
        fake.agents = installed
        fake.answers(method) { params ->
            if (params["action"] == JsonPrimitive("registry"))
                json(
                    """{"entries":[{"key":"orchid","name":"Orchid","version":"2.0","description":"","command":"./orchid","args":[],"missing":false,"download":{"bytes":321},"update":"acp123"}],"cached":false}"""
                )
            else json("""{"id":"acp123"}""")
        }
        press("agents-refresh")
        press("agent-acp123")
        press("acp-update")
        return fake
    }

    @Test
    fun anUpdateHoldsTheConnectionAndReportsADropOnTheAgentsPage() = runTest {
        val fake = reviewUpdate()
        var held = 0
        shell.machines.value!!.single().sessions!!.acp.keepOpen = {
            held++
            { held-- }
        }
        val gate = fake.stall(method)
        press("acp-confirm")
        assertEquals(1, held)
        fake.drop()
        settle()
        assertEquals(0, held)
        val lost = compose.onNodeWithText("Connection lost. Check the list before trying again.")
        lost.assertIsDisplayed()
        gate.complete(Unit)
        fake.connect()
        settle()
        tag("agent-page").assertExists()
        lost.assertExists()
        assertEquals(1, fake.params(method).count { it["action"] == JsonPrimitive("download") })
    }

    @Test
    fun anUpdateKeepsItsReviewAcrossRecreation() = runTest {
        val fake = reviewUpdate()
        val gate = fake.hold(method)
        press("acp-confirm")
        compose.activityRule.scenario.recreate()
        settle()
        compose.onNodeWithText("Downloading…").assertExists()
        tag("acp-cancel").assertIsEnabled()
        gate.complete(Unit)
        settle()
        tag("agent-page").assertExists()
        val download = fake.params(method).single { it["action"] == JsonPrimitive("download") }
        assertEquals(JsonPrimitive("acp123"), download["update"])
    }

    @Test
    fun privateTerminalAcceptsAnAnswer() = runTest {
        val fake = open(offers = true)
        fake.agents = installed
        fake.setupStart = setupRun(agent = "acp123")
        fake.answers("agents.acpOffers") {
            json(
                """{"commands":[],"known":false,"options":[],"auth":[{"id":"term","name":"Account","kind":"terminal"}]}"""
            )
        }
        tap("agents-refresh")
        flush()
        tap("agent-acp123")
        flush()
        tap("acp-sign-0")
        tap("acp-confirm-sign")
        flush()
        assertEquals(JsonPrimitive("term"), fake.params("agents.setupStart").single()["acpMethod"])
        fake.output("Account code?")
        flush()
        tag("setup-output").assertTextContains("Account code?", substring = true)
        tag("setup-input").performTextInput("1234")
        tap("setup-send")
        flush()
        assertEquals(JsonPrimitive("1234"), fake.params("agents.setupInput").single()["text"])
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun reopeningDuringInstallWaitsForTheNewRegistry() = runTest {
        val fake = open()
        tap("add-agent")
        flush()
        tap("acp-orchid")
        val gate = fake.hold(method)
        tap("acp-confirm")
        flush()
        tap("add-agent")
        flush()
        val pending = fake.params(method).size
        fake.answers(method) { json("""{"entries":[],"cached":false}""") }
        gate.complete(Unit)
        flush()
        assertEquals(2, pending)
        assertEquals(3, fake.params(method).size)
        assertEquals(json("""{"action":"registry"}"""), fake.params(method).last())
        tag("acp-orchid").assertDoesNotExist()
    }

    @Test
    fun aLateInstallReadsTheRegistryAgain() = runTest {
        val fake = open()
        tap("add-agent")
        flush()
        val reads = fake.params(method).size
        fake.agents =
            catalogue(
                agentEntry("acp123").changed { putJsonObject("acp") { putJsonArray("auth") {} } }
            )
        fake.emit(Event("agents.modelsChanged", buildJsonObject { put("agent", "acp123") }))
        flush()
        assertEquals(reads + 1, fake.params(method).size)
        assertEquals(json("""{"action":"registry"}"""), fake.params(method).last())
    }

    @Test
    fun ownCommandsCheckWithoutTheRegistry() = runTest {
        val fake = open()
        for (state in listOf("ready", "signed-out")) {
            fake.agents =
                catalogue(
                    agentEntry("acp123", state).changed {
                        putJsonObject("acp") {
                            putJsonArray("auth") {
                                add(json("""{"id":"login","name":"Browser"}"""))
                            }
                        }
                    }
                )
            tap("agents-refresh")
            flush()
            tap("agent-acp123")
            flush()
            if (state == "ready") tag("acp-sign-0").assertDoesNotExist()
            tag("acp-check").assertExists()
            val checks = fake.params("agents.models").size
            assertTrue(fake.params(method).isEmpty())
            tap("acp-check")
            flush()
            assertEquals(checks + 1, fake.params("agents.models").size)
            assertEquals(
                json("""{"agent":"acp123","refresh":"now"}"""),
                fake.params("agents.models").last(),
            )
            assertTrue(fake.params(method).isEmpty())
            tap("back")
            flush()
        }
    }

    @Test
    fun registryReviewAndManagement() = runTest {
        val fake = open()
        tap("add-agent")
        flush()
        tag("acp-fern").assertIsNotEnabled()
        tag("acp-search").performTextInput("code")
        tag("acp-fern").assertDoesNotExist()
        tap("acp-orchid")
        compose.onNodeWithText("office", substring = true).assertExists()
        compose.onNodeWithText("""npx -y orchid@2 "two words"""").assertExists()
        compose.onNodeWithText("MODE=quiet").assertExists()
        assertEquals(listOf(json("""{"action":"registry"}""")), fake.params(method))
        val gate = fake.hold(method)
        tap("acp-confirm")
        flush()
        tap("back")
        gate.complete(Unit)
        flush()
        openSettings("agents")
        flush()
        assertEquals(
            json(
                """{"action":"install","key":"orchid","version":"2.0","command":"npx","args":["-y","orchid@2","two words"],"defaults":{"MODE":"quiet"}}"""
            ),
            fake.params(method).last(),
        )
        tap("agent-acp123")
        flush()
        compose.onNodeWithText("orchid --run").assertExists()
        compose.onNodeWithText("MODE").assertExists()
        tag("acp-sign-0").assertTextEquals("Sign in with Browser")
        tap("acp-check")
        flush()
        assertEquals(
            json("""{"agent":"acp123","refresh":"now"}"""),
            fake.params("agents.models").last(),
        )
        fun lastSignIn() = fake.params(method).last { it["action"] == JsonPrimitive("signIn") }
        fake.failNext(method, "invalid_params", "Sign-in failed.")
        tag("acp-sign-1").assertTextEquals("Login with Orchid")
        tap("acp-sign-1")
        flush()
        assertEquals(
            json("""{"action":"signIn","id":"acp123","method":"device"}"""),
            lastSignIn(),
        )
        compose.onNodeWithText("Sign-in failed.").assertExists()
        tap("acp-sign-0")
        flush()
        assertEquals(JsonPrimitive("browser"), lastSignIn()["method"])
        compose.onNodeWithText("Sign-in failed.").assertDoesNotExist()
        tap("acp-update")
        compose.onNodeWithText("""npx -y orchid@2 "two words"""").assertExists()
        compose.onNodeWithText("MODE=quiet").assertExists()
        compose.onNodeWithText("It runs as you on office.", substring = true).assertExists()
        tap("back")
        flush()
        tag("agent-page").assertExists()
        assertEquals(1, fake.params(method).count { it["action"] == JsonPrimitive("install") })
        tap("acp-update")
        val update = fake.hold(method)
        val beforeConfirm = fake.params(method).size
        tap("acp-confirm")
        flush()
        tag("agent-page").assertExists()
        val duringUpdate = fake.params(method).drop(beforeConfirm)
        update.complete(Unit)
        flush()
        assertEquals(
            listOf(JsonObject(fake.params(method)[1] + ("update" to JsonPrimitive("acp123")))),
            duringUpdate,
        )
        assertEquals(
            listOf(json("""{"action":"registry"}""")),
            fake.params(method).drop(beforeConfirm + 1),
        )
        tap("acp-remove")
        compose
            .onNodeWithText("Its program and your conversations stay.", substring = true)
            .assertTextContains("its variables and your settings", substring = true)
            .assertTextContains("You can add it again.", substring = true)
        tap("confirm")
        flush()
        assertEquals(json("""{"action":"remove","id":"acp123"}"""), fake.params(method).last())
        tag("agent-acp123").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-mdpi", fontScale = 2f)
    fun largeTextLeavesTheReviewAndCancelWithinReach() = runTest {
        val fake = open()
        tap("add-agent")
        flush()
        tag("acp-orchid").performScrollTo().performClick()
        tag("acp-confirm").performScrollTo().assertIsDisplayed().assertHasClickAction()
        tap("back")
        flush()
        tag("acp-own").performScrollTo().assertIsDisplayed()
        assertEquals(listOf(json("""{"action":"registry"}""")), fake.params(method))
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-mdpi")
    fun duplicateVariableErrorIsVisibleAtContinue() = runTest {
        val fake = open()
        tap("add-agent")
        flush()
        tap("acp-own")
        tag("acp-name").performTextInput("Orchid")
        tag("acp-command").performScrollTo().performTextInput("orchid")
        tag("acp-review").performScrollTo().performClick()
        fake.failNext(method, "invalid_params", "Check the command.")
        tag("acp-confirm").performScrollTo().performClick()
        flush()
        val failure = compose.onNodeWithText("Check the command.")
        failure.assertIsDisplayed()
        repeat(3) {
            tag("acp-variable").performScrollTo().performClick()
            tag("acp-key-$it").performScrollTo().performTextInput("TOKEN")
        }
        tag("acp-review").performScrollTo().performClick()
        failure.assertDoesNotExist()
        compose
            .onNodeWithText("Use a different name for each variable", substring = true)
            .assertIsDisplayed()
    }

    @Test
    fun customCommandSurvivesRecreation() = runTest {
        val machines =
            computers("laptop" to emptyList(), "office" to emptyList()) {
                features += "custom-acp"
                answers(method) { json("""{"entries":[],"cached":false}""") }
            }
        openSettings("agents")
        settle()
        press("add-agent")
        press("acp-computer-office")
        press("acp-own")
        tag("acp-name").performTextInput("Orchid")
        tag("acp-command").performScrollTo().performTextInput("orchid")
        tag("acp-args").performScrollTo().performTextInput("--file\ntwo words")
        press("acp-variable")
        tag("acp-key-0").performScrollTo().performTextInput("TOKEN")
        val original = secretField()
        compose.runOnIdle { original.text.append("first-value") }
        compose.activityRule.scenario.recreate()
        settle()
        compose.onNodeWithText("office").assertExists()
        tag("acp-name").assertTextContains("Orchid")
        tag("acp-command").assertTextContains("orchid")
        tag("acp-args").assertTextContains("--file\ntwo words")
        tag("acp-key-0").assertTextContains("TOKEN")
        val field = secretField()
        compose.runOnIdle {
            assertTrue(original.text.isEmpty())
            assertTrue(field.text.isEmpty())
            field.text.append("abcd=123")
        }
        tag("acp-review").performScrollTo().performClick()
        tag("acp-confirm").assertIsEnabled()
        val office = machines.getValue("office")
        office.drop()
        settle()
        tag("acp-confirm").assertIsNotEnabled()
        compose.activityRule.scenario.recreate()
        settle()
        office.connect()
        settle()
        compose.onNodeWithText("Add Orchid? It runs as you on office.").assertExists()
        compose.onNodeWithText("""orchid --file "two words"""").assertExists()
        compose.onNodeWithText("TOKEN").assertExists()
        compose.runOnIdle { assertTrue(field.text.isEmpty()) }
        tag("acp-confirm").assertDoesNotExist()
        press("acp-reenter")
        tag("acp-key-0").assertTextContains("TOKEN")
        val restored = secretField()
        compose.runOnIdle { assertTrue(restored.text.isEmpty()) }
        compose.runOnIdle { restored.text.append("new-value") }
        tag("acp-review").performScrollTo().performClick()
        tag("acp-confirm").assertIsEnabled()
        for (fake in machines.values) assertTrue(
            fake.params(method).all { it["action"] == JsonPrimitive("registry") }
        )
    }

    private fun secretField(): SecretField {
        fun find(view: View): SecretField? =
            when (view) {
                is SecretField -> view
                is ViewGroup ->
                    (0 until view.childCount).firstNotNullOfOrNull { find(view.getChildAt(it)) }
                else -> null
            }
        return compose.runOnIdle { checkNotNull(find(compose.activity.window.decorView)) }
    }

    private fun TestScope.reviewCommand(fake: FakeMachine): SecretField {
        tap("add-agent")
        flush()
        tap("acp-own")
        fun type(field: String, value: String) {
            tag("acp-$field").performScrollTo().performTextInput(value)
        }
        type("name", "Orchid")
        type("command", "orchid")
        type("args", "--file\ntwo words")
        tap("acp-variable")
        type("key-0", "TOKEN")
        val field = secretField()
        compose.runOnIdle {
            assertTrue(field.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0)
            assertFalse(field.isSaveEnabled)
            field.text.append("abcd=123")
        }
        assertTrue(compose.activity.window.attributes.flags and FLAG_SECURE != 0)
        tag("acp-review").performScrollTo().performClick()
        compose.onNodeWithText("TOKEN").assertExists()
        compose.onNodeWithText("abcd=123", substring = true).assertDoesNotExist()
        compose.onNodeWithText("""orchid --file "two words"""").assertExists()
        assertEquals(1, fake.params(method).size)
        return field
    }

    @Test fun unfinishedCommandSurvivesDisconnect() = commandReconnect(false)

    @Test fun unfinishedCommandStaysOnItsComputer() = commandReconnect(true)

    private fun commandReconnect(another: Boolean) = runTest {
        val entities = listOf(FakeMachine.project(), FakeMachine.session("s"))
        val machines =
            computers(
                "desk" to entities,
                "office" to entities,
                off = if (another) emptySet() else setOf("office"),
            ) {
                features += "custom-acp"
                answers(method) { json("""{"entries":[],"cached":false}""") }
            }
        val fake = machines.getValue("desk")
        openSettings("agents")
        flush()
        val field = reviewCommand(fake)
        tap("back")
        fake.drop()
        flush()
        tag("acp-review").assertIsNotEnabled()
        fake.connect()
        flush()
        tag("acp-name").assertTextContains("Orchid")
        tag("acp-command").assertTextContains("orchid")
        tag("acp-args").assertTextContains("--file\ntwo words")
        tag("acp-key-0").assertTextContains("TOKEN")
        compose.runOnIdle { assertEquals("abcd=123", field.text.toString()) }
        tag("acp-review").performScrollTo().performClick()
        compose.onNodeWithText("It runs as you on desk.", substring = true).assertExists()
        fake.drop()
        flush()
        tag("acp-confirm").assertIsNotEnabled()
        fake.connect()
        flush()
        tag("acp-confirm").assertIsEnabled()
        tap("back")
        tap("back")
        compose.runOnIdle { assertTrue(field.text.isEmpty()) }
    }

    @Test
    fun failedCommandKeepsFieldsUntilSuccess() = runTest {
        val fake = open()
        val field = reviewCommand(fake)
        val gate = fake.hold(method)
        fake.failNext(method, "invalid_params", "Rejected abcd=123.")
        tap("acp-confirm")
        flush()
        tag("acp-confirm").assertIsNotEnabled()
        compose.runOnIdle { assertTrue(field.text.isNotEmpty()) }
        gate.complete(Unit)
        flush()
        compose
            .onNodeWithText("Could not add the agent. Check the command and variables.")
            .assertIsDisplayed()
        compose.onNodeWithText("abcd=123", substring = true).assertDoesNotExist()
        tag("acp-command").assertTextContains("orchid")
        tag("acp-command").performTextReplacement("orchid2")
        tag("acp-review").performScrollTo().performClick()
        tap("acp-confirm")
        flush()
        tag("agent-acp123").assertExists()
        assertEquals(1, fake.params(method).count { it["action"] == JsonPrimitive("registry") })
        assertEquals(
            json(
                """{"action":"add","name":"Orchid","command":"orchid2","args":["--file","two words"],"env":{"TOKEN":"abcd=123"}}"""
            ),
            fake.params(method).last(),
        )
        compose.runOnIdle { assertTrue(field.text.isEmpty()) }
    }

    @Test
    fun ownCommandLosesItsReplyWithoutSendingTwice() = runTest {
        val fake = open()
        val field = reviewCommand(fake)
        val gate = fake.hold(method)
        tap("acp-confirm")
        flush()
        fake.drop()
        flush()
        compose.runOnIdle { assertTrue(field.text.isEmpty()) }
        fake.connect()
        gate.complete(Unit)
        flush()
        assertEquals(
            json(
                """{"action":"add","name":"Orchid","command":"orchid","args":["--file","two words"],"env":{"TOKEN":"abcd=123"}}"""
            ),
            fake.params(method).drop(1).single(),
        )
        tag("agent-acp123").assertExists()
        tag("acp-result").assertExists()
    }
}
