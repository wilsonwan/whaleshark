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

class CustomAcpTest : ShellFixture() {
    private val method = "agents.acp"

    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    private val installed =
        json(
            """{"agents":[{"id":"acp123","name":"Orchid","state":"signed-out","version":"1.2","message":null,"acp":{"program":{"command":"orchid","args":["--run"],"variables":["MODE"]},"auth":[{"id":"browser","name":"Browser"},{"id":"device","name":"Login with Orchid"}]}}]}"""
        )

    private suspend fun TestScope.open(): FakeMachine {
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
        fun find(view: View): SecretField? =
            when (view) {
                is SecretField -> view
                is ViewGroup ->
                    (0 until view.childCount).firstNotNullOfOrNull { find(view.getChildAt(it)) }
                else -> null
            }
        val field = compose.runOnIdle { checkNotNull(find(compose.activity.window.decorView)) }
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
