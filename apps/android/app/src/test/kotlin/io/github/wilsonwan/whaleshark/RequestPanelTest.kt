package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.Intent
import android.database.MatrixCursor
import android.provider.OpenableColumns
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class RequestPanelTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun panelText(value: String) =
        compose.onNode(hasText(value) and hasAnyAncestor(hasTestTag("request")))

    private fun JsonObject.field(name: String) = getValue(name).jsonPrimitive.content

    private fun FakeMachine.answers() =
        params("sessions.answer").map { it.getValue("answer").jsonObject }

    private val send
        get() = tag("send-answer")

    private val marker = "\u202e\u200b"
    private val spoken = "hidden character U+202Ehidden character U+200B"

    private suspend fun FakeMachine.showRequest(
        seq: Int,
        details: JsonObject,
        kind: String = details.field("kind"),
    ) {
        val item =
            example(32).changed {
                put("id", "item-$seq")
                put("request", "ask-$seq")
                put("seq", seq)
                put("rev", seq)
                put("details", details)
            }
        publish("s", item)
        change(
            FakeMachine.session("s").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("id", "ask-$seq")
                    put("kind", kind)
                    put("at", 1)
                    put("seq", seq)
                }
            }
        )
    }

    private fun details(seq: Int) = example(seq).getValue("details").jsonObject

    @Test
    fun equalLabelsSpeakTheirEffectsAndTheHeadingTakesFocusFirst() = runTest {
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        compose.activityRule.scenario.recreate()
        val machine = open(0)
        machine.showRequest(
            1,
            details(32).changed {
                putJsonArray("choices") {
                    for (allow in listOf(false, true)) addJsonObject {
                        put("id", "choice-$allow")
                        put("allows", allow)
                        put("label", "Same$marker")
                    }
                }
            },
        )
        settle()
        val heading = panelText("Run a command")
        heading
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
            .performSemanticsAction(SemanticsActions.RequestFocus)
            .assertIsFocused()
        val nodes =
            compose
                .onAllNodes(
                    hasAnyAncestor(hasTestTag("request")) and
                        SemanticsMatcher.keyIsDefined(SemanticsProperties.Focused)
                )
                .fetchSemanticsNodes()
        assertEquals(heading.fetchSemanticsNode().id, nodes.first().id)
        tag("choice-0").assertContentDescriptionEquals("Same$spoken, denies")
        tag("choice-1").assertContentDescriptionEquals("Same$spoken, allows").performClick()
        settle()
        assertEquals("choice-true", machine.answers().single().field("choice"))
    }

    @Test
    fun aRequestSaysWhatAYesAllowsBeyondTheCommand() = runTest {
        val machine = open(0)
        machine.showRequest(1, details(373))
        settle()
        panelText("Runs outside the sandbox").assertExists()
    }

    @Test
    fun aToolIsAskedAboutInWordsWithTheRawInputUnderDetails() = runTest {
        val machine = open(0)
        val raw = """{"note":"b","url":"https://x"}"""
        machine.showRequest(
            1,
            details(32).changed {
                putJsonObject("subject") {
                    put("kind", "tool")
                    put("name", "browser")
                    put("input", raw)
                }
            },
        )
        settle()
        for (words in listOf("browser", "Url", "https://x", "Note", "b")) panelText(words)
            .assertExists()
        compose.onNodeWithText(raw).assertDoesNotExist()
        tag("input-details").performScrollTo().performClick()
        settle()
        panelText(raw).assertExists()
    }

    private fun pushScripts(choice: String?) = runTest {
        val machine = open(0)
        val branch = "feature/" + "long".repeat(40)
        val title = "Run repository scripts before pushing?"
        val reason =
            "These scripts run on the computer hosting this session. Approval applies to this push only."
        val input = buildJsonObject {
            put("branch", branch)
            put("remote", "origin")
            putJsonArray("hooks") {
                add("/work/.git/hooks/pre-push")
                add("/work/hidden$marker/pre-push")
            }
        }
        val request =
            details(32).changed {
                put("title", title)
                put("asks", title)
                put("reason", reason)
                putJsonObject("subject") {
                    put("kind", "tool")
                    put("name", "pull_request_create")
                    put("input", input.toString())
                }
                putJsonArray("choices") {
                    addJsonObject {
                        put("id", "allow")
                        put("label", "Allow once")
                        put("allows", true)
                        put("reach", "once")
                    }
                    addJsonObject {
                        put("id", "deny")
                        put("label", "Do not push")
                        put("allows", false)
                    }
                }
            }
        machine.showRequest(1, request)
        settle()
        for (words in listOf("Branch", branch, "Remote", "origin", "Hooks", reason)) panelText(
                words
            )
            .assertExists()
        panelText("/work/.git/hooks/pre-push\n/work/hidden$spoken/pre-push").assertExists()
        tag("choice-0").assertContentDescriptionEquals("Allow")
        tag("choice-1").assertContentDescriptionEquals("Do not push")
        tag("choice-2").assertDoesNotExist()
        tag("reach").assertDoesNotExist()
        if (choice == null) {
            machine.change(FakeMachine.session("s"))
        } else {
            tag(if (choice == "allow") "choice-0" else "choice-1").performClick()
        }
        settle()
        tag("request").assertDoesNotExist()
        if (choice == null) assertTrue(machine.answers().isEmpty())
        else {
            assertEquals("approval", machine.answers().single().field("kind"))
            assertEquals(choice, machine.answers().single().field("choice"))
        }
    }

    @Test fun allowTheShownPushOnce() = pushScripts("allow")

    @Test fun refuseTheShownPush() = pushScripts("deny")

    @Test fun anotherDeviceClosesThePushQuestion() = pushScripts(null)

    private fun editsTogether(write: Boolean) = runTest {
        val machine = open(0)
        machine.showRequest(1, details(44))
        settle()
        tag("option-0-0").performClick()
        val first = tag("option-1-0").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        val second =
            tag("option-1-1").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        val edit = tag("written-1").fetchSemanticsNode().config[SemanticsActions.SetText].action!!
        compose.runOnIdle {
            assertTrue(first())
            assertTrue(if (write) edit(AnnotatedString("also")) else second())
        }
        send.reach().performClick()
        settle()
        val answer = machine.answers().single().getValue("answers").jsonArray[1].jsonObject
        assertEquals(
            if (write) listOf("Unit") else listOf("Unit", "End to end"),
            answer.getValue("chosen").jsonArray.map { it.jsonPrimitive.content },
        )
        if (write) assertEquals("also", answer.field("written"))
    }

    @Test fun twoCheckboxesInOneFrameKeepBothChoices() = editsTogether(false)

    @Test fun typingInTheSameFrameKeepsTheCheckbox() = editsTogether(true)

    private suspend fun TestScope.questionsWithDictation(): FakeMachine {
        shadowOf(compose.activity.application)
            .grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake =
            open(0) {
                drop()
                features = features + "dictation"
                connect()
            }
        sessions.microphone = TestMicrophone()
        fake.showRequest(1, details(44))
        settle()
        return fake
    }

    @Test
    fun cancellingASpokenAnswerRestoresTheChoiceItDisplaced() = runTest {
        val fake = questionsWithDictation()
        val option = tag("option-0-0")
        option.performClick()
        val field = tag("written-0")
        field.reach().performClick()
        field.pressDictate()
        settle()
        fake.piece("Later")
        settle()
        field.assertTextContains("Later")
        option.assertIsNotSelected()
        tag("cancel-dictation").performClick()
        settle()
        field.assertTextContains("")
        option.assertIsSelected()
        assertTrue(fake.answers().isEmpty())
    }

    @Test
    fun cancelRestoresTheChoiceAfterACorrectionOnceTheFieldIsEmpty() = runTest {
        val fake = questionsWithDictation()
        val option = tag("option-0-0")
        option.performClick()
        val field = tag("written-0")
        field.reach().performClick()
        field.pressDictate()
        settle()
        fake.piece("Later")
        settle()
        field.performTextReplacement("Later!")
        field.performTextReplacement("")
        settle()
        tag("cancel-dictation").performClick()
        settle()
        field.assertTextContains("")
        option.assertIsSelected()
    }

    @Test
    fun spokenAndTypedAnswersKeepTheCheckboxAndWaitForTheLastWords() = runTest {
        val fake = questionsWithDictation()
        tag("option-0-0").performClick()
        tag("option-1-0").performClick()
        val field = tag("written-1")
        field.reach().performTextInput("Also")
        field.pressDictate()
        settle()
        send.reach().performClick()
        settle()
        assertTrue(fake.answers().isEmpty())
        field.performTextInput(" run")
        fake.piece("smoke checks")
        fake.ended()
        settle()
        val answer = fake.answers().single().getValue("answers").jsonArray[1].jsonObject
        assertEquals("Unit", answer.getValue("chosen").jsonArray.single().jsonPrimitive.content)
        assertEquals("Also run smoke checks", answer.field("written"))
    }

    @Test
    fun offeredChoicesAreLiteralOrderedAndSentByOriginalId() = runTest {
        val machine = open(0)
        for (size in listOf(ProtocolLimits.MIN_CHOICES, ProtocolLimits.MAX_CHOICES)) {
            val approval =
                details(32).changed {
                    put("title", "title$marker")
                    put("reason", "reason$marker")
                    putJsonObject("subject") {
                        put("kind", "command")
                        put("command", "command$marker")
                    }
                    putJsonArray("choices") {
                        repeat(size) { i ->
                            addJsonObject {
                                put("id", "id$i")
                                put("label", "choice$i$marker")
                                put("allows", i != 0)
                            }
                        }
                    }
                }
            machine.showRequest(size, approval)
            settle()
            tag("request").assertContentDescriptionEquals("Request from the agent")
            panelText("title$spoken")
                .assert(
                    SemanticsMatcher.expectValue(
                        SemanticsProperties.LiveRegion,
                        LiveRegionMode.Polite,
                    )
                )
            for (field in listOf("reason", "command")) panelText("$field$spoken").assertExists()
            tag("dismiss-request").assertDoesNotExist()
            tag("choice-0")
                .assertIsNotFocused()
                .assert(SemanticsMatcher.expectValue(SemanticsProperties.TraversalIndex, 1f))
            tag("choice-$size").assertDoesNotExist()
            repeat(size) { i ->
                val before = machine.answers().size
                machine.failNext("sessions.answer", "internal", "echoed")
                tag("choice-$i")
                    .assertContentDescriptionEquals("choice$i$spoken")
                    .reach()
                    .assertHeightIsAtLeast(48.dp)
                    .performClick()
                settle()
                assertEquals(before + 1, machine.answers().size)
                assertEquals("id$i", machine.answers().last().field("choice"))
                text("echoed").assertDoesNotExist()
            }
        }
    }

    @Test
    fun aWrittenAnswerWaitsForThePickerAndKeepsEditsUntilTheFileArrives() = runTest {
        val machine =
            open(0) {
                drop()
                features += ANSWER_ATTACHMENTS
                connect()
                capabilities("images", "files")
            }
        machine.play("s", Turn.QUESTION)
        settle()
        compose
            .onNode(hasTestTag("attach") and hasAnyAncestor(hasTestTag("question-0")))
            .performClick()
        settle()
        tag("attach-camera").assertExists()
        RuntimeEnvironment.setQualifiers("w800dp-h400dp")
        compose.activityRule.scenario.recreate()
        showConversation(machine)
        settle()
        tag("attach-photo").assertExists()
        tag("attach-file").performClick()
        val activity = compose.activity
        val first = shadowOf(activity).nextStartedActivityForResult
        tag("written-0").performTextReplacement("Here")
        send.assertIsNotEnabled()
        compose.runOnIdle {
            activity.activityResultRegistry.dispatchResult(
                first.requestCode,
                Activity.RESULT_CANCELED,
                null,
            )
        }
        send.assertIsEnabled()

        val provider = PickProvider()
        val read = CountDownLatch(1)
        provider.cursor = {
            check(read.await(20, TimeUnit.SECONDS))
            provider.cursor = null
            MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply {
                addRow(arrayOf<Any?>("report.pdf", 3L))
            }
        }
        provider.install(activity.application)
        shadowOf(activity.contentResolver)
            .registerInputStream(provider.uri, "pdf".byteInputStream())
        compose
            .onNode(hasTestTag("attach") and hasAnyAncestor(hasTestTag("question-0")))
            .performClick()
        settle()
        tag("attach-file").performClick()
        val second = shadowOf(activity).nextStartedActivityForResult
        settle()
        compose.runOnIdle {
            activity.activityResultRegistry.dispatchResult(
                second.requestCode,
                Activity.RESULT_OK,
                Intent().setData(provider.uri),
            )
        }
        try {
            compose.waitUntil(10_000) { provider.queries.isNotEmpty() }
            tag("written-0").performTextReplacement("Here it is")
            settle()
            send.assertIsNotEnabled()
        } finally {
            read.countDown()
        }
        await(hasText("report.pdf"))
        settle()
        send.assertIsEnabled()
        val answer = sessions.composer!!.request!!.responses.single().answer()
        assertEquals("Here it is", answer.written)
        assertEquals("report.pdf", answer.attachments.single().name)
    }

    private fun piQuestion(
        method: String,
        title: String,
        body: String = "",
        vararg options: String,
    ) =
        details(44).changed {
            putJsonArray("questions") {
                addJsonObject {
                    put("text", if (body.isEmpty()) title else "$title\n$body")
                    put("header", JsonNull)
                    put("written", method == "editor" || method == "input")
                    put("multiple", false)
                    putJsonArray("options") {
                        for (option in options) addJsonObject {
                            put("label", option)
                            put("description", JsonNull)
                        }
                    }
                    putJsonObject("piDialog") {
                        put("method", method)
                        put("titleLength", title.length)
                        if (method == "input") put("placeholder", "A new name")
                    }
                }
            }
        }

    @Test
    fun piEditorKeepsDraftAndReturnsLineBreaks() = runTest {
        val machine = open(0)
        machine.showRequest(1, piQuestion("editor", "🦈 Notes", "First\ndraft"))
        settle()
        panelText("🦈 Notes").assertExists()
        tag("written-0").assertTextContains("First\ndraft").performTextReplacement("My\nedit")
        compose.collapseRequest()
        tag("request-line").performClick()
        settle()
        tag("written-0").assertTextContains("My\nedit")
        send.reach().performClick()
        settle()
        assertEquals(
            "My\nedit",
            machine
                .answers()
                .single()
                .getValue("answers")
                .jsonArray
                .single()
                .jsonObject
                .field("written"),
        )
    }

    @Test
    fun piOffersEmptyInputAndOrderedChoicesByTouch() = runTest {
        val machine = open(0)
        val cases =
            listOf(
                piQuestion("input", "Name", "", "Send empty answer") to "Send empty answer",
                piQuestion("confirm", "Continue?", "Check the colour.", "Yes", "No") to "No",
                piQuestion("select", "Colour", "", "Blue", "Green") to "Green",
            )
        for ((i, pair) in cases.withIndex()) {
            machine.showRequest(2 * i + 1, pair.first)
            settle()
            if (i == 0) panelText("A new name").assertExists()
            if (i == 1) {
                panelText("Continue?").assertExists()
                panelText("Check the colour.").assertExists()
            }
            tag("option-0-" + (if (i == 0) 0 else 1)).reach().performClick()
            send.reach().performClick()
            settle()
            val answer = machine.answers().last().getValue("answers").jsonArray.single().jsonObject
            assertEquals(JsonPrimitive(pair.second), answer.getValue("chosen").jsonArray.single())
            assertEquals(JsonNull, answer["written"])
            val title = listOf("Name", "Continue?", "Colour")[i]
            await(hasText("$title · ${pair.second}"))
        }
    }

    @Test
    fun questionsKeepOriginalLabelsAndRejectOverlongWrittenAnswers() = runTest {
        val machine = open(0)
        val questions = details(44).getValue("questions").jsonArray
        val first =
            questions[0].jsonObject.changed {
                put("header", "head$marker")
                put("text", "question$marker")
                putJsonArray("options") {
                    addJsonObject {
                        put("label", "label$marker")
                        put("description", "hint$marker")
                    }
                }
            }
        machine.showRequest(
            1,
            details(44).changed { put("questions", JsonArray(listOf(first, questions[1]))) },
        )
        settle()
        panelText("Fake agent has 2 questions").assertExists()
        panelText("head$spoken").assertExists()
        tag("question-0").assertContentDescriptionEquals("question$spoken")
        tag("option-0-0")
            .assertContentDescriptionEquals("label$spoken\nhint$spoken")
            .assertTextContains("hint$spoken")
            .assertIsNotSelected()
            .performClick()
        tag("written-0").performTextReplacement("written")
        tag("option-0-0").assertIsNotSelected().performClick()
        tag("written-0").assertTextContains("")
        send
            .assertIsNotEnabled()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Answer every question.",
                )
            )
        tag("option-1-0").assertIsOff().performClick()
        tag("option-1-1").performClick()
        tag("option-1-0").assertIsOn()
        val answer = "🦈".repeat(ProtocolLimits.MAX_WRITTEN_LENGTH)
        tag("written-1").performTextReplacement(answer)
        send.assertIsEnabled()
        tag("written-1").performTextReplacement(answer + "!")
        tag("written-1").assertTextContains(answer)
        send.assertIsNotEnabled()
        text("Answers are limited to 10,000 characters. You entered 10,001.").assertExists()
        tag("written-1").performTextReplacement("  both  ")
        assertTrue(machine.answers().isEmpty())
        send.reach().performClick()
        send.assertIsNotEnabled()
        settle()
        val answers = machine.answers().single().getValue("answers").jsonArray
        assertEquals(
            JsonArray(listOf(JsonPrimitive("label$marker"))),
            answers[0].jsonObject["chosen"],
        )
        assertEquals(JsonNull, answers[0].jsonObject["written"])
        assertEquals(
            listOf("Unit", "End to end"),
            answers[1].jsonObject.getValue("chosen").jsonArray.map { it.jsonPrimitive.content },
        )
        assertEquals("  both  ", answers[1].jsonObject.field("written"))
        tag("request").assertDoesNotExist()
    }

    @Test
    fun foldedQuestionsExcludePendingAndFailedUploads() = runTest {
        val machine =
            open(0) {
                drop()
                features += ANSWER_ATTACHMENTS
                connect()
                capabilities("images", "files")
            }
        val questions = details(44).getValue("questions").jsonArray
        val limited =
            questions[1].jsonObject.changed {
                put("text", "Choose exactly 2. Which checks?")
                put("minItems", 2)
                put("maxItems", 2)
            }
        machine.showRequest(
            1,
            details(44).changed { put("questions", JsonArray(listOf(questions[0], limited))) },
        )
        settle()
        tag("option-0-0").performClick()
        tag("option-1-0").performClick()
        tag("option-1-1").performClick()
        send.assertIsEnabled()
        val gate = machine.hold("attachments.upload")
        machine.failNext("attachments.upload", "internal", "full")
        val file = PickedFile("notes.txt", 1, false) { byteArrayOf(42).inputStream() }
        val request = sessions.composer!!.request!!
        request.attach(1, listOf(file), emptyList())
        settle()
        send.assertIsNotEnabled()
        compose.collapseRequest()
        val line = tag("request-line")
        try {
            line.assertContentDescriptionEquals("2 questions 1 of 2 answered")
        } finally {
            gate.complete(Unit)
        }
        settle()
        assertTrue(request.responses[1].written.chips.single().state is ChipState.Failed)
        line.assertContentDescriptionEquals("2 questions 1 of 2 answered")
    }

    @Test
    fun exactlyTwoChoicesIncludeAWrittenAnswer() = runTest {
        val machine = open(0)
        val prompt = "Choose exactly 2. A written answer counts as one. Which checks?"
        val question =
            details(44).getValue("questions").jsonArray[1].jsonObject.changed {
                put("text", prompt)
                put("written", true)
                put("minItems", 2)
                put("maxItems", 2)
            }
        machine.showRequest(
            1,
            details(44).changed { put("questions", JsonArray(listOf(question))) },
        )
        settle()
        panelText(prompt).assertExists()
        tag("option-0-0").performClick()
        send.assertIsNotEnabled()
        tag("written-0").performTextReplacement("extra")
        send.assertIsEnabled()
        tag("option-0-1").performClick()
        send.assertIsNotEnabled()
        tag("written-0").performTextReplacement("")
        send.assertIsEnabled()
        panelText("Choose one or more").assertDoesNotExist()
    }

    @Test
    fun maximumGroupsScrollAndAllowIncompleteDismissal() = runTest {
        val machine = open(0)
        machine.showRequest(
            1,
            details(44).changed {
                putJsonArray("questions") {
                    repeat(ProtocolLimits.MAX_QUESTIONS) { index ->
                        addJsonObject {
                            put("header", JsonNull)
                            put("text", "group$index")
                            put("multiple", true)
                            put("written", false)
                            putJsonArray("options") {
                                repeat(ProtocolLimits.MAX_OPTIONS) { i ->
                                    addJsonObject {
                                        put("label", "option$i")
                                        put("description", JsonNull)
                                    }
                                }
                            }
                        }
                    }
                }
            },
        )
        settle()
        val height = tag("conversation").fetchSemanticsNode().size.height
        assertTrue(tag("request").fetchSemanticsNode().size.height <= height * 3 / 4)
        tag("written-0").assertDoesNotExist()
        tag("question-7").assertContentDescriptionEquals("group7")
        tag("option-7-15").performScrollTo().assertIsDisplayed().performClick()
        send.assertIsNotEnabled()
        tag("dismiss-request").reach().performClick()
        settle()
        assertEquals(JsonNull, machine.answers().single()["answers"])
    }

    @Test
    fun trustBothWaysAndLostConfirmationNeverRepeat() = runTest {
        val machine = open(0)
        for ((i, trusted) in listOf(true, false).withIndex()) {
            machine.showRequest(
                1 + i * 2,
                details(54).changed {
                    put("folder", "folder$marker")
                    put("why", "why$marker")
                },
            )
            settle()
            panelText("Trust this folder?").assertExists()
            panelText("folder$spoken").assertExists()
            panelText("why$spoken").assertExists()
            val gate = machine.hold("sessions.answer")
            val button = tag(if (trusted) "trust-folder" else "refuse-folder")
            button.performClick()
            button.assertIsNotEnabled()
            settle()
            machine.drop()
            machine.connect()
            gate.complete(Unit)
            settle()
            assertEquals(i + 1, machine.answers().size)
            assertEquals(JsonPrimitive(trusted), machine.answers().last()["trusted"])
            tag("request").assertDoesNotExist()
        }
    }

    @Test
    fun missingUnknownSecretUnreadableAndMismatchedRequestsHaveNoAction() = runTest {
        val machine = open(0)
        machine.change(FakeMachine.session("s").sessionData { put("state", "needs-you") })
        settle()
        text(NEWER_REQUEST).assertExists()
        for ((index, kind) in listOf("later", "secret", "approval").withIndex()) {
            machine.showRequest(index + 1, buildJsonObject { put("kind", "later") }, kind)
            settle()
            text(NEWER_REQUEST).assertExists()
            tag("retry-request").assertDoesNotExist()
            tag("choice-0").assertDoesNotExist()
        }
        machine.showRequest(4, details(54), "approval")
        settle()
        text("The details of this request could not be found.").assertExists()
        tag("trust-folder").assertDoesNotExist()
        assertTrue(machine.answers().isEmpty())
    }

    @Test
    fun secretWordsAreMarkedInThePanelSheetAndRecord() = runTest {
        val machine = open(0)
        machine.showRequest(
            1,
            buildJsonObject {
                put("kind", "secret")
                put("label", "Token$marker")
                put("reason", "Download$marker")
            },
        )
        settle()
        panelText("Token$spoken").assertExists()
        panelText("Download$spoken").assertExists()
        tag("record").assertDoesNotExist()
        tag("give-secret").reach().performClick()
        await(hasTestTag("provide-secret"))
        for (word in listOf("Token$spoken", "Download$spoken")) compose
            .onNode(hasText(word) and hasAnyAncestor(isDialog()))
            .assertExists()
        tag("cancel-secret").performScrollTo().performClick()
        tag("decline-secret").reach().performClick()
        settle()
        await(hasContentDescription("Declined · Token$spoken"))
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun theFirstLineOfAnEditIsNotCutOff() = runTest {
        open(0)
            .showRequest(
                1,
                details(37).changed {
                    putJsonObject("subject") {
                        put("kind", "edit")
                        put("changesOmitted", 0)
                        putJsonArray("changes") {
                            repeat(3) {
                                addJsonObject {
                                    put("change", "modified")
                                    put("path", "a.kt")
                                    put("binary", false)
                                    put("linesOmitted", 0)
                                    putJsonArray("hunks") {}
                                }
                            }
                        }
                    }
                },
            )
        settle()
        val names =
            compose.onAllNodes(
                hasText("Modified a.kt") and hasAnyAncestor(hasTestTag("request-subject"))
            )
        fun pixels(row: Int) =
            names[row].captureToImage().toPixelMap().let { map ->
                List(map.width * map.height) { map[it % map.width, it / map.width] }
            }
        assertEquals(pixels(1), pixels(0))
    }

    @Test
    fun editShowsTwoHundredLinesAndServerOmissions() = runTest {
        val machine = open(0)
        for (n in 200..201) {
            machine.showRequest(
                n,
                details(37).changed {
                    putJsonObject("subject") {
                        put("kind", "edit")
                        put("changesOmitted", 3)
                        putJsonArray("changes") {
                            addJsonObject {
                                put("change", "added")
                                put("path", "path$marker")
                                put("binary", false)
                                put("linesOmitted", 4)
                                putJsonArray("hunks") {
                                    addJsonObject {
                                        put("oldStart", 1)
                                        put("newStart", 1)
                                        putJsonArray("lines") {
                                            for (i in 1..n) addJsonObject {
                                                put("kind", "added")
                                                put("text", "$i$marker")
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
            )
            settle()
            panelText("Added path$spoken").assertExists()
            compose.onNodeWithContentDescription("added 200$spoken").assertExists()
            compose.onNodeWithContentDescription("added 201$spoken").assertDoesNotExist()
            panelText("4 lines not shown").assertExists()
            panelText("3 more files not shown").assertExists()
            if (n == 200) tag("show-diff").assertDoesNotExist()
            else tag("show-diff").performScrollTo().performClick()
        }
        tag("full-diff").performScrollToNode(hasContentDescription("added 201$spoken"))
        machine.publish("s", row(202))
        machine.call("sessions.markUnread", markUnread("s").params)
        settle()
        await(hasText("message 202"))
        settle()
        assertTrue(machine.params("sessions.markRead").isEmpty())
        compose.onNode(hasTestTag("back") and hasAnyAncestor(isDialog())).performClick()
        settle()
        assertEquals(listOf(markRead("s", 202).params), machine.params("sessions.markRead"))
    }

    @Test
    fun largeCommandsAndToolInputsKeepMarksAndEllipses() = runTest {
        val machine = open(0)
        val value = "start$marker" + "x".repeat(65536 - 9) + "…!"
        for ((index, seq) in listOf(32, 39).withIndex()) {
            machine.showRequest(
                index + 1,
                details(seq).changed {
                    put("reason", "Check the input")
                    putJsonObject("subject") {
                        if (seq == 32) {
                            put("kind", "command")
                            put("command", value)
                        } else {
                            put("kind", "tool")
                            put("name", "tool$marker")
                            put("input", value)
                        }
                    }
                },
            )
            settle()
            if (seq == 39) {
                val reason = panelText("Check the input").getUnclippedBoundsInRoot()
                val tool = panelText("tool$spoken").getUnclippedBoundsInRoot()
                assertTrue(tool.bottom <= reason.top)
            }
            compose.onNodeWithText("start$spoken", substring = true).assertExists()
            compose.onNodeWithText("…!", substring = true).performScrollTo().assertIsDisplayed()
            tag("choice-0").assertIsDisplayed()
        }
    }

    private fun approval(command: String) =
        details(32).changed {
            putJsonObject("subject") {
                put("kind", "command")
                put("command", command)
            }
        }

    private fun twoChoices(allow: String = "Allow once") =
        approval("pnpm test:integration").changed {
            put("title", "Run the integration tests")
            put("reason", "The tests start a local test server.")
            putJsonArray("choices") {
                for ((id, label) in listOf("run" to allow, "skip" to "Deny")) addJsonObject {
                    put("id", id)
                    put("label", label)
                    put("allows", id == "run")
                }
            }
        }

    @Test
    fun denyAndAllowStandSideBySide() = runTest {
        val machine = open(0)
        machine.showRequest(1, twoChoices())
        settle()
        val first = tag("choice-0").assertIsDisplayed().getUnclippedBoundsInRoot()
        val second = tag("choice-1").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(first.top, second.top)
        assertTrue(second.right + 8.dp <= first.left)
        assertEquals(first.right - first.left, second.right - second.left)
    }

    @Test
    @Config(qualifiers = "w904dp-h612dp-land-mdpi")
    fun aLongExplanationLeavesTheCommandAndBothChoicesVisibleInAShortSplitPane() = runTest {
        val machine = open(0)
        val reason = "The tests start a local test server. ".repeat(20).trim()
        machine.showRequest(1, twoChoices().changed { put("reason", reason) })
        settle()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    Box(Modifier.fillMaxWidth(0.5f)) {
                        RequestPanel(
                            Ask(sessions.composer?.request, sessions.connection, "Agent"),
                            280.dp,
                        ) {}
                    }
                }
            }
        }
        val panel = tag("request").getUnclippedBoundsInRoot()
        val command =
            panelText("pnpm test:integration").assertIsDisplayed().getUnclippedBoundsInRoot()
        val body = tag("request-body").getUnclippedBoundsInRoot()
        val title =
            panelText("Run the integration tests").assertIsDisplayed().getUnclippedBoundsInRoot()
        val explanation = panelText(reason).getUnclippedBoundsInRoot()
        assertTrue(title.bottom <= command.top && command.bottom <= explanation.top)
        assertTrue(command.top >= body.top && command.bottom <= body.bottom)
        assertTrue(explanation.bottom > body.bottom)
        fun choice(index: Int, label: String) =
            tag("choice-$index")
                .assertContentDescriptionEquals(label)
                .assertHasClickAction()
                .assertIsDisplayed()
                .assertHeightIsAtLeast(48.dp)
                .getUnclippedBoundsInRoot()
        val first = choice(0, "Allow")
        val second = choice(1, "Deny")
        assertEquals(first.top, second.top)
        assertEquals(first.right - first.left, second.right - second.left)
        assertEquals(first.bottom - first.top, second.bottom - second.top)
        assertTrue(second.right + 8.dp <= first.left)
        assertTrue(first.top >= command.bottom && second.bottom <= panel.bottom)
        val long = "Allow this command only for the current integration test run in this project"
        machine.showRequest(2, twoChoices(long))
        settle()
        val scrolls = hasAnyAncestor(hasScrollAction())
        tag("choice-0").assert(scrolls).performScrollTo()
        val wide = choice(0, long)
        assertTrue(wide.right - wide.left > first.right - first.left)
        tag("choice-1").assert(scrolls).performScrollTo()
        choice(1, "Deny")
        tag("choice-1").performClick()
        settle()
        assertEquals("skip", machine.answers().single().field("choice"))
    }

    @Test
    fun aLongCommandWrapsAndLeavesTheChoicesInSight() = runTest {
        val machine = open(30)
        machine.showRequest(100, approval("run " + "word ".repeat(400) + "end"))
        settle()
        val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        val command = compose.onNodeWithText("run word", substring = true)
        command.performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            assertTrue(it(layouts))
        }
        assertTrue(layouts.single().lineCount > 10)
        assertFalse(layouts.single().didOverflowWidth)
        val panel = tag("request").getUnclippedBoundsInRoot()
        for (i in listOf(0, 2)) {
            tag("choice-$i").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
            assertTrue(tag("choice-$i").getUnclippedBoundsInRoot().bottom <= panel.bottom)
        }
    }

    @Test
    @Config(qualifiers = "w720dp-h400dp-land")
    fun aShortScreenScrollsTheChoicesWithTheRequest() = runTest {
        val machine = open(0)
        machine.showRequest(1, approval("pnpm test"))
        settle()
        for (i in listOf(0, 2)) tag("choice-$i").reach().assertIsDisplayed()
    }

    @Test
    @Config(
        qualifiers = "w320dp-h700dp-mdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun aCompactQuestionKeepsButtonsVisibleUnlessThereIsTooLittleFormSpace() = runTest {
        val machine = open(0)
        machine.showRequest(1, details(44))
        settle()
        val request = checkNotNull(sessions.composer?.request)
        val scale = mutableFloatStateOf(1.3f)
        val room = mutableStateOf(280.dp)
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                val density = Density(LocalDensity.current.density, scale.floatValue)
                CompositionLocalProvider(LocalDensity provides density) {
                    WhalesharkTheme(darkTheme = false) {
                        RequestPanel(Ask(request, sessions.connection, "Agent"), room.value) {}
                    }
                }
            }
        }
        val scrolls = hasAnyAncestor(hasScrollAction())
        tag("written-0").assert(scrolls)
        tag("dismiss-request").assert(!scrolls).assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        send.assert(!scrolls).assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        val dismiss = tag("dismiss-request")
        assertEquals(dismiss.getUnclippedBoundsInRoot().top, send.getUnclippedBoundsInRoot().top)
        val body = tag("request-body")
        fun scrollBarContrast(): Float {
            val pixels = body.captureToImage().toPixelMap()
            val x = pixels.width - 7
            return pixels[x, 16].luminance() - pixels[x, pixels.height - 16].luminance()
        }
        assertTrue(scrollBarContrast() < 0f)
        body.performSemanticsAction(SemanticsActions.ScrollBy) { assertTrue(it(0f, 5000f)) }
        tag("written-1").assertIsDisplayed()
        assertTrue(scrollBarContrast() > 0f)
        scale.floatValue = 2f
        tag("written-0").performScrollTo().assertIsDisplayed()
        for (button in listOf(dismiss, send)) button.assert(!scrolls).assertIsDisplayed()
        room.value = 220.dp
        dismiss.assert(scrolls).performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        val labels = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNodeWithText("Dismiss", useUnmergedTree = true).performSemanticsAction(
            SemanticsActions.GetTextLayoutResult
        ) {
            assertTrue(it(labels))
        }
        assertEquals(1, labels.single().lineCount)
        send.assert(scrolls).performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        val before = dismiss.getUnclippedBoundsInRoot()
        val after = send.getUnclippedBoundsInRoot()
        assertEquals(before.right - before.left, after.right - after.left)
    }

    @Test
    fun aConversationThatOpensOnARequestStartsAtItsEnd() = runTest {
        open(30) { showRequest(31, approval("pnpm test")) }
        settle()
        tag("choice-0").assertIsDisplayed()
        tag("jump-latest").assertDoesNotExist()
        compose.onNodeWithText("message 30").assertIsDisplayed()
    }

    @Test
    fun outsideOfAProjectAPressOnlyMarksAChoice() = runTest {
        val machine = open(0)
        val question =
            details(44).getValue("questions").jsonArray[0].jsonObject.changed {
                putJsonArray("options") {
                    for (label in listOf("Green (Recommended)", "Blue")) addJsonObject {
                        put("label", label)
                        put("description", null as String?)
                    }
                }
            }
        machine.showRequest(
            1,
            details(44).changed { put("questions", JsonArray(listOf(question))) },
        )
        settle()
        tag("option-0-0")
            .assertContentDescriptionEquals("Green (Recommended)")
            .assertTextContains("Green (Recommended)")
            .assertIsNotSelected()
            .performClick()
        settle()
        tag("option-0-0").assertIsSelected()
        tag("pick-0").assertDoesNotExist()
        assertEquals(0, machine.answers().size)
        send.performClick()
        settle()
        val answer = machine.answers().single().getValue("answers").jsonArray.single().jsonObject
        assertEquals(
            listOf("Green (Recommended)"),
            answer.getValue("chosen").jsonArray.map { it.jsonPrimitive.content },
        )
    }
}
