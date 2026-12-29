package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionRulesTest {
    private val user = itemExamples.first()
    private val approval = itemExamples.first { it.str("id") == "item-32" }
    private val questions = itemExamples.first { it.str("id") == "item-44" }
    private val trust = itemExamples.first { it.str("id") == "item-54" }
    private val details = approval.obj("details")
    private val choices = details.objects("choices")

    private fun unknown(item: JsonObject) = assertEquals(ItemContent.Unknown, item.item().content)

    private fun known(item: JsonObject) = assertNotEquals(ItemContent.Unknown, item.item().content)

    private fun broken(block: () -> Unit) {
        assertThrows(JsonReadException::class.java, block)
    }

    private fun JsonObject.without(key: String) = JsonObject(this - key)

    private fun JsonObject.details(value: JsonObject) = with("details", value)

    private fun JsonObject.questions(list: List<JsonObject>) =
        details(obj("details").with("questions", JsonArray(list)))

    @Test
    fun envelopeAndContent() {
        for (key in listOf("id", "seq", "rev", "time", "kind")) {
            broken { user.without(key).item() }
            broken { user.with(key, JsonNull).item() }
        }
        for (key in listOf("seq", "rev", "time")) {
            broken { user.with(key, JsonPrimitive(-1)).item() }
            broken { user.with(key, JsonPrimitive(MAX_SAFE_INTEGER + 1)).item() }
        }
        broken { user.with("id", "").item() }
        known(user.with("id", "😀".repeat(100)))
        broken { user.with("id", "😀".repeat(101)).item() }
        unknown(user.with("kind", "later"))
        unknown(user.without("text"))
        val command = itemExamples.first { it.str("kind") == "tool" }
        unknown(command.with("status", "later"))
        unknown(command.with("tool", command.obj("tool").without("output")))
        for (end in itemExamples.filter { it.str("kind") == "turn-end" }) {
            unknown(if ("error" in end) end.without("error") else end.with("error", "x"))
        }
    }

    @Test
    fun aTurnEndMaySayThatNoOneIsSignedIn() {
        val end = itemExamples.first { "signedOut" in it }
        fun read(item: JsonObject) = (item.item().content as ItemContent.TurnEnd).signedOut
        fun words(value: JsonElement) = buildJsonObject { put("words", value) }
        assertEquals(
            ItemContent.SignedOut("x"),
            read(end.with("signedOut", words(JsonPrimitive("x")))),
        )
        assertEquals(ItemContent.SignedOut(null), read(end.with("signedOut", words(JsonNull))))
        assertNull(read(end.without("signedOut")))
        unknown(end.with("signedOut", JsonObject(emptyMap())))
        unknown(end.with("outcome", "stopped").without("error"))
    }

    @Test
    fun aNoticeMayStartATurn() {
        val notice = itemExamples.first { "startsTurn" in it }
        fun read(item: JsonObject) = (item.item().content as ItemContent.Notice).startsTurn
        assertTrue(read(notice))
        assertFalse(read(notice.without("startsTurn")))
        unknown(notice.with("startsTurn", "x"))
    }

    @Test
    fun aFailedTurnEndMaySayThatItsProjectIsNotTrusted() {
        val end = itemExamples.first { "untrusted" in it }
        fun read(item: JsonObject) = (item.item().content as ItemContent.TurnEnd).untrusted
        assertTrue(read(end))
        assertFalse(read(end.without("untrusted")))
        unknown(end.with("untrusted", "x"))
        unknown(end.with("outcome", "stopped").without("error"))
    }

    @Test
    fun aStoppedTurnEndMaySayWhatStoppedIt() {
        val end = itemExamples.first { "stoppedBy" in it }
        fun read(item: JsonObject) = (item.item().content as ItemContent.TurnEnd).stoppedBy
        assertEquals(ItemContent.StoppedBy.PAUSE, read(end.with("stoppedBy", "pause")))
        assertEquals(ItemContent.StoppedBy.RESTART, read(end.with("stoppedBy", "restart")))
        assertNull(read(end.without("stoppedBy")))
        assertNull(read(end.with("stoppedBy", "something-new")))
        unknown(end.with("stoppedBy", JsonPrimitive(1)))
        unknown(end.with("outcome", "interrupted"))
    }

    @Test
    fun aMessageSentAgainSaysSo() {
        assertEquals(JsonPrimitive(true), sendMessage("s", "x", again = true).params["again"])
        assertFalse("again" in sendMessage("s", "x").params)
    }

    @Test
    fun editsRequireChangesAndConditionalFields() {
        val item = itemExamples.first { it["tool"]?.jsonObject?.str("kind") == "edit" }
        val tool = item.obj("tool")
        fun check(vararg changes: JsonObject) =
            unknown(item.with("tool", tool.with("changes", JsonArray(changes.toList()))))
        check()
        for (change in tool.objects("changes")) {
            check(
                if ("oldPath" in change) change.without("oldPath") else change.with("oldPath", "x")
            )
            check(
                if ("hunks" in change) change.without("hunks")
                else change.with("hunks", JsonArray(emptyList()))
            )
        }
        val change =
            tool
                .objects("changes")
                .first()
                .with("change", "renamed")
                .with("oldPath", "before")
                .with("binary", JsonPrimitive(true))
                .without("hunks")
        known(item.with("tool", tool.with("changes", JsonArray(listOf(change)))))
        check(change.without("oldPath"))
        check(change.with("hunks", JsonArray(emptyList())))
    }

    @Test
    fun outcomeFieldsBelongToExactlyOneKindAndOutcome() {
        for (item in
            itemExamples.filter {
                it.str("kind") == "request" && it.obj("details").str("kind") != "secret"
            }) {
            for (key in listOf("choice", "answers", "trusted")) {
                val other = itemExamples.first { key in it }
                unknown(if (key in item) item.without(key) else item.with(key, other.getValue(key)))
            }
            if ("answers" in item) unknown(item.with("answers", JsonArray(emptyList())))
        }
        unknown(approval.with("outcome", "dismissed"))
        unknown(trust.with("outcome", "dismissed"))
        unknown(trust.with("request", "x+"))
        unknown(trust.with("request", "x".repeat(65)))
    }

    private fun bound(max: Int, build: (String) -> JsonObject) {
        known(build("😀".repeat(max)))
        unknown(build("😀".repeat(max + 1)))
        unknown(build(""))
    }

    @Test
    fun approvalAndTrustLimits() {
        bound(200) { approval.details(details.with("title", it)) }
        bound(4000) { approval.details(details.with("reason", it)) }
        bound(4096) { trust.details(trust.obj("details").with("folder", it)) }
        bound(4000) { trust.details(trust.obj("details").with("why", it)) }
        bound(200) {
            approval.details(
                details.with(
                    "subject",
                    buildJsonObject {
                        put("kind", "tool")
                        put("name", it)
                        put("input", JsonNull)
                    },
                )
            )
        }
        fun withChoices(list: List<JsonObject>) =
            approval.details(details.with("choices", JsonArray(list)))
        bound(64) { withChoices(listOf(choices.first().with("id", it), choices.last())) }
        bound(100) { withChoices(listOf(choices.first().with("label", it), choices.last())) }
        val eight = List(8) { choices[it % choices.size].with("id", "c$it") }
        known(withChoices(eight))
        unknown(withChoices(eight + choices.first()))
        unknown(withChoices(choices + choices.first()))
        unknown(withChoices(choices.take(1)))
        for (allows in listOf(true, false)) unknown(
            withChoices(choices.map { it.with("allows", JsonPrimitive(allows)) })
        )
    }

    @Test
    fun questionAndAnswerLimits() {
        val q = questions.obj("details").objects("questions").first()
        val option = q.objects("options").first()
        fun one(value: JsonObject) = questions.questions(listOf(value))
        fun options(values: List<JsonObject>) = one(q.with("options", JsonArray(values)))
        bound(4000) { one(q.with("text", it)) }
        bound(100) { one(q.with("header", it)) }
        bound(200) { options(listOf(option.with("label", it))) }
        bound(4000) { options(listOf(option.with("description", it))) }
        unknown(questions.questions(emptyList()))
        known(questions.questions(List(8) { q }))
        unknown(questions.questions(List(9) { q }))
        val sixteen = List(16) { option.with("label", "$it") }
        known(options(sixteen))
        unknown(options(sixteen + option))
        unknown(options(listOf(option, option)))
        unknown(
            one(q.with("options", JsonArray(emptyList())).with("written", JsonPrimitive(false)))
        )
        val answered = questions.with("outcome", "answered").questions(listOf(q))
        fun answer(written: String, n: Int) =
            answered.with(
                "answers",
                JsonArray(
                    listOf(
                        buildJsonObject {
                            put("chosen", JsonArray(List(n) { JsonPrimitive("x") }))
                            put("written", written)
                        }
                    )
                ),
            )
        bound(10000) { answer(it, 1) }
        known(answer("x", 16))
        unknown(answer("x", 17))
    }

    @Test
    fun holdIsOptionalNullableAndBounded() {
        val raw = ExportedExamples.table("methods").obj("sessions.start").objects("result").first()
        val data = raw.obj("session").obj("data").without("hold")
        fun hold(d: JsonObject) =
            SessionMethods.start
                .result(raw.with("session", raw.obj("session").with("data", d)))
                .data
                .hold
        fun holding(reason: String) =
            data.with(
                "hold",
                buildJsonObject {
                    put("reason", reason)
                    put("until", 45)
                },
            )
        assertNull(hold(data))
        assertNull(hold(data.with("hold", JsonNull)))
        assertEquals(SessionHold("😀".repeat(80), 45), hold(holding("😀".repeat(80))))
        broken { hold(holding("x".repeat(81))) }
        broken { hold(holding("")) }
    }

    @Test
    fun fullAgentListAndGrowth() {
        val agent =
            ExportedExamples.table("methods")
                .obj("agents.list")
                .objects("result")
                .first()
                .objects("agents")
                .first()
        fun result(a: JsonObject, n: Int = 1) = buildJsonObject {
            put("agents", JsonArray(List(n) { a }))
        }
        fun read(a: JsonObject) = SessionMethods.agents.result(result(a)).single()
        val mode = buildJsonObject {
            put("mode", "ask")
            put("enforcedBy", "agent")
        }
        val unknown =
            agent
                .with("state", "new")
                .with("capabilities", buildJsonObject { put("new", 3) })
                .with(
                    "permissionModes",
                    JsonArray(
                        listOf(mode, mode.with("mode", "new"), mode.with("enforcedBy", "new"))
                    ),
                )
        assertEquals(AgentState.UNKNOWN, read(unknown).state)
        assertFalse(read(unknown).steer)
        val signIn = agent.with("signInUnknown", JsonPrimitive(true))
        assertTrue(read(signIn.with("state", "ready")).signInUnknown)
        assertFalse(read(signIn.with("state", "signed-out")).signInUnknown)
        assertFalse(read(agent.with("state", "ready")).signInUnknown)
        assertFalse(read(agent).steer)
        assertTrue(read(agent).permissionModes.isEmpty())
        assertEquals(
            listOf(OfferedMode(PermissionMode.ASK, ModeEnforcer.AGENT)),
            read(unknown).permissionModes,
        )
        val full =
            listOf("name", "version", "message")
                .fold(agent) { a, key ->
                    broken { read(a.with(key, "x".repeat(1025))) }
                    a.with(key, "😀".repeat(1024))
                }
                .with("permissionModes", JsonArray(List(64) { mode }))
        val raw = result(full, 64)
        assertTrue(encodeMessage(Reply.Success(1, raw)).size < 16 * 1024 * 1024)
        val agents = SessionMethods.agents.result(raw)
        assertEquals(64, agents.size)
        assertTrue(agents.all { it.permissionModes.size == 64 })
        broken { SessionMethods.agents.result(result(agent, 65)) }
        broken { read(agent.with("permissionModes", JsonArray(List(65) { mode }))) }
        broken { read(agent.with("capabilities", buildJsonObject { put("steer", "false") })) }
    }

    @Test
    fun quotePlacesTravelApartFromTheText() {
        val quotes = listOf(QuoteLink("a", 2, 0, 3))
        val text = "> A\n\nWhy?"
        val params = sendMessage("s", text, quotes = quotes).params
        val edited = editQueuedMessage("s", "q", text, emptyList(), quotes)
        assertEquals(params["quotes"], edited.params["quotes"])
        val item = user.with("text", text).with("quotes", params.getValue("quotes"))
        val message = item.item().content as ItemContent.User
        assertEquals(text, message.text)
        assertEquals(quotes, message.quotes)
        assertTrue((user.item().content as ItemContent.User).quotes.isEmpty())
    }

    @Test
    fun largestMessagesFitOneFrame() {
        fun frame(call: SessionCall<*>) =
            encodeMessage(Request(MAX_SAFE_INTEGER, call.method.name, call.params)).size
        assertTrue(
            frame(sendMessage("s".repeat(200), "\u0000".repeat(100000))) in 600000..640 * 1024
        )
        val labels = List(16) { "\u0000".repeat(199) + it.toChar() }
        val q = Question("x", null, labels.map { QuestionOption(it, null) }, true, true)
        val answer = Answer.Questions(List(8) { QuestionAnswer(labels, "\u0000".repeat(10000)) })
        val call =
            answerRequest(
                "s".repeat(200),
                "r".repeat(64),
                RequestDetails.Questions(List(8) { q }),
                answer,
            )
        assertTrue(frame(call) in 630000..640 * 1024)
        val base = user.with("text", "")
        val large = base.with("text", "x".repeat(1024 * 1024 - base.toString().length))
        val page = buildJsonObject {
            put("items", JsonArray(List(8) { large }))
            put("older", false)
        }
        assertEquals(
            8 * 1024 * 1024,
            SessionMethods.fetch.result(page).items.sumOf { it.encodedBytes },
        )
        assertTrue(encodeMessage(Reply.Success(1, page)).size < 16 * 1024 * 1024)
    }

    @Test
    fun callBoundsIncludeSafeCursorsAndJavaScriptWhitespace() {
        fun refused(block: () -> Unit) {
            assertThrows(IllegalArgumentException::class.java, block)
        }
        val id = "😀".repeat(200)
        assertEquals(id, fetchTimeline(id, MAX_SAFE_INTEGER).params.str("session"))
        refused { fetchTimeline(id + "x") }
        refused { fetchTimeline("s", 0) }
        refused { fetchTimeline("s", MAX_SAFE_INTEGER + 1) }
        refused { subscribeTimeline("s", Cursor("", 0)) }
        refused { subscribeTimeline("s", Cursor("e".repeat(101), 0)) }
        refused { subscribeTimeline("s", Cursor("e", -1)) }
        refused { subscribeTimeline("s", Cursor("e", MAX_SAFE_INTEGER + 1)) }
        refused { startSession("p", "Agent") }
        refused { startSession("p", "a".repeat(65)) }
        refused { sendMessage("s", "\uFEFF\u3000\t\n") }
        refused { sendMessage("s", "x".repeat(100001)) }
        assertTrue(validMessage("\u001c"))
        assertTrue(validMessage("😀".repeat(100000)))
    }

    @Test
    fun agentFieldsAndEnforcersStillRequireValidShapes() {
        val agent =
            ExportedExamples.table("methods")
                .obj("agents.list")
                .objects("result")
                .first()
                .objects("agents")
                .first()
        fun read(a: JsonObject) =
            SessionMethods.agents
                .result(buildJsonObject { put("agents", JsonArray(listOf(a))) })
                .single()
        for (field in listOf("version", "name", "state", "id", "message")) broken {
            read(agent.without(field))
        }
        broken { read(agent.with("id", "UPPER")) }
        broken { read(agent.with("id", "a".repeat(65))) }
        val mode = buildJsonObject {
            put("mode", "ask")
            put("enforcedBy", "agent")
        }
        for (field in listOf("mode", "enforcedBy")) {
            for (value in listOf("", "x".repeat(65))) broken {
                read(agent.with("permissionModes", JsonArray(listOf(mode.with(field, value)))))
            }
        }
        val caps = buildJsonObject {
            put("steer", true)
            put("later", JsonNull)
        }
        assertTrue(read(agent.with("capabilities", caps)).steer)
    }

    @Test
    fun directoryAndStartShareTheSessionHoldReader() {
        val raw =
            ExportedExamples.table("methods")
                .obj("sessions.start")
                .objects("result")
                .first()
                .obj("session")
        val hold = buildJsonObject {
            put("reason", "Check")
            put("until", 123)
        }
        val entity =
            raw.with("kind", "session")
                .with("seq", JsonPrimitive(1))
                .with("data", raw.obj("data").with("hold", hold))
        val event = buildJsonObject {
            put("epoch", "e")
            put("previous", 0)
            put("seq", 1)
            put("entities", JsonArray(listOf(entity)))
        }
        val data =
            readDirectoryChange(Fields(event, "data")).entities.single().data as EntityData.Session
        assertEquals(SessionHold("Check", 123), data.hold)
    }

    @Test
    fun answeredApprovalLabelsHaveTheirOwnBound() {
        val approved = itemExamples.first { "choice" in it }
        bound(100) { approved.with("choice", approved.obj("choice").with("label", it)) }
    }

    @Test
    fun aRequestSaysWhatWillHappenAndHowFarAYesReaches() {
        val asked = itemExamples.first { "asks" in it.toString() }
        val details = (asked.item().content as ItemContent.Request).details
        details as RequestDetails.Approval
        assertEquals("Install the package zod?", details.asks)
        assertEquals(ChoiceReach.entries + null, details.choices.map { it.reach })
        assertEquals("In this folder", details.choices[3].words)
        val newer = asked.toString().replace("\"turn\"", "\"week\"")
        val read = Json.parseToJsonElement(newer).jsonObject.item().content as ItemContent.Request
        assertNull((read.details as RequestDetails.Approval).choices[1].reach)
    }

    @Test
    fun aRequestSaysWhenItOnlyReadsOrEditsFiles() {
        fun marked(mark: String) =
            itemExamples
                .first { mark in it.toString() }
                .let { (it.item().content as ItemContent.Request).details }
                .let { it as RequestDetails.Approval }
        val read = marked("\"reads\"")
        assertEquals("/home/ada/types/zod.d.ts", read.reads)
        assertEquals(listOf(null, true), listOf(read.edits, read.outside))
        val edit = marked("\"edits\"")
        assertNull(edit.reads)
        assertEquals(listOf(true, null), listOf(edit.edits, edit.outside))
    }

    @Test
    fun aRequestNamesTheMissionThatAYesWritesTo() {
        val asked = itemExamples.first { "\"message\":{" in it.toString() }
        fun read(details: JsonObject) =
            (asked.with("details", details).item().content as ItemContent.Request).details
                as RequestDetails.Approval
        val details = asked.obj("details")
        val message = details.obj("message")
        assertEquals(
            MessageTarget(message.str("mission"), "The website"),
            read(details).message,
        )
        for (broken in
            listOf(
                JsonNull,
                JsonPrimitive("The website"),
                message.with("mission", "../shop"),
                message.with("title", " "),
                message.with("title", "a\nb"),
                message.with("title", "x".repeat(MissionLimits.TITLE + 1)),
                JsonObject(message - "title"),
            )) assertNull(read(details.with("message", broken)).message)
        assertNull(read(JsonObject(details - "message")).message)
    }

    @Test
    fun onlyARefusalSaysWhatToDoInstead() {
        val refused = itemExamples.first { "instead" in it }
        assertEquals(
            "Use the validator we already have",
            (refused.item().content as ItemContent.Request).instead,
        )
        val choice = refused.obj("choice")
        unknown(refused.with("choice", choice.with("allows", JsonPrimitive(true))))
        val details = (refused.item().content as ItemContent.Request).details
        assertTrue(Answer.Approval("deny", "Use pnpm").matches(details))
        assertFalse(Answer.Approval("allow-once", "Use pnpm").matches(details))
        assertFalse(Answer.Approval("deny", " ").matches(details))
    }

    @Test
    fun anAnswerSendsIdsAndReadsFileDetails() {
        val file = Attachment("notes", AttachmentKind.FILE, "Plan.txt", 4, null)
        val answer = Answer.Questions(listOf(QuestionAnswer(emptyList(), null, listOf(file))))
        val sent = answer.json().objects("answers").single()
        assertEquals(JsonArray(listOf(JsonPrimitive("notes"))), sent["attachments"])
        val stored = buildJsonObject {
            put("id", file.id)
            put("kind", "file")
            put("name", file.name)
            put("size", file.size)
            put("mediaType", JsonNull)
        }
        val read = sent.with("attachments", JsonArray(listOf(stored)))
        assertEquals(answer.answers.single(), readQuestionAnswer(Fields(read, "answer")))
    }

    @Test
    fun aReaderCannotRewriteQuestionsOrAnswers() {
        val request = itemExamples.first { "answers" in it }.item().content as ItemContent.Request
        val questions = (request.details as RequestDetails.Questions).questions
        val answers = checkNotNull(request.answers)
        for (list in
            listOf(questions, questions.first().options, answers, answers.first().chosen)) {
            assertThrows(UnsupportedOperationException::class.java, (list as MutableList<*>)::clear)
        }
    }

    @Test
    fun answeredQuestionLabelsHaveTheirOwnBound() {
        val answered = itemExamples.first { "answers" in it }
        val answers = answered.objects("answers")
        bound(200) { label ->
            val first = answers.first().with("chosen", JsonArray(listOf(JsonPrimitive(label))))
            answered.with("answers", JsonArray(listOf(first) + answers.drop(1)))
        }
    }
}
