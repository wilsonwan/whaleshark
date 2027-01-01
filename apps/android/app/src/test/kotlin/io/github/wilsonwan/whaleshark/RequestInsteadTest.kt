package io.github.wilsonwan.whaleshark

import android.Manifest
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class RequestInsteadTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private val mic = TestMicrophone()

    private fun FakeMachine.answers() =
        params("sessions.answer").map { it.getValue("answer").jsonObject }

    private suspend fun TestScope.ask(
        vararg features: String = arrayOf(SAY_INSTEAD),
        change: JsonObjectBuilder.() -> Unit = {},
    ): FakeMachine {
        val machine =
            open(0) {
                drop()
                this.features = features.toList()
                connect()
            }
        sessions.microphone = mic
        val item = example(371)
        machine.publish(
            "s",
            item.changed {
                put("request", "ask")
                put("details", item.getValue("details").jsonObject.changed(change))
            },
        )
        machine.change(
            FakeMachine.session("s").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("id", "ask")
                    put("kind", "approval")
                    put("at", 1)
                    put("seq", 371)
                }
            }
        )
        settle()
        return machine
    }

    private val whole = buildJsonObject {
        put("kind", "approval")
        put("choice", "deny")
        put("instead", "Use the validator we already have")
    }

    @Test
    fun theLineSetsHowFarTheYesReachesAndTheButtonSaysIt() = runTest {
        val machine = ask()
        tag("request").assertIsDisplayed()
        text("Install the package zod?").assertExists()
        text("pnpm add zod").assertExists()
        val allow = tag("choice-0").assertTextContains("Allow")
        tag("choice-1").assertDoesNotExist()
        tag("reach")
            .assertContentDescriptionEquals("How far this reaches")
            .assert(hasStateDescription("Only this time"))
            .performClick()
        settle()
        tag("reach-0").assertIsSelected()
        tag("reach-3").assertTextContains("Always: In this folder").performClick()
        settle()
        allow.assertDoesNotExist()
        tag("reach").assert(hasStateDescription("Always: In this folder"))
        assertTrue(machine.answers().isEmpty())
        tag("choice-3").assertTextContains("Always allow").performClick()
        settle()
        assertEquals("allow-always", machine.answers().single()["choice"]!!.jsonPrimitive.content)
    }

    @Test
    fun aSessionRuleAndTheExactToolInputAreVisibleBeforeSendingOnlyTheChoice() = runTest {
        val input = """{"title":"Fix","fields":{"number":"2","assigned":false}}"""
        val words = "create from tickets with these exact inputs"
        val scope = "For the rest of this session: $words"
        val machine = ask {
            put("title", "Use create from tickets?")
            put("asks", "Use this tool?")
            putJsonObject("subject") {
                put("kind", "tool")
                put("name", "tickets.create")
                put("input", input)
            }
            putJsonArray("choices") {
                addJsonObject {
                    put("id", "allow-session")
                    put("label", "Allow $words for this session")
                    put("allows", true)
                    put("reach", "session")
                    put("words", words)
                }
                addJsonObject {
                    put("id", "allow-once")
                    put("label", "Allow once")
                    put("allows", true)
                    put("reach", "once")
                }
                addJsonObject {
                    put("id", "deny")
                    put("label", "Deny")
                    put("allows", false)
                }
            }
        }
        text(input).assertExists()
        tag("reach").assert(hasStateDescription("Only this time")).performClick()
        settle()
        tag("reach-1").assertTextContains(scope).performClick()
        settle()
        tag("reach").assert(hasStateDescription(scope))
        text(input).assertExists()
        assertTrue(machine.answers().isEmpty())
        tag("choice-0").assertTextContains("Allow for now").performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("kind", "approval")
                put("choice", "allow-session")
            },
            machine.answers().single(),
        )
    }

    private fun folderRequest(supported: Boolean) = runTest {
        val input = """{"title":"Fix","number":2}"""
        val features =
            if (supported) arrayOf(FOLDER_APPROVALS, SAY_INSTEAD) else arrayOf(SAY_INSTEAD)
        val choices = example(371).getValue("details").jsonObject.getValue("choices").jsonArray
        val machine =
            ask(*features) {
                putJsonObject("subject") {
                    put("kind", "tool")
                    put("name", "tickets.create")
                    put("input", input)
                }
                putJsonArray("choices") {
                    add(choices.first())
                    add(choices[2])
                    add(choices.last())
                }
                putJsonObject("folderChoice") {
                    put("id", "allow-folder")
                    put("label", "Allow in this folder")
                    put("words", "create from tickets with these exact inputs")
                    put("allows", true)
                    put("reach", "always")
                    put("project", "p")
                    put("path", "/work/site")
                }
            }
        tag("reach").assert(hasStateDescription("Only this time")).performClick()
        settle()
        if (!supported) {
            tag("reach-2").assertDoesNotExist()
            return@runTest
        }
        tag("reach-2")
            .assertTextContains("In this folder, including future sessions")
            .performClick()
        settle()
        compose.onNodeWithText(input).assertExists()
        compose.onNodeWithText("/work/site").assertExists()
        assertTrue(machine.answers().isEmpty())
        tag("choice-3").assertTextContains("Allow in this folder").performClick()
        settle()
        assertEquals("allow-folder", machine.answers().single()["choice"]!!.jsonPrimitive.content)
    }

    @Test fun folderApprovalNeedsASeparatePress() = folderRequest(true)

    @Test fun olderServersKeepTheUsualChoices() = folderRequest(false)

    @Test
    fun aLongNativeRuleStaysInThePickerAndTheSelection() = runTest {
        val rule = "Bash(" + "nested/".repeat(20) + "build:*)"
        val scope = "For the rest of this session: $rule"
        val choices = example(371).getValue("details").jsonObject.getValue("choices").jsonArray
        val machine = ask {
            put("reason", "Session rules: $rule\nBuild the project")
            putJsonArray("choices") {
                add(choices.first())
                add(choices[2].jsonObject.changed { put("words", "The rules shown on this card") })
                add(choices.last())
            }
        }
        tag("reach").assert(hasStateDescription("Only this time")).performClick()
        settle()
        tag("reach-1").assertTextContains(scope).performClick()
        settle()
        tag("reach").assert(hasStateDescription(scope))
        assertTrue(machine.answers().isEmpty())
    }

    @Test
    fun wordsTurnTheButtonsIntoSendAndRefuse() = runTest {
        val machine = ask()
        tag("instead").performTextInput("  ")
        tag("choice-0").assertExists()
        tag("instead").performTextReplacement(" Use the validator we already have\n")
        for (gone in listOf("choice-0", "choice-4", "reach")) tag(gone).assertDoesNotExist()
        tag("send-instead").performClick()
        settle()
        assertEquals(listOf(whole), machine.answers())
        tag("request").assertDoesNotExist()
        await(hasContentDescription("Denied · “Use the validator we already have”"))
    }

    @Test
    fun wordsStayWhileTheRequestIsPutAwayAndGoWithIt() = runTest {
        ask()
        tag("instead").performTextInput("later")
        compose.collapseRequest()
        compose.showRequest()
        tag("instead").assertTextContains("later")
        val request = checkNotNull(sessions.composer?.request)
        val box = request.instead
        assertEquals("later", box.draft.text)
        tag("instead").performTextReplacement("")
        tag("send-instead").assertDoesNotExist()
        tag("instead").performTextInput("again")
        compose.runOnIdle { request.leave(ended = true) }
        assertTrue(box.draft.empty)
    }

    private val inTheBox
        get() = checkNotNull(sessions.composer).draft.text

    @Test
    fun wordsStandInTheMessageBoxWhenTheRequestClosesElsewhere() = runTest {
        val machine = ask()
        checkNotNull(sessions.composer).draft = Draft("Follow up")
        tag("instead").performTextInput("Ports first")
        machine.change(FakeMachine.session("s"))
        settle()
        assertEquals("Follow up\n\nPorts first", inTheBox)
        text("The request no longer waits for an answer. What you wrote is in the box.")
            .assertExists()
    }

    @Test
    fun wordsAreKeptWhileAnotherSessionIsOpen() = runTest {
        val machine = ask()
        tag("instead").performTextInput("Ports first")
        machine.change(FakeMachine.session("o"))
        sessions.selected.value = "o"
        settle()
        machine.change(FakeMachine.session("s"))
        settle()
        sessions.selected.value = "s"
        settle()
        assertEquals("Ports first", inTheBox)
    }

    private fun closesOnTheWay(taken: Boolean) = runTest {
        val machine = ask()
        val reply = machine.hold("sessions.answer")
        if (!taken) machine.failNext("sessions.answer", "request_closed", "Closed.")
        val request = checkNotNull(sessions.composer?.request)
        tag("instead").performTextInput("Ports first")
        tag("send-instead").performClick()
        settle()
        compose.runOnIdle { request.leave(ended = true) }
        assertEquals("", inTheBox)
        reply.complete(Unit)
        settle()
        assertEquals(if (taken) "" else "Ports first", inTheBox)
        assertTrue(request.instead.draft.empty)
    }

    @Test fun wordsThatTheServerTookAreNotKept() = closesOnTheWay(taken = true)

    @Test fun wordsThatCameTooLateAreKept() = closesOnTheWay(taken = false)

    @Test
    fun tooManyWordsCannotBeSentAndSaySo() = runTest {
        val machine = ask()
        tag("instead").performTextReplacement("x".repeat(ProtocolLimits.MAX_WRITTEN_LENGTH + 1))
        tag("send-instead").assertIsNotEnabled()
        text("Answers are limited to 10,000 characters. You entered 10,001.").assertExists()
        assertTrue(machine.answers().isEmpty())
    }

    @Test
    fun aRefusedSendKeepsTheWords() = runTest {
        val machine = ask()
        machine.failNext("sessions.answer", "queue_full", "The queue is full.")
        tag("instead").performTextInput("keep me")
        tag("send-instead").performClick()
        settle()
        tag("instead").assertTextContains("keep me")
        tag("send-instead").assertIsEnabled()
    }

    @Test
    fun anOlderServerGetsNoField() = runTest {
        ask(features = emptyArray())
        tag("choice-0").assertExists()
        tag("instead").assertDoesNotExist()
    }

    @Test
    fun aChoiceOfUnknownReachKeepsAButtonOfItsOwn() = runTest {
        ask {
            putJsonArray("choices") {
                for ((id, label) in
                    listOf(
                        "a" to "Allow once",
                        "b" to "Allow and edit",
                        "c" to "Deny",
                    )) addJsonObject {
                    put("id", id)
                    put("label", label)
                    put("allows", id != "c")
                }
            }
        }
        for (i in 0..2) tag("choice-$i").assertExists()
        tag("reach").assertDoesNotExist()
    }

    @Test
    fun whatToDoInsteadCanBeSaid() = runTest {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val machine = ask(SAY_INSTEAD, "dictation")
        tag("dictate").performClick()
        settle()
        assertEquals(1, mic.starts)
        tag("choice-0").assertDoesNotExist()
        tag("cancel-dictation").assertExists()
        tag("send-instead").performClick()
        settle()
        assertTrue(machine.answers().isEmpty())
        machine.piece("Use the validator we already have")
        machine.ended()
        settle()
        assertEquals(listOf(whole), machine.answers())
        assertTrue(machine.params("sessions.send").isEmpty())
    }

    @Test
    fun goingOverTheAnswerLimitWhileWaitingForSpeechNeverSendsTheOldText() = runTest {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val machine = ask(SAY_INSTEAD, "dictation")
        val field = tag("instead")
        field.performTextInput("Check")
        field.pressDictate()
        settle()
        machine.piece("this")
        settle()
        tag("send-instead").performClick()
        settle()
        field.performTextReplacement("x".repeat(ProtocolLimits.MAX_WRITTEN_LENGTH + 1))
        machine.ended()
        settle()
        assertTrue(machine.answers().isEmpty())
        tag("send-instead").assertIsNotEnabled()
        field.assertTextContains("Check this")
        text("Answers are limited to 10,000 characters. You entered 10,001.").assertExists()
    }

    @Test
    fun aTypedRefusalIsKeptWhenDictationIsCancelledAfterSend() = runTest {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val machine = ask(SAY_INSTEAD, "dictation")
        val field = tag("instead")
        field.performTextInput("Check")
        field.pressDictate()
        settle()
        machine.piece("old code")
        settle()
        field.assertTextContains("Check old code")
        tag("send-instead").performClick()
        settle()
        field.performTextInput(" please")
        tag("cancel-dictation").performClick()
        machine.ended()
        settle()
        field.assertTextContains("Check please")
        assertTrue(machine.answers().isEmpty())
    }

    @Test
    fun cancellingWhatIsSaidGivesTheButtonsBack() = runTest {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val machine = ask(SAY_INSTEAD, "dictation")
        tag("dictate").performClick()
        settle()
        tag("cancel-dictation").performClick()
        settle()
        tag("choice-0").assertExists()
        assertTrue(machine.answers().isEmpty())
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-mdpi", fontScale = 2f)
    fun aSmallScreenWithLargeTextReachesEverything() = runTest {
        ask()
        for (part in listOf("reach", "instead", "choice-0", "choice-4")) tag(part)
            .performScrollTo()
            .assertIsDisplayed()
        tag("instead").performTextInput("other")
        tag("send-instead").performScrollTo().assertIsDisplayed()
        tag("instead").assertTextContains("other")
    }
}
