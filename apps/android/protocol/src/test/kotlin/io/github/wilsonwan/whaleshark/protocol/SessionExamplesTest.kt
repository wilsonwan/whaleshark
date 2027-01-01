package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

internal fun JsonObject.objects(name: String) =
    getValue(name).jsonArray.map { it.jsonObject }.also { assertTrue(name, it.isNotEmpty()) }

internal fun JsonObject.str(name: String) = getValue(name).jsonPrimitive.content

internal fun JsonObject.num(name: String) = getValue(name).jsonPrimitive.long

internal fun JsonObject.flag(name: String) = getValue(name).jsonPrimitive.boolean

internal fun JsonObject.obj(name: String) = getValue(name).jsonObject

internal fun JsonObject.item() = readItem(Fields(this, "item"))

internal fun JsonObject.with(name: String, value: JsonElement) = JsonObject(this + (name to value))

internal fun JsonObject.with(name: String, value: String) = with(name, JsonPrimitive(value))

internal val itemExamples
    get() = ExportedExamples.root.objects("items")

class SessionExamplesTest {
    @Test
    fun gitStatusKeepsLocalAbsoluteFoldersAndRoots() {
        val status = ExportedExamples.table("methods").obj("git.status").objects("result").first()
        fun read(folder: String, root: String): GitStatus {
            val repo = status.obj("repository").with("root", root)
            val json = status.with("folder", folder).with("repository", repo)
            return readGitStatus(Fields(json, "result"))
        }
        for (path in listOf("/home/code", "//a/b\\c", "C:\\Code", "d:/Code", "\\\\?\\C:\\Code")) {
            val result = read(path, path)
            assertEquals(path, result.folder)
            assertEquals(path, result.repository?.root)
        }
        for (path in
            listOf(
                "Code",
                "C:Code",
                "\\Code",
                "~/Code",
                "~\\Code",
                "\\\\host\\share",
                "\\\\.\\C:\\Code",
                "\\\\?\\C:\\..\\Code",
                "/" + "a".repeat(4096),
            )) {
            assertThrows(JsonReadException::class.java) { read(path, "/code") }
            assertThrows(JsonReadException::class.java) { read("/code", path) }
        }
    }

    @Test
    fun protectedValuesNeverAppearInTheRequestDescriptionOrReplyErrors() {
        val secret = MessageSecret("TOKEN", "a made up value")
        for (call in
            listOf(
                sendWithSecrets(
                    "s",
                    "use 🔒TOKEN",
                    "80bc97bd-fa23-4e55-a004-42237331e603",
                    null,
                    emptyList(),
                    listOf(secret),
                ),
                setProjectSecret("p", secret.name, secret.value, true),
            )) {
            val request = Request(1L, call.method.name, call.params)
            assertTrue(request.secret)
            assertTrue(secret.value !in request.toString())
        }
    }

    @Test
    fun findJoinsSoftWrapsOnlyInsideMarkdownParagraphs() {
        val text =
            "A line\nwrapped here\r\n  again\n\n## Title\nNext  \nline\n- one\n- two\n~~~\na\nb\n~~~"
        val content = ItemContent.Agent("Helper", null, text, false)
        val words = timelineWords(TimelineItem("a", 1, 2, 3, content, 0)).single()
        assertEquals("A line wrapped here again\n\nTitle\nNext  \nline\none\ntwo\n\na\nb\n", words)
        assertEquals(listOf(2), occurrences(words, "line wrapped").toList())
    }

    @Test
    fun findJoinsWrappedLinesWithinEachListItemAndQuoteParagraph() {
        val text =
            "- item one\n  wrapped here\n- next\n10. step ten\n    continued\n11. end\n" +
                "> quote a\n> quote b\n>\n> another  \n> line\n\n~~~\n> raw\n- code\n~~~"
        val content = ItemContent.Agent("Helper", null, text, false)
        val words = timelineWords(TimelineItem("a", 1, 2, 3, content, 0)).single()
        assertEquals(
            "item one wrapped here\nnext\nstep ten continued\nend\nquote a quote b\n\nanother  \nline\n\n\n> raw\n- code\n",
            words,
        )
    }

    @Test
    fun findReadsPunctuationAndDisplayedTextInOrder() {
        val content =
            ItemContent.Agent("Helper", null, "A **reef** [map](hidden)\n~~~\n*raw*\n~~~", false)
        val words = timelineWords(TimelineItem("a", 1, 2, 3, content, 0)).single()
        assertEquals("port map", toolOutputText("old\r\u001b[31mport\u001b[0m map").text)
        assertEquals(listOf(2), occurrences(words, "REEF map").toList())
        assertEquals(listOf(0, 2), occurrences("a.a.a", "A.").toList())
        assertEquals(1, occurrences(words, "*raw*").count())
        assertEquals(0, occurrences(words, "hidden").count())
        assertThrows(IllegalArgumentException::class.java) { findTimeline("s", "  ") }
        assertThrows(IllegalArgumentException::class.java) { findTimeline("s", "a".repeat(201)) }
        assertEquals("timeline.find", findTimeline("s", "🐋".repeat(200)).method.name)
    }

    @Test
    fun subagentStepsKeepUnicodeLabelsAndRejectExcess() {
        val old = itemExamples.first { it.str("kind") == "subagent" && it.str("status") == "done" }
        assertNull((old.item().content as ItemContent.Subagent).steps)
        val label = "🐋".repeat(200)
        val task = "🐋".repeat(4000)
        val step = buildJsonObject {
            put("label", label)
            put("status", "done")
        }
        val full =
            old.with("task", task)
                .with("steps", JsonArray(List(64) { step }))
                .with("stepsCut", JsonPrimitive(true))
        val content = full.item().content as ItemContent.Subagent
        assertEquals(task, content.task)
        assertTrue(content.stepsCut)
        assertEquals(List(64) { SubagentStep(label, SubagentStatus.DONE) }, content.steps)
        for (bad in
            listOf(
                full.with("task", task + "x"),
                full.with("steps", JsonArray(List(65) { step })),
                full.with("steps", JsonArray(listOf(step.with("label", label + "x")))),
                full.with("steps", JsonArray(listOf(step.with("status", "unknown")))),
                full.with("stepsCut", JsonPrimitive(false)),
            )) assertEquals(ItemContent.Unknown, bad.item().content)
    }

    @Test
    fun linkedFileLimits() {
        val path = "/" + "a".repeat(ProtocolLimits.MAX_PATH_LENGTH - 1)
        assertEquals("files.readLinked", readLinkedFile("s", "i", path).method.name)
        for (bad in
            listOf(
                path + "a",
                "relative",
                "//remote/file",
                "/dir/../file",
                "/.git/config",
            )) assertThrows(IllegalArgumentException::class.java) { readLinkedFile("s", "i", bad) }
        assertThrows(IllegalArgumentException::class.java) { readLinkedFile("s", "i", path, -1) }
        assertThrows(IllegalArgumentException::class.java) { readLinkedFile("s", "", path) }
    }

    @Test
    fun thePhoneReadsBothBrowserNoticesWithoutFollowingTheDesktopPage() {
        val notice = itemExamples.first { it.str("kind") == "notice" }
        val opened = "The agent opened a page on port 5050 in Browser."
        val ended = "The agent stopped using its browser page."
        assertEquals(
            ItemContent.Notice(opened),
            notice.with("text", opened).with("browserPage", "a".repeat(32)).item().content,
        )
        assertEquals(ItemContent.Notice(ended), notice.with("text", ended).item().content)
    }

    @Test
    fun noticesCountUnicodeCodePoints() {
        val notice = itemExamples.first { it.str("kind") == "notice" }
        for (size in listOf(0, 1, 4000, 4001)) {
            val text = "🐋".repeat(size)
            val expected = if (size in 1..4000) ItemContent.Notice(text) else ItemContent.Unknown
            assertEquals(expected, notice.with("text", text).item().content)
        }
    }

    @Test
    fun onlyAnsweredAndDismissedQuestionsKeepTheAnsweringSession() {
        val answered = itemExamples.first { it.str("id") == "item-45" }
        val dismissed = itemExamples.first { it.str("id") == "item-47" }
        val by = answered.obj("answeredBy")
        fun read(item: JsonObject) = item.item().content as ItemContent.Request
        assertEquals(AnsweredBy(by.str("session")), read(answered).answeredBy)
        assertNull(read(dismissed).answeredBy)
        for (item in listOf(answered, dismissed)) {
            val personal = read(JsonObject(item - "answeredBy"))
            assertNull(personal.answeredBy)
            for (id in listOf("unknown-session", "🐋".repeat(200))) {
                val attributed = item.with("answeredBy", by.with("session", id))
                assertEquals(personal.copy(answeredBy = AnsweredBy(id)), read(attributed))
            }
        }
        for (seq in listOf(33, 44, 49, 55)) {
            val item = itemExamples.first { it.str("id") == "item-$seq" }
            assertEquals(read(item), read(item.with("answeredBy", by)))
        }
    }

    @Test
    fun anUnreadableAnsweringSessionLeavesTheConversationIntact() {
        val answered = itemExamples.first { it.str("id") == "item-45" }
        val dismissed = itemExamples.first { it.str("id") == "item-47" }
        val next = itemExamples.first { it.str("id") == "item-61" }
        val by = answered.obj("answeredBy")
        val change = ExportedExamples.table("events").objects("timeline.changed").first()
        fun unidentified(item: JsonObject) =
            (item.item().content as ItemContent.Request).copy(answeredBy = AnsweredBy(null))
        val expected = listOf(unidentified(answered), unidentified(dismissed), next.item().content)
        for (bad in
            listOf(
                JsonNull,
                JsonPrimitive("agent"),
                JsonObject(emptyMap()),
                by.with("session", JsonNull),
                by.with("session", JsonPrimitive(42)),
                by.with("session", ""),
                by.with("session", "🐋".repeat(201)),
            )) {
            val items = buildJsonArray {
                add(answered.with("answeredBy", bad))
                add(dismissed.with("answeredBy", bad))
                add(next)
            }
            val read = readTimelineChange(change.with("items", items))
            assertEquals(expected, read.items.map { it.content })
        }
        val broken = answered.with("answeredBy", JsonNull).with("answers", JsonArray(emptyList()))
        assertEquals(ItemContent.Unknown, broken.item().content)
    }

    @Test
    fun aSuggestedThreadMayHaveOneLineOfUpTo200Characters() {
        val line = itemExamples.first { it["act"] == JsonPrimitive("suggested") }
        val thread = line.objects("threads").first()
        fun read(about: String) =
            line.with("threads", JsonArray(listOf(thread.with("about", about)))).item().content
        val long = "🐋".repeat(200)
        assertEquals(long, (read(long) as ItemContent.Threads).threads.single().about)
        for (bad in listOf("", "$long.", "Two\nlines")) assertEquals(ItemContent.Unknown, read(bad))
    }

    @Test
    fun theFirstMessageOfASuggestionSaysWhetherItsTaskWasChanged() {
        val marked = itemExamples.filter { "suggestion" in it }
        fun read(item: JsonObject) = (item.item().content as ItemContent.User).suggestion
        assertEquals(listOf(false, true), marked.map { read(it)?.changed })
        val later = buildJsonObject { put("later", 1) }
        assertEquals(StartedSuggestion(false), read(marked.first().with("suggestion", later)))
    }

    @Test
    fun aLineAboutThreadsHoldsOneToTwentyOfThem() {
        val line = itemExamples.first { it.str("kind") == "threads" }
        val thread = line.objects("threads").first()
        fun read(threads: List<JsonObject>) = line.with("threads", JsonArray(threads)).item()
        assertEquals(20, (read(List(20) { thread }).content as ItemContent.Threads).threads.size)
        val long = thread.with("title", "🐋".repeat(201))
        for (bad in listOf(emptyList(), List(21) { thread }, listOf(long))) assertEquals(
            ItemContent.Unknown,
            read(bad).content,
        )
        assertEquals(ItemContent.Unknown, line.with("act", "Put aside").item().content)
    }

    private fun compareItem(raw: JsonObject, item: TimelineItem) {
        assertEquals(raw.str("id"), item.id)
        assertEquals(raw.num("seq"), item.seq)
        assertEquals(raw.num("rev"), item.rev)
        assertEquals(raw.num("time"), item.time)
        val kind = raw.str("kind")
        assertNotEquals(raw.str("id"), ItemContent.Unknown, item.content)
        when (val c = item.content) {
            ItemContent.Unknown -> Unit
            is ItemContent.Compaction -> compareFields(raw, c)
            is ItemContent.SessionMove -> compareFields(raw, c)
            is ItemContent.AgentSwitch -> compareFields(raw, c)
            is ItemContent.Subagent -> compareFields(raw, c)
            is ItemContent.Page -> compareFields(raw, c)
            is ItemContent.Build -> compareFields(raw, c)
            is ItemContent.Proof -> compareFields(raw, c)
            is ItemContent.Threads -> compareFields(raw, c)
            is ItemContent.Notice ->
                assertEquals(
                    ItemContent.Notice(
                        raw.str("text"),
                        "startsTurn" in raw,
                        raw["rules"]?.jsonObject?.let {
                            RulesChange(
                                it.str("change"),
                                it.str("added"),
                                it.str("removed"),
                                it.getValue("undone").jsonPrimitive.boolean,
                            )
                        },
                    ),
                    c,
                )
            is ItemContent.User -> {
                assertEquals("user", kind)
                compareFields(raw["automatic"], c.automatic)
                compareFields(raw["automaticId"], c.automaticId)
                compareFields((raw["from"] as? JsonObject)?.get("session"), c.from)
                compareFields(raw["news"], c.news)
                assertEquals("turn" in raw, c.startsTurn)
                assertEquals(raw.str("text"), c.text)
                compareFields(raw["attachments"] ?: JsonArray(emptyList()), c.attachments)
            }
            is ItemContent.Thinking ->
                assertEquals(ItemContent.Thinking(raw.str("text"), raw.flag("streaming")), c)
            is ItemContent.Agent ->
                assertEquals(
                    ItemContent.Agent(
                        raw.str("author"),
                        raw["model"]?.jsonPrimitive?.contentOrNull,
                        raw.str("text"),
                        raw.flag("streaming"),
                    ),
                    c,
                )
            is ItemContent.TurnEnd -> {
                assertEquals(raw.str("outcome"), c.outcome.name.lowercase())
                assertEquals(raw["error"]?.jsonPrimitive?.content, c.error)
                compareFields(raw["signedOut"], c.signedOut)
                assertEquals("untrusted" in raw, c.untrusted)
                compareFields(raw["limit"], c.limit)
                assertEquals(raw["why"]?.jsonPrimitive?.content, c.why)
                assertEquals(raw["stoppedBy"]?.jsonPrimitive?.content, c.stoppedBy?.wire)
            }
            is ItemContent.ToolRun -> {
                assertEquals(raw.str("status"), c.status.name.lowercase())
                assertEquals(raw["duration"]?.jsonPrimitive?.longOrNull, c.duration)
                val tool = raw.obj("tool")
                assertEquals(tool.str("kind"), c.tool.javaClass.simpleName.lowercase())
                compareFields(tool, c.tool)
            }
            is ItemContent.Request -> {
                assertEquals(raw.obj("details").str("kind"), c.details.kind)
                compareFields(raw, c)
            }
        }
    }

    private fun compareFigures(raw: JsonObject, figures: UsageFigures) {
        for ((key, value) in
            listOf(
                "input" to figures.input,
                "output" to figures.output,
                "cacheRead" to figures.cacheRead,
                "cacheWrite" to figures.cacheWrite,
                "reportedCostMicros" to figures.reportedCostMicros,
                "estimatedCostMicros" to figures.estimatedCostMicros,
                "unpricedTokens" to figures.unpricedTokens,
            )) assertEquals(raw.getValue(key).jsonPrimitive.content, value.toString())
        assertEquals(raw.num("turns"), figures.turns)
        assertEquals(raw.str("priced"), figures.priced.name.lowercase())
    }

    private fun withWaiting(run: JsonObject) =
        run.with("waiting", run["waiting"] ?: JsonPrimitive(false))

    private fun withUnattended(agent: JsonObject): JsonObject {
        val setup = agent["setup"] as? JsonObject ?: return agent
        val install = setup["install"] as? JsonObject ?: return agent
        val unattended = install["unattended"] ?: JsonPrimitive(false)
        return agent.with("setup", setup.with("install", install.with("unattended", unattended)))
    }

    /** Every number as a double, so that a whole one equals the same one that was read. */
    private fun numbers(raw: JsonElement): JsonElement =
        when (raw) {
            is JsonObject -> JsonObject(raw.mapValues { (_, value) -> numbers(value) })
            is JsonArray -> JsonArray(raw.map(::numbers))
            is JsonPrimitive ->
                raw.takeIf { it.isString } ?: raw.doubleOrNull?.let(::JsonPrimitive) ?: raw
        }

    private fun written(parts: PartTimes) = buildJsonObject {
        for ((part, ms) in parts) put(part.name.lowercase(), ms)
    }

    private fun written(bins: List<LengthCount>) =
        JsonArray(bins.map { (bin, count) -> written(bin.toDouble() to count) })

    private fun written(pair: Pair<Double, Double>) = buildJsonArray {
        add(pair.first)
        add(pair.second)
    }

    private fun written(finding: Finding) = buildJsonObject {
        put("title", finding.title)
        put("ask", finding.ask)
        when (finding) {
            is Finding.Failed -> {
                put("kind", "failed")
                put("why", finding.why.name.lowercase())
                put("count", finding.count.toDouble())
                put("before", finding.before.toDouble())
                put("first", finding.first.toDouble())
                put("last", finding.last.toDouble())
                finding.cause?.let { put("cause", it) }
            }
            is Finding.Slower -> {
                put("kind", "slower")
                put("part", finding.part.name.lowercase())
                put("now", finding.now)
                put("before", finding.before)
                finding.since?.let { put("since", it.toDouble()) }
            }
        }
    }

    private fun written(thing: MeasuredThing) = buildJsonObject {
        put("key", thing.key)
        put("name", thing.name)
        put("count", thing.count)
        put("usual", thing.usual)
        put("slow", thing.slow)
        put("bins", written(thing.bins))
        putJsonArray("line") {
            for (one in thing.line) if (one == null) add(JsonNull)
            else
                addJsonObject {
                    put("ms", one.ms)
                    put("count", one.count)
                }
        }
        thing.before?.let {
            putJsonObject("before") {
                put("usual", it.usual)
                put("bins", written(it.bins))
            }
        }
        thing.slower?.let {
            putJsonObject("slower") {
                put("name", it.name)
                put("times", it.times)
            }
        }
    }

    private fun written(turn: LongTurn) = buildJsonObject {
        put("session", turn.session)
        put("start", turn.start.toDouble())
        put("ms", turn.ms)
        put("running", turn.running)
        put("parts", written(turn.parts))
        putJsonArray("steps") {
            for (step in turn.steps) addJsonObject {
                put("part", step.part.name.lowercase())
                put("name", step.name)
                put("ms", step.ms)
                put("bars", JsonArray(step.bars.map(::written)))
            }
        }
    }

    private fun written(report: DiagnosticsReport): JsonElement = buildJsonObject {
        put("from", report.from.toDouble())
        put("to", report.to.toDouble())
        report.recordFrom?.let { put("recordFrom", it.toDouble()) }
        put("compared", report.compared)
        put("findings", JsonArray(report.findings.map(::written)))
        putJsonArray("columns") {
            for (column in report.columns) addJsonObject {
                put("start", column.start.toDouble())
                put("parts", written(column.parts))
            }
        }
        put("things", JsonArray(report.things.map(::written)))
        put("turns", JsonArray(report.turns.map(::written)))
    }

    private fun compareFields(raw: JsonElement?, value: Any?) {
        when (value) {
            null -> assertTrue("$raw", raw == null || raw == JsonNull)
            is JsonObject -> assertEquals(raw, value)
            is String -> assertEquals(JsonPrimitive(value), raw)
            is Number -> assertEquals(JsonPrimitive(value), raw)
            is NoticeSubject -> assertEquals(JsonPrimitive(value.id), raw)
            is Boolean -> assertEquals(JsonPrimitive(value), raw)
            is Map<*, *> -> {
                val fields = raw?.jsonObject ?: JsonObject(emptyMap())
                assertEquals(fields.keys, value.keys)
                value.forEach { (key, item) -> compareFields(fields[key], item) }
            }
            is SetupAction -> assertEquals(JsonPrimitive(value.wire), raw)
            is Enum<*> -> assertEquals(JsonPrimitive(value.name.lowercase().replace('_', '-')), raw)
            is List<*> -> {
                val list = checkNotNull(raw).jsonArray
                assertEquals(list.size, value.size)
                list.forEachIndexed { i, element -> compareFields(element, value[i]) }
            }
            else -> {
                val fields = checkNotNull(raw).jsonObject
                value.javaClass.declaredFields
                    .filterNot { java.lang.reflect.Modifier.isStatic(it.modifiers) }
                    .forEach {
                        it.isAccessible = true
                        val field = it.get(value)
                        val source =
                            when {
                                value is SessionNotice && it.name == "subject" ->
                                    listOf("change", "guest", "schedule", "session")
                                        .firstNotNullOf(fields::get)
                                value is PullReading && it.name == "supportsWatch" ->
                                    JsonPrimitive("watch" in fields)
                                value is WorktreeSetup && it.name == "waitForSetup" ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                value is ItemContent.Subagent &&
                                    it.name in listOf("stepsCut", "awaited") ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                value is FullWatch && it.name == "summary" -> fields
                                field is ToolOutput ||
                                    field is ForgeTask ||
                                    it.name == "summary" &&
                                        (value is PullDetail || value is RunDetail) -> fields
                                value is PullResult && it.name == "pull" -> fields["pullRequest"]
                                value is ForgeReview && it.name == "cut" ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                value is PullViewer && it.name == "canRequestReviews" ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                value is StartedSuggestion && it.name == "changed" ->
                                    fields["changed"] ?: JsonPrimitive(false)
                                value is MissionNews && it.name in listOf("threads", "files") ->
                                    fields[it.name] ?: JsonArray(emptyList())
                                value is MissionNews && it.name == "moreFiles" ->
                                    fields[it.name] ?: JsonPrimitive(0)
                                value is QuestionAnswer && it.name == "attachments" ->
                                    fields[it.name] ?: JsonArray(emptyList())
                                value is FoundFiles && it.name == "folders" ->
                                    fields[it.name] ?: JsonArray(emptyList())
                                value is PullDetail &&
                                    it.name in listOf("requestedTeams", "chain") ->
                                    fields[it.name] ?: JsonArray(emptyList())
                                value is PullDetail && it.name == "checks" ->
                                    fields.obj("checks")["items"]
                                value is PullDetail && it.name == "truncated" ->
                                    fields.obj("checks")["truncated"]
                                value is ForgeDiff && it.name == "hidden" ->
                                    fields["shown"]?.takeUnless { shown ->
                                        shown == JsonPrimitive(true)
                                    }
                                (value is AgentModel || value is EntityData.Session) &&
                                    it.name == "fast" -> fields["fast"] ?: JsonPrimitive(false)
                                value is EntityData.Session && it.name == "kept" ->
                                    fields["kept"] ?: JsonPrimitive(false)
                                value is AgentCommand &&
                                    it.name in listOf("skill", "canInsertText") ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                value is EntityData.Project &&
                                    it.name in listOf("apart", "withoutFolder", "archived") ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                value is GitEntry && it.name == "leftOut" ->
                                    fields["leftOut"] ?: JsonPrimitive(false)
                                value is ForgePull && it.name == "fromFork" ->
                                    fields["fromFork"] ?: JsonPrimitive(false)
                                (value is ForgeIssue || value is ForgeDetail) &&
                                    it.name == "startedSessions" ->
                                    fields["startedSessions"] ?: JsonArray(emptyList())
                                value is SignInOffer && it.name == "apiKeys" ->
                                    JsonPrimitive("providerMethods" in fields)
                                value is SignInOffer && it.name == "commonProviders" ->
                                    fields["commonProviders"] ?: JsonArray(emptyList())
                                value is SignInOffer && it.name == "steps" ->
                                    fields["steps"] ?: JsonPrimitive(false)
                                value is CommonProvider && it.name == "apiKey" ->
                                    fields["apiKey"] ?: JsonPrimitive(false)
                                value is Agent && it.name == "signInUnknown" ->
                                    fields["signInUnknown"] ?: JsonPrimitive(false)
                                value is AgentModel && it.name == "added" ->
                                    fields["added"] ?: JsonPrimitive(false)
                                value is EntityData.Session && it.name == "ultracode" ->
                                    fields["ultracode"] ?: JsonPrimitive(false)
                                value is EntityData.Session &&
                                    it.name in
                                        listOf("hasRunningSubagents", "unconfirmedCommands") ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                value is EntityData.Session && it.name == "plan" ->
                                    fields["plan"] ?: JsonArray(emptyList())
                                (value is MoveChoice || value is MovePreview) &&
                                    it.name in listOf("fast", "ultracode") ->
                                    fields[it.name] ?: JsonPrimitive(false)
                                (value is MovePreview || value is MoveTicket) &&
                                    it.name == "children" ->
                                    fields["children"] ?: JsonArray(emptyList())
                                value is EntityData.Project && it.name == "secretVariables" ->
                                    JsonArray(
                                        fields["env"]
                                            ?.jsonArray
                                            .orEmpty()
                                            .filter { row ->
                                                row.jsonObject["secret"] == JsonPrimitive(true)
                                            }
                                            .map { row -> row.jsonObject.getValue("name") }
                                    )
                                value is EntityData.Project && it.name == "variables" ->
                                    JsonArray(
                                        fields["env"]?.jsonArray?.map { row ->
                                            row.jsonObject.getValue("name")
                                        } ?: emptyList()
                                    )
                                value is EntityData.Project && it.name == "env" ->
                                    fields["env"] ?: JsonArray(emptyList())
                                value is EnvironmentVariable && it.name == "others" ->
                                    JsonObject(fields - "name" - "value" - "secret")
                                value is SignInOffer && it.name == "canAdd" ->
                                    fields["providerMethods"]?.jsonObject?.get("canAdd")
                                        ?: JsonPrimitive(false)
                                value is EntityData.Session &&
                                    it.name == "search" &&
                                    field != null -> {
                                    // An older server sends only the branch of the worktree.
                                    val search = fields["search"] as? JsonObject
                                    val worktree = fields["worktree"] as? JsonObject
                                    buildJsonObject {
                                        put(
                                            "branch",
                                            search?.get("branch")
                                                ?: worktree?.get("branch")
                                                ?: JsonNull,
                                        )
                                        put(
                                            "links",
                                            search?.get("links") ?: JsonArray(emptyList()),
                                        )
                                    }
                                }
                                (value is SessionMove || value is ItemContent.SessionMove) &&
                                    it.name == "computer" -> fields
                                value is EntityData.Session && it.name == "worktreeCleaned" ->
                                    (fields["worktree"] as? JsonObject)?.get("cleaned")
                                        ?: JsonPrimitive(false)
                                value is WorktreeSetup && it.name == "fromStart" ->
                                    fields["fromStart"] ?: JsonPrimitive(false)
                                value is EntityData.Session && it.name == "worktree" ->
                                    fields["worktree"]?.jsonObject?.get("state")
                                else -> fields[it.name]
                            }
                        try {
                            compareFields(source, field)
                        } catch (e: AssertionError) {
                            throw AssertionError(
                                "${value::class.simpleName}.${it.name}: ${e.message}",
                                e,
                            )
                        }
                    }
            }
        }
    }

    @Test
    fun itemsAndUnknownPairs() {
        for (raw in itemExamples) compareItem(raw, raw.item())
        for (pair in ExportedExamples.root.objects("unknownItems")) {
            val item = pair.obj("item").item()
            val expected = pair.obj("read")
            assertEquals("unknown", expected.str("kind"))
            assertEquals(expected.item().copy(encodedBytes = item.encodedBytes), item)
        }
    }

    private fun compareItems(raw: JsonObject, items: List<TimelineItem>) {
        val array = raw.getValue("items").jsonArray
        assertEquals(array.size, items.size)
        items.forEachIndexed { i, item -> compareItem(array[i].jsonObject, item) }
    }

    @Test
    fun changesGoThroughTheConnection() {
        val server = FakeServer().apply { accept() }
        val changes = mutableListOf<TimelineChange>()
        server.connection.addEventListener { changes += (it as KnownEvent.TimelineChanged).change }
        for (raw in ExportedExamples.table("events").objects("timeline.changed")) {
            server.receive(encodeMessage(Event("timeline.changed", raw.with("new", "field"))))
            val change = changes.single()
            assertEquals(raw.str("session"), change.session)
            assertEquals(raw.str("epoch"), change.epoch)
            assertEquals(raw.num("seq"), change.seq)
            assertEquals(raw.num("previous"), change.previous)
            compareItems(raw, change.items)
            changes.clear()
        }
    }

    private fun recordEntry(raw: JsonObject) =
        RecordEntry(
            Trace(raw.str("trace"), raw.str("span")),
            raw["parent"]?.jsonPrimitive?.content,
            raw.str("operation"),
            raw.num("start"),
            raw.getValue("seconds").jsonPrimitive.double,
            raw["step"]?.jsonPrimitive?.content,
            raw["session"]?.jsonPrimitive?.content,
            raw["error"]?.jsonPrimitive?.content,
            "cancelled" in raw,
            "throughHub" in raw,
        )

    private fun params(name: String, p: JsonObject): SessionCall<*>? {
        if (name.startsWith("forge.")) return forgeParams(name, p)
        fun session() = p.str("session")
        fun comparison(fields: JsonObject = p) =
            fields["comparison"]?.let {
                if (it == JsonPrimitive("auto")) GitComparison()
                else
                    GitComparison(
                        it.jsonObject.str("name"),
                        it.jsonObject["remote"]?.jsonPrimitive?.contentOrNull,
                    )
            }
        fun size() = TerminalSize(p.num("cols").toInt(), p.num("rows").toInt())
        fun target() =
            p.obj("target").let {
                if ("session" in it) FileTarget.Session(it.str("session"))
                else FileTarget.Project(it.str("project"))
            }
        fun emulatorSettings(key: String = "settings") =
            p.obj(key).let {
                EmulatorSettings(
                    EmulatorSize.valueOf(it.str("size").uppercase()),
                    it.str("version"),
                    it["memory"]?.jsonPrimitive?.content?.toInt(),
                )
            }
        fun paths() = p["paths"]?.jsonArray?.map { it.jsonPrimitive.content }
        fun mode() = PermissionMode.entries.single { it.wire == p.str("mode") }
        return when (name) {
            "pullRequests.get" -> getPullRequest(session())
            "pullRequests.generate" ->
                proposePullRequest(
                    session(),
                    p["base"]?.jsonPrimitive?.content,
                    p.flag("includeChanges"),
                )
            "pullRequests.publish" ->
                publishPullRequest(
                    session(),
                    PullPlan(
                        p.str("title"),
                        p.str("body"),
                        p.str("base"),
                        p.flag("draft"),
                        p.obj("commit").let { PullCommit(it.str("message"), it.flag("all")) },
                    ),
                )
            "pullRequests.watch" ->
                watchPullRequest(
                    session(),
                    readForgeRepository(Fields(p.obj("repository"), "repository")),
                    p.num("number"),
                    p.flag("on"),
                )
            "readAloud.subscribe" -> subscribeReadAloud()
            "readAloud.download" -> downloadReadAloud()
            "readAloud.cancelDownload" -> cancelReadAloudDownload()
            "readAloud.deleteModel" -> deleteReadAloudModel()
            "readAloud.configure" ->
                configureReadAloud(p["customAddress"]?.jsonPrimitive?.contentOrNull)
            "readAloud.setKey" -> setReadAloudKey(p.str("service"), p.str("key"))
            "readAloud.removeKey" -> removeReadAloudKey(p.str("service"))
            "readAloud.consent" ->
                consentReadAloud(
                    p.str("service"),
                    p.flag("given"),
                    p["address"]?.jsonPrimitive?.content,
                )
            "readAloud.cloudModels" -> readAloudCloudModels(p.str("service"))
            "readAloud.cloudVoices" ->
                readAloudCloudVoices(
                    p.str("service"),
                    p["model"]?.jsonPrimitive?.contentOrNull,
                )
            "readAloud.start" ->
                startReading(
                    p.str("text"),
                    p["cloud"]?.jsonObject?.let {
                        ReadingVoice.Cloud(
                            it.str("service"),
                            it["model"]?.jsonPrimitive?.contentOrNull,
                            it["voice"]?.jsonPrimitive?.contentOrNull,
                        )
                    } ?: ReadingVoice.Model(p.str("voice")),
                )
            "readAloud.next" -> if ("speed" in p) null else nextPiece(p.str("reading"))
            "readAloud.stop" -> stopReading(p.str("reading"))
            "dictation.subscribe" -> subscribeDictation()
            "dictation.unload" -> unloadDictation()
            "dictation.begin" ->
                beginDictation(
                    p["project"]?.jsonPrimitive?.content,
                    p["agent"]?.jsonPrimitive?.content,
                    p["engine"]?.jsonPrimitive?.content,
                    p["terms"]?.jsonArray?.map { term ->
                        DictationTerm(
                            term.jsonObject.str("term"),
                            term.jsonObject.getValue("heardAs").jsonArray.map {
                                it.jsonPrimitive.content
                            },
                        )
                    },
                )
            "dictation.configure" ->
                configureDictation(
                    DictationChange(
                        model = p["model"]?.jsonPrimitive?.content,
                        device = p["device"]?.jsonPrimitive?.content,
                        cleanUp = p["cleanUp"]?.jsonPrimitive?.boolean,
                        provider = p["provider"]?.jsonPrimitive?.content,
                        cloudModels =
                            p["cloudModels"]?.jsonObject?.mapValues {
                                it.value.jsonPrimitive.content
                            },
                        customAddress = p["customAddress"]?.jsonPrimitive?.contentOrNull,
                        clearsAddress = p["customAddress"] == JsonNull,
                        cloudFallback = p["cloudFallback"]?.jsonPrimitive?.boolean,
                    )
                )
            "dictation.deleteModel" -> deleteDictationModel(p.str("model"))
            "dictation.wordList" -> wordList(p["project"]?.jsonPrimitive?.contentOrNull)
            "dictation.addTerm" ->
                addTerm(
                    p["project"]?.jsonPrimitive?.contentOrNull,
                    p.str("term"),
                    p.getValue("heardAs").jsonArray.map { it.jsonPrimitive.content },
                )
            "dictation.updateTerm" ->
                updateTerm(
                    p.str("id"),
                    p["term"]?.jsonPrimitive?.content,
                    p["heardAs"]?.jsonArray?.map { it.jsonPrimitive.content },
                )
            "dictation.removeTerm" -> removeTerm(p.str("id"))
            "dictation.recommend" ->
                recommendDictation(
                    p.getValue("languages").jsonArray.map { it.jsonPrimitive.content }
                )
            "dictation.setKey" -> setDictationKey(p.str("provider"), p.str("key"))
            "dictation.consent" ->
                consentDictation(
                    p.str("provider"),
                    p.flag("given"),
                    p["address"]?.jsonPrimitive?.content,
                )
            "dictation.audio" -> dictationAudio(p.str("dictation"), p.num("seq"), p.str("pcm"))
            "dictation.skipCleanUp" -> skipDictationCleanUp(p.str("dictation"))
            "dictation.finish" -> finishDictation(p.str("dictation"))
            "dictation.cancel" -> cancelDictation(p.str("dictation"))
            "dictation.download" -> downloadDictation(p.str("model"))
            "dictation.cancelDownload" -> cancelDictationDownload(p.str("model"))
            "attachments.upload" ->
                uploadAttachment(
                    p.str("name"),
                    p.num("size"),
                    p.num("transfer").toInt(),
                    p["audio"]?.jsonPrimitive?.boolean == true,
                    p["asFile"]?.jsonPrimitive?.boolean == true,
                )
            "missions.library" -> MissionLibrary.list(p.str("id"))
            "missions.libraryRemoved" ->
                MissionLibrary.removed(
                    p.str("id"),
                    p["before"]?.jsonPrimitive?.long,
                    p["limit"]?.jsonPrimitive?.int,
                )
            "missions.libraryAdd" ->
                MissionLibrary.add(
                    p.str("id"),
                    p.str("attachment"),
                    p.str("path"),
                    p["replace"]?.jsonPrimitive?.boolean == true,
                    p["fromFolder"]?.jsonPrimitive?.boolean == true,
                )
            "missions.libraryFolder" -> MissionLibrary.makeFolder(p.str("id"), p.str("path"))
            "missions.libraryPin" ->
                MissionLibrary.pin(p.str("id"), p.str("entry"), p.flag("pinned"))
            "missions.libraryRemove" ->
                if (p.flag("removed")) MissionLibrary.remove(p.str("id"), p.str("entry"))
                else
                    MissionLibrary.bringBack(
                        p.str("id"),
                        p.str("entry"),
                        p["replace"]?.jsonPrimitive?.boolean == true,
                    )
            "folders.list" ->
                listFolders(p["path"]?.jsonPrimitive?.content, p["hidden"]?.jsonPrimitive?.boolean)
            "projects.add" -> addProject(p.str("path"))
            "projects.create" ->
                createProject(
                    p.str("name"),
                    p["parent"]?.jsonPrimitive?.content,
                    p["session"]?.jsonPrimitive?.content,
                )
            "projects.freeName" ->
                freeFolderName(p.str("name"), p["parent"]?.jsonPrimitive?.content)
            "projects.clone" ->
                cloneRepository(
                    CloneRequest(
                        p.str("url"),
                        p["parent"]?.jsonPrimitive?.content,
                        p["name"]?.jsonPrimitive?.content,
                    )
                )
            "clones.subscribe" -> subscribeClones()
            "clones.cancel" -> cancelClone(p.str("clone"))
            "projects.places" -> projectPlaces()
            "sessions.moveToFolder" ->
                moveToFolder(p.str("session"), p.str("project"), p.str("destination"))
            "sessions.continueWithoutFolder" ->
                continueWithoutFolder(p.str("session"), p.str("project"))
            "projects.missing" -> projectMissing(p.str("project"))
            "projects.relocate" ->
                relocateProject(
                    p.str("project"),
                    p.str("path"),
                    p["confirm"]?.jsonPrimitive?.content,
                )
            "projects.toTrust" -> projectToTrust(p.str("project"))
            "projects.bring" -> {
                val address = p["address"]?.jsonPrimitive?.content
                val folder = p["folder"]?.jsonPrimitive?.content
                if ((address == null) == (folder == null)) null
                else
                    bringProject(
                        address?.let(BringWay::Address)
                            ?: BringWay.Folder(requireNotNull(folderName(folder!!)))
                    )
            }
            "projects.setApart" ->
                setProjectApart(p.str("project"), p.getValue("apart").jsonPrimitive.boolean)
            "projects.reviewRepositoryCommand" ->
                reviewRepositoryCommand(
                    p.str("project"),
                    readFolderCommand(Fields(p.getValue("command").jsonObject, "command")),
                    p.getValue("allow").jsonPrimitive.boolean,
                )
            "projects.setChoices" ->
                when (p.keys - "project") {
                    setOf("icon") -> setProjectIcon(p.str("project"), p.str("icon"))
                    setOf("titleInstructions") ->
                        setProjectTitleInstructions(p.str("project"), p.str("titleInstructions"))
                    setOf("icon", "folderMark") ->
                        setProjectIcon(
                            p.str("project"),
                            p.getValue("icon").jsonPrimitive.contentOrNull,
                            p.getValue("folderMark")
                                .takeUnless { it == JsonNull }
                                ?.let { checkNotNull(readFolderMark(it)) },
                        )
                    setOf("gitText") -> {
                        val text = p.getValue("gitText").jsonObject
                        val style = GitTextStyle.of(text.str("style"))
                        setProjectGitText(
                            p.str("project"),
                            ProjectGitText(style, text.str("rules")),
                        )
                    }
                    else -> null
                }
            "projects.icons" ->
                if (p["types"] != JsonArray(projectIconTypes.map(::JsonPrimitive))) null
                else iconChoices(p.str("project"))
            "projects.setWorktreeSettings" ->
                p["worktreeByDefault"]?.let {
                    setWorktreeByDefault(p.str("project"), it.jsonPrimitive.boolean)
                }
            "projects.repositories" -> projectRepositories()
            "projects.rename" -> renameProject(p.str("id"), p.str("name"))
            "projects.setArchived" ->
                setProjectArchived(p.str("id"), p.getValue("archived").jsonPrimitive.boolean)
            "projects.setTrust" ->
                setProjectTrust(
                    p.str("project"),
                    ProjectTrust.entries.single { it.wire == p.str("trust") },
                )
            "agents.getLaunch" -> getLaunch(p.str("agent"))
            "agents.setLaunch" -> setLaunch(p.str("agent"), readLaunch(Fields(p, "params")))
            "agents.setSecret" ->
                setAgentSecret(
                    p.str("agent"),
                    p.str("name"),
                    p.getValue("value").jsonPrimitive.contentOrNull,
                    p["replace"]?.jsonPrimitive?.content,
                )
            "projects.setVariables" ->
                setProjectVariables(
                    p.str("project"),
                    Fields(p, "params").environment(),
                    p["changed"]?.jsonArray?.map { it.jsonPrimitive.content },
                )
            "projects.setSecret" ->
                setProjectSecret(
                    p.str("project"),
                    p.str("name"),
                    p.getValue("value").jsonPrimitive.contentOrNull,
                )
            "projects.removal" -> projectRemoval(p.str("id"))
            "phones.arrived" -> Phones.arrived(Base64.getDecoder().decode(p.str("oneTimeKey")))
            "phones.subscribe" -> Phones.subscribe()
            "phones.remove" -> Phones.remove(p.str("id"))
            "phones.signOutOthers" -> Phones.signOutOthers()
            "phones.introduce" ->
                Phones.introduce(
                    p.str("name"),
                    p["key"]?.jsonPrimitive?.content?.let(Base64.getDecoder()::decode),
                )
            "projects.remove" -> removeProject(p.str("id"), p["sessions"]?.jsonPrimitive?.long)
            "projects.icon" ->
                if (p["types"] != JsonArray(projectIconTypes.map(::JsonPrimitive))) null
                else projectIcon(p.str("project"), p["version"]?.jsonPrimitive?.content)
            "settings.update" ->
                if (p.keys.all { it == "displayName" || it == "displayIcon" })
                    updateIdentity(
                        p["displayName"]?.jsonPrimitive?.content,
                        p["displayIcon"]?.jsonPrimitive?.content,
                    )
                else settingsChange(p)?.let(::changeSettings)
            "settings.checkWindowsShells" -> checkWindowsShells()
            "settings.follow" ->
                followSharedSettings(
                    p.getValue("names").jsonArray.map {
                        checkNotNull(FollowedSetting.of(it.jsonPrimitive.content))
                    }
                )
            "record.add" ->
                AppRecord.call(
                    p.num("now"),
                    p.getValue("entries").jsonArray.map { recordEntry(it.jsonObject) },
                )
            "savedSettings.subscribe" -> SavedSettings.subscribe()
            "savedSettings.put" ->
                SavedSettings.put(checkNotNull(SavedSettings.changed(Event("", p))))
            "notifications.subscribe" -> subscribeNotifications()
            "titleApi.state" -> titleApiState()
            "titleApi.setKey" ->
                setTitleKey(TitleEndpoint(p.str("kind"), p.str("address")), p.str("key"))
            "titleApi.removeKey" -> removeTitleKey()
            "titleApi.check" ->
                checkTitleApi(
                    p["endpoint"]?.jsonObject?.let {
                        TitleEndpoint(it.str("kind"), it.str("address"))
                    },
                    p["key"]?.jsonPrimitive?.contentOrNull,
                    p["key"] == JsonNull,
                )
            "agents.list" -> listAgents()
            "agents.setupStart" ->
                setupStart(
                    p.str("agent"),
                    SetupAction.entries.single { it.wire == p.str("action") },
                    p["provider"]?.jsonPrimitive?.content,
                    p["apiKey"]?.jsonPrimitive?.boolean ?: false,
                )
            "agents.setupInput" ->
                if ("key" in p)
                    setupInput(p.str("run"), SetupKey.entries.single { it.wire == p.str("key") })
                else if ("choice" in p)
                    setupInput(p.str("run"), p.num("choice").toInt(), p.num("step"))
                else setupInput(p.str("run"), p.str("text"), "raw" in p)
            "agents.setupStop" -> setupStop(p.str("run"))
            "agents.setupRuns" -> setupRuns()
            "agents.acp" -> acpRegistry()
            "agents.setupProviders" ->
                when (p.str("action")) {
                    "list" -> setupProviders(p.str("agent"))
                    "add" -> {
                        val config = p.obj("provider")
                        addProvider(
                            p.str("agent"),
                            ProviderConfig(
                                config.str("id"),
                                config.str("baseUrl"),
                                config.str("api"),
                                config.getValue("models").jsonArray.map {
                                    it.jsonPrimitive.content
                                },
                            ),
                        )
                    }
                    else -> null
                }
            "sessions.commands" -> listCommands(session())
            "skills.list" -> listSkills(p.str("agent"), target())
            "skills.read" -> readSkill(p.str("agent"), target(), p.str("name"))
            "terminals.list" -> if ("target" in p && "watch" in p) listTerminals(target()) else null
            "terminals.create" -> if ("job" in p) null else createTerminal(target(), size())
            "terminals.attach" -> attachTerminal(p.str("terminal"), p.num("transfer"))
            "terminals.detach" -> detachTerminal(p.num("transfer"))
            "terminals.input" -> typeInTerminal(p.str("terminal"), p.str("data"))
            "terminals.read" -> readTerminalText(target(), p.str("terminal"))
            "terminals.resize" -> resizeTerminal(p.str("terminal"), size())
            "terminals.close" -> closeTerminal(p.str("terminal"))
            "devices.conditions" -> deviceConditions(p.num("transfer"))
            "devices.setCondition" -> {
                val change = p.obj("change")
                setDeviceCondition(
                    p.num("transfer"),
                    when (change.str("kind")) {
                        "location" ->
                            DeviceConditionChange.Location(
                                change.str("latitude").toDouble(),
                                change.str("longitude").toDouble(),
                            )
                        "fontScale" ->
                            DeviceConditionChange.FontScale(change.str("value").toDouble())
                        "appearance" -> DeviceConditionChange.Appearance(change.str("value"))
                        "network" -> DeviceConditionChange.Network(change.str("value"))
                        "folded" -> DeviceConditionChange.Folded(change.flag("value"))
                        else -> error("unknown change")
                    },
                )
            }
            "devices.helperStatus" -> deviceHelperStatus()
            "devices.setHelpers" -> setDeviceHelpers(p.flag("enabled"))
            "devices.list" -> listDevices("watch" in p)
            "devices.unwatch" -> unwatchDevices()
            "devices.attach" ->
                attachDevice(
                    p.str("device"),
                    p.num("transfer"),
                    DeviceQuality.valueOf(p.str("quality").uppercase()),
                )
            "devices.control" ->
                when (p.str("action")) {
                    "take" -> takeDesktop(p.num("transfer"))
                    "paste" -> pasteDesktop(p.num("transfer"), p.str("text"))
                    else -> null
                }
            "devices.detach" -> detachDevice(p.num("transfer"))
            "devices.giveBack" -> giveDeviceBack(p.str("device"))
            "devices.openBuild" -> openBuild(p.str("build"), p["device"]?.jsonPrimitive?.content)
            "builds.read" ->
                readBuild(
                    p.str("build"),
                    p.num("offset"),
                    p.num("length").toInt(),
                    p.num("transfer"),
                )
            "proofs.video" ->
                readProofVideo(
                    session(),
                    p.str("item"),
                    p.num("offset"),
                    p.num("length").toInt(),
                    p.num("transfer"),
                )
            "devices.start" -> startEmulator(p.str("device"))
            "devices.stop" -> stopEmulator(p.str("device"))
            "devices.create" -> createEmulator(emulatorSettings())
            "devices.change" ->
                changeEmulator(
                    p.str("device"),
                    emulatorSettings(),
                    p["expected"]?.let { emulatorSettings("expected") },
                )
            "devices.delete" -> deleteEmulator(p.str("device"))
            "devices.setAtOnce" -> setEmulatorsAtOnce(p.num("count").toInt())
            "devices.pair" -> pairPhone(p.str("code"), p["address"]?.jsonPrimitive?.content)
            "devices.connect" -> connectPhone(p.str("address"))
            "devices.moreVersions" -> listMoreVersions()
            "devices.toolsOffer" -> offerDeviceTools(p["version"]?.jsonPrimitive?.content)
            "devices.installTools" ->
                installDeviceTools(
                    p.str("offer"),
                    if ("emulator" in p) emulatorSettings("emulator") else null,
                )
            "devices.cancelTools" -> cancelDeviceTools()
            "files.readLinked" ->
                readLinkedFile(
                    session(),
                    p.str("item"),
                    p.str("path"),
                    p["offset"]?.jsonPrimitive?.long,
                    p["known"]?.jsonPrimitive?.content,
                )
            "files.list",
            "files.read",
            "files.search",
            "files.find",
            "files.locate" -> {
                val t = p.obj("target")
                val target =
                    if ("session" in t) FileTarget.Session(t.str("session"))
                    else FileTarget.Project(t.str("project"))
                val path = p["path"]?.jsonPrimitive?.content.orEmpty()
                when (name) {
                    "files.list" -> listFiles(target, path)
                    "files.read" ->
                        readFile(
                            target,
                            path,
                            p["offset"]?.jsonPrimitive?.long,
                            p["known"]?.jsonPrimitive?.content,
                        )
                    "files.search" ->
                        searchFiles(
                            target,
                            p.str("query"),
                            path,
                            p["regex"]?.jsonPrimitive?.boolean,
                            p["caseSensitive"]?.jsonPrimitive?.boolean,
                        )
                    "files.locate" ->
                        locateFiles(
                            target,
                            p.getValue("names").jsonArray.map { it.jsonPrimitive.content },
                        )
                    else -> findFiles(target, p.str("query"), folders = "folders" in p)
                }
            }
            "ports.list" -> listPorts(session())
            "ports.stop" -> stopPort(session(), p.str("stopToken"))
            "media.read" -> {
                val source = p.obj("source")
                readMedia(
                    when {
                        "attachment" in source -> MediaSource.Upload(source.str("attachment"))
                        "mission" in source ->
                            MediaSource.Kept(source.str("mission"), source.str("file"))
                        else -> MediaSource.File(source.str("session"), source.str("path"))
                    },
                    p.getValue("offset").jsonPrimitive.long,
                    p.getValue("length").jsonPrimitive.long.toInt(),
                    p["version"]?.jsonPrimitive?.content,
                )
            }
            "images.read" -> {
                val source = p.obj("source")
                val of = source.str("session")
                readImage(
                    when (source.str("kind")) {
                        "sent" -> ImageSource.Sent(of, source.str("item"), source.str("attachment"))
                        "reply" -> ImageSource.Reply(of, source.str("item"), source.str("address"))
                        "file" -> ImageSource.File(of, source.str("path"), source.str("version"))
                        "proof" ->
                            ImageSource.Proof(
                                of,
                                source.str("item"),
                                ProofPicture.entries.single { it.wire == source.str("picture") },
                            )
                        else ->
                            ImageSource.Change(
                                of,
                                source.str("path"),
                                GitSide.entries.single { it.wire == source.str("side") },
                                ChangeEnd.entries.single { it.wire == source.str("end") },
                                comparison = comparison(source),
                            )
                    },
                    p["after"]?.jsonObject?.str("version"),
                    p["after"]?.jsonObject?.getValue("offset")?.jsonPrimitive?.int ?: 0,
                    p["svg"]?.jsonPrimitive?.boolean ?: false,
                )
            }
            "pages.list" -> listPages(session())
            "pages.read" -> readPage(session(), p.str("page"), p["version"]?.jsonPrimitive?.long)
            "pages.restore" ->
                restorePage(session(), p.str("page"), p.getValue("version").jsonPrimitive.long)
            "worktrees.prepare" ->
                prepareWorktree(p.str("project"), Base.Current, p.str("preparation"))
            "worktrees.release" -> releaseWorktree(p.str("preparation"))
            "sessions.worktree" -> worktreeFolder(session())
            "sessions.worktreeSetup" -> worktreeSetup(session())
            "sessions.cancelWorktreeSetup" -> cancelWorktreeSetup(session(), p.str("attempt"))
            "sessions.setupAfterCleanup" -> setupAfterCleanup(session(), p.str("cacheCleanup"))
            "sessions.retryWorktreeSetup" -> retryWorktreeSetup(session(), p.str("attempt"))
            "sessions.cli" -> listCli()
            "sessions.continueCli" -> continueCli(p.str("id"))
            "sessions.startComparison" ->
                startComparison(
                    p.str("key"),
                    p.str("project"),
                    Base.Current,
                    p.str("text"),
                    p.objects("choices").map { row ->
                        ComparisonChoice(
                            row.str("agent"),
                            row.str("model"),
                            row["mode"]?.let { mode ->
                                PermissionMode.entries.single {
                                    it.wire == mode.jsonPrimitive.content
                                }
                            },
                        )
                    },
                )
            "sessions.start" ->
                if ("worktree" in p) null
                else
                    startSession(
                        p.str("project"),
                        p.str("agent"),
                        if ("mode" in p) mode() else null,
                        p["model"]?.jsonPrimitive?.content,
                        p["thinkingLevel"]?.jsonPrimitive?.content,
                        p["fast"]?.jsonPrimitive?.boolean == true,
                        ultracode = p["ultracode"]?.jsonPrimitive?.boolean == true,
                    )
            "copilot.agents" -> listCopilotAgents(target())
            "agents.models" ->
                listModels(
                    p.str("agent"),
                    p["refresh"]?.jsonPrimitive?.content?.let { wire ->
                        ModelsRefresh.entries.single { it.wire == wire }
                    },
                )
            "sessions.compact" -> compactSession(session())
            "sessions.setModel" ->
                setModel(
                    session(),
                    p["model"]?.jsonPrimitive?.contentOrNull,
                    p["thinkingLevel"]?.jsonPrimitive?.contentOrNull,
                    p["fast"]?.jsonPrimitive?.boolean,
                    p["ultracode"]?.jsonPrimitive?.boolean,
                )
            "sessions.suggestName" -> suggestName(session(), p.str("title"))
            "sessions.rename" -> renameSession(session(), p.str("title"))
            "sessions.keep" -> keepSession(session(), p.flag("kept"))
            "sessions.unsent" ->
                unsentSessions(
                    p.str("device"),
                    p.getValue("sessions").jsonArray.map { it.jsonPrimitive.content },
                )
            "sessions.pin" -> pinSession(session(), p.flag("pinned"))
            "sessions.setAutoArchive" -> setAutoArchive(session(), p.flag("neverAutoArchive"))
            "sessions.previewArchive" ->
                previewArchive(
                    p.flag("archiveInactive"),
                    p.num("archiveIdleDays").toInt(),
                    p.flag("archiveKeepPullRequests"),
                )
            "sessions.privateFiles" -> privateFiles(session())
            "sessions.delete" ->
                deleteSession(
                    session(),
                    "deleteFiles" in p && p.flag("deleteFiles"),
                    p["removeWorktree"]?.jsonPrimitive?.content,
                )
            "sessions.archive" -> archiveSession(session(), p.flag("archived"))
            "sessions.archived" ->
                archivedSessions(
                    p["before"]?.jsonObject?.let { ArchivePlace(it.num("at"), it.str("id")) },
                    p["query"]?.jsonPrimitive?.content,
                )
            "sessions.get" ->
                getSessions(p.getValue("sessions").jsonArray.map { it.jsonPrimitive.content })
            "sessions.search" ->
                searchConversations(
                    p.str("query"),
                    p["project"]?.jsonPrimitive?.content,
                    p["mission"]?.jsonPrimitive?.content,
                )
            "sessions.snooze" -> snoozeSession(session(), p["until"]?.jsonPrimitive?.longOrNull)
            "sessions.goOn" -> goOnAfterLimit(session(), p.flag("on"))
            "sessions.markRead" -> markRead(session(), p["seq"]?.jsonPrimitive?.long)
            "sessions.markUnread" -> markUnread(session())
            "sideChats.find" -> SideChats.find(p.str("query"))
            "sideChats.list" -> SideChats.list(session(), "archived" in p)
            "sideChats.open" ->
                SideChats.open(
                    session(),
                    p["replace"]?.jsonPrimitive?.content,
                    create = "create" in p,
                    chat = p["chat"]?.jsonPrimitive?.content,
                )
            "sideChats.received" -> SideChats.received(session(), p.str("key"))
            "sideChats.send" -> SideChats.send(p.str("chat"), p.str("text"))
            "sideChats.stop" -> SideChats.stop(p.str("chat"))
            "sideChats.delete" -> SideChats.delete(p.str("chat"))
            "sideChats.restore" -> SideChats.restore(p.str("chat"))
            "sessions.inspectMove" -> SessionMoves.inspect(session())
            "sessions.decideMove" ->
                SessionMoves.decide(session(), p.str("id"), p.str("decision"), p.str("computer"))
            "sessions.startMove" ->
                SessionMoves.start(session(), p.str("computer"), p.str("ticket"), p.flag("code"))
            "sessions.stopMove" -> SessionMoves.stop(session())
            "sessions.reclaimMove" -> SessionMoves.reclaim(session())
            "sessions.expectMove" -> {
                val wanted = p.obj("wanted")
                SessionMoves.expect(
                    p.str("computer"),
                    session(),
                    p.str("project"),
                    MoveChoice(
                        wanted.str("agent"),
                        wanted["model"]?.jsonPrimitive?.contentOrNull,
                        wanted["thinkingLevel"]?.jsonPrimitive?.contentOrNull,
                        PermissionMode.entries.single { it.wire == wanted.str("mode") },
                    ),
                    p.flag("code"),
                    p.num("bytes"),
                )
            }
            "sessions.points" -> GoingBack.points(session())
            "sessions.goBack" -> GoingBack.goBack(session(), p.str("item"), lostFilesAnswer(p))
            "sessions.undoGoBack" -> GoingBack.undo(session(), lostFilesAnswer(p))
            "sessions.copy" -> GoingBack.copy(session(), p.str("item"))
            "sessions.stop" -> stopSession(session())
            "sessions.stopSubagent" -> stopSubagent(session(), p.str("item"))
            "sessions.stopBackground" -> stopBackground(session(), p.str("id"))
            "sessions.setMode" -> setMode(session(), mode())
            "sessions.switchAgent" -> switchAgent(session(), p.str("agent"))
            "sessions.restartAgent" -> restartAgent(session())
            "folderApprovals.list" -> listFolderApprovals(p["project"]?.jsonPrimitive?.content)
            "folderApprovals.revoke" ->
                revokeFolderApprovals(p.getValue("ids").jsonArray.map { it.jsonPrimitive.content })
            "git.commits" ->
                gitCommits(p.obj("target").str("session"), p.num("offset").toInt(), comparison())
            "git.baseFiles" ->
                gitBranchChanges(
                    p.obj("target").str("session"),
                    p["commit"]?.jsonPrimitive?.content,
                    comparison(),
                    "details" in p,
                )
            "git.turnChanges" -> gitTurnChanges(session(), p["turn"]?.jsonPrimitive?.long)
            "git.turnDiff" -> gitTurnDiff(session(), p.num("turn"), p.str("path"))
            "git.stage" -> gitStage(target(), paths())
            "git.unstage" -> gitUnstage(target(), paths())
            "git.commit" -> gitCommit(target(), p.str("message"))
            "git.stop" -> gitStop(p.str("run"))
            "git.fetch" -> gitFetch(target(), p["run"]?.jsonPrimitive?.content)
            "git.pull" -> gitPull(target(), p["run"]?.jsonPrimitive?.content)
            "git.push" -> gitPush(target(), p["run"]?.jsonPrimitive?.content)
            "git.branches" -> gitBranches(target(), "forComparison" in p)
            "git.createBranch" -> gitCreateBranch(target(), p.str("name"))
            "git.switchBranch" ->
                gitSwitchBranch(target(), p.str("name"), p["remote"]?.jsonPrimitive?.contentOrNull)
            "git.repositoryOwners" -> repositoryOwners(target())
            "git.putOnGitHub" ->
                putOnGitHub(
                    target(),
                    p.str("owner"),
                    p.str("name"),
                    p.getValue("private").jsonPrimitive.boolean,
                )
            "git.startBranch" -> gitStartBranch(target(), p.str("hint"))
            "git.writeMessage" ->
                gitWriteMessage(
                    session(),
                    p["paths"]?.jsonArray?.map { it.jsonPrimitive.content },
                    p.getValue("staged").jsonPrimitive.boolean,
                )
            "git.init" -> gitInit(target())
            "git.status",
            "git.diff" -> {
                val target = target()
                if (name == "git.status") gitStatus(target)
                else if (
                    GitSide.entries.none { it.wire == p.str("side") } ||
                        "ignoreWhitespace" in p ||
                        "more" in p
                )
                    null
                else
                    gitDiff(
                        target,
                        p.str("path"),
                        GitSide.entries.single { it.wire == p.str("side") },
                        p["oldPath"]?.jsonPrimitive?.content,
                        p["commit"]?.jsonPrimitive?.content,
                        comparison(),
                    )
            }
            "usage.report" ->
                if ("project" in p || "scope" in p) null
                else
                    usageReport(
                        p.num("since"),
                        p.num("until"),
                        p["buckets"]?.jsonArray?.map { it.jsonPrimitive.long },
                        UsageGroup.entries.single { it.wire == p.str("by") },
                        p["agent"]?.jsonPrimitive?.content,
                        p.num("offset"),
                        everything = false,
                    )
            "schedules.get" -> getSchedule(p.str("id"))
            "schedules.create",
            "schedules.update" -> null
            "schedules.delete" -> deleteSchedule(p.str("id"))
            "schedules.runNow" -> runScheduleNow(p.str("id"))
            "schedules.runs" ->
                listScheduleRuns(p.str("id"), p.str("before"), p.num("limit").toInt())
            "usage.spendReset" ->
                spendReset(p.str("agent"), p.str("accountKey"), p.str("resetId"), null)
            "usage.sources" -> usageSources()
            "usage.customLimits" -> customLimits(p["refresh"]?.jsonPrimitive?.boolean == true)
            "usage.limits" -> usageLimits(p["refresh"]?.jsonPrimitive?.boolean == true)
            "computer.use" -> computerUse()
            "computer.processes" -> computerProcesses()
            "computer.stopProcess" -> stopProcess(session(), p.str("stopToken"), p.str("action"))
            "record.report" ->
                diagnosticsReport(
                    ReportRange.entries.single { it.wire == p.str("range") },
                    p.str("zone"),
                )
            "record.export" -> exportRecord(p.num("hours").toInt())
            "favorites.add" ->
                addFavorite(
                    FavoriteModel(
                        p.str("agent"),
                        p.str("model"),
                        p.str("name"),
                        p["provider"]?.jsonPrimitive?.content,
                    )
                )
            "favorites.remove" -> removeFavorite(p.str("agent"), p.str("model"))
            "sessions.sendWithSecrets" ->
                sendWithSecrets(
                    session(),
                    p.str("text"),
                    p.str("key"),
                    null,
                    emptyList(),
                    p.objects("secrets").map { MessageSecret(it.str("name"), it.str("value")) },
                )
            "projects.retiredSecrets" -> retiredSecrets(p.str("project"))
            "projects.restoreSecret" -> restoreSecret(p.str("project"), p.str("id"))
            "sessions.send" ->
                sendMessage(
                    session(),
                    p.str("text"),
                    p["delivery"]?.let { d ->
                        Delivery.entries.single { it.wire == d.jsonPrimitive.content }
                    },
                    p["attachments"]?.jsonArray?.map { it.jsonPrimitive.content },
                    p["again"] == JsonPrimitive(true),
                    key = p["key"]?.jsonPrimitive?.content,
                    replaces = p["replaces"]?.jsonPrimitive?.content,
                )
            "sessions.queue" -> readQueue(session())
            "sessions.unqueue" -> unqueueMessage(session(), p.str("entry"))
            "sessions.moveQueued" ->
                moveQueuedMessage(
                    session(),
                    p.str("entry"),
                    p.getValue("before").jsonPrimitive.contentOrNull,
                )
            "sessions.sendQueued" -> sendQueuedMessage(session(), p.str("entry"))
            "sessions.restoreQueued" -> restoreQueuedMessage(session(), p.str("entry"))
            "sessions.editQueued" ->
                editQueuedMessage(
                    session(),
                    p.str("entry"),
                    p.str("text"),
                    p["attachments"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content },
                )
            "sessions.answer" -> {
                val request = p.str("request")
                val open =
                    itemExamples
                        .map { it.item().content }
                        .filterIsInstance<ItemContent.Request>()
                        .single { it.request == request && it.outcome == RequestOutcome.OPEN }
                val a = p.obj("answer")
                val answer =
                    when (a.str("kind")) {
                        "secret" ->
                            return answerSecret(
                                session(),
                                request,
                                open.details,
                                a.getValue("value").jsonPrimitive.contentOrNull,
                            )
                        "approval" ->
                            Answer.Approval(
                                a.str("choice"),
                                a["instead"]?.jsonPrimitive?.content,
                            )
                        "trust" -> Answer.Trust(a.flag("trusted"))
                        "question" ->
                            if (a["answers"] == JsonNull) Answer.Dismiss
                            else
                                Answer.Questions(
                                    a.objects("answers").map {
                                        readQuestionAnswer(Fields(it, "answer"))
                                    }
                                )
                        else -> error("missing answer")
                    }
                answerRequest(session(), request, open.details, answer)
            }
            "timeline.subscribe" ->
                subscribeTimeline(
                    session(),
                    p["cursor"]?.jsonObject?.let { Cursor(it.str("epoch"), it.num("seq")) },
                    whole = p["whole"]?.jsonPrimitive?.boolean ?: false,
                )
            "timeline.find" ->
                findTimeline(session(), p.str("query"), p["before"]?.jsonPrimitive?.long)
            "timeline.fetch" -> fetchTimeline(session(), p["before"]?.jsonPrimitive?.long)
            "timeline.unsubscribe" -> unsubscribeTimeline(session())
            else -> error(name)
        }
    }

    @Test
    fun uploadBounds() {
        val name = "🐋".repeat(255)
        uploadAttachment(name, ProtocolLimits.MAX_FILE_BYTES.toLong(), Int.MAX_VALUE)
        uploadAttachment("🐋", 0, 1)
        for (invalid in listOf("", name + "🐋")) assertThrows(
            IllegalArgumentException::class.java
        ) {
            uploadAttachment(invalid, 1, 1)
        }
        for (invalid in listOf(-1L, ProtocolLimits.MAX_FILE_BYTES + 1L)) assertThrows(
            IllegalArgumentException::class.java
        ) {
            uploadAttachment(name, invalid, 1)
        }
        assertThrows(IllegalArgumentException::class.java) { uploadAttachment(name, 0, 0) }
    }

    @Test
    fun allMethodExamples() {
        val expected =
            setOf(
                "dictation.subscribe",
                "dictation.recommend",
                "dictation.begin",
                "dictation.audio",
                "dictation.skipCleanUp",
                "dictation.finish",
                "dictation.cancel",
                "dictation.download",
                "dictation.cancelDownload",
                "dictation.deleteModel",
                "dictation.wordList",
                "dictation.addTerm",
                "dictation.updateTerm",
                "dictation.removeTerm",
                "dictation.configure",
                "dictation.unload",
                "dictation.setKey",
                "dictation.consent",
                "readAloud.subscribe",
                "readAloud.download",
                "readAloud.cancelDownload",
                "readAloud.deleteModel",
                "readAloud.configure",
                "readAloud.setKey",
                "readAloud.removeKey",
                "readAloud.consent",
                "readAloud.cloudModels",
                "readAloud.cloudVoices",
                "readAloud.start",
                "readAloud.next",
                "readAloud.stop",
                "attachments.upload",
                "schedules.get",
                "schedules.create",
                "schedules.update",
                "schedules.delete",
                "schedules.runNow",
                "schedules.runs",
                "folders.list",
                "projects.add",
                "projects.create",
                "projects.freeName",
                "projects.clone",
                "clones.subscribe",
                "projects.repositories",
                "projects.places",
                "projects.toTrust",
                "sessions.moveToFolder",
                "sessions.continueWithoutFolder",
                "projects.missing",
                "projects.relocate",
                "projects.bring",
                "projects.setApart",
                "projects.reviewRepositoryCommand",
                "projects.setChoices",
                "projects.setWorktreeSettings",
                "forge.repositories",
                "forge.repository",
                "clones.cancel",
                "projects.rename",
                "projects.setArchived",
                "pullRequests.get",
                "pullRequests.watch",
                "pullRequests.generate",
                "pullRequests.publish",
                "forge.lineComment",
                "forge.reply",
                "forge.review",
                "forge.resolveThread",
                "forge.editPullRequest",
                "forge.requestReviews",
                "forge.setDraft",
                "forge.revertPullRequest",
                "forge.updateBranch",
                "forge.previewStackMerge",
                "forge.mergeStack",
                "forge.merge",
                "forge.setAutoMerge",
                "forge.setPullRequestState",
                "forge.createIssue",
                "forge.editIssue",
                "forge.setIssueState",
                "forge.addComment",
                "forge.setLabels",
                "forge.setAssignees",
                "forge.setMilestone",
                "forge.addSubIssue",
                "forge.removeSubIssue",
                "forge.rerunRun",
                "forge.approveRun",
                "forge.cancelRun",
                "forge.account",
                "forge.issues",
                "forge.pullRequests",
                "forge.issue",
                "forge.runs",
                "forge.choices",
                "forge.comments",
                "forge.comment",
                "forge.pullRequest",
                "forge.changedFiles",
                "forge.fileDiff",
                "forge.run",
                "forge.log",
                "forge.logSearch",
                "forge.startText",
                "forge.signIn",
                "forge.signInStop",
                "phones.arrived",
                "phones.introduce",
                "phones.subscribe",
                "phones.remove",
                "phones.signOutOthers",
                "notifications.subscribe",
                "agents.list",
                "agents.setupStart",
                "agents.setupRuns",
                "agents.acp",
                "agents.setupProviders",
                "agents.setupInput",
                "agents.setupStop",
                "sessions.commands",
                "skills.list",
                "skills.read",
                "files.list",
                "files.read",
                "files.readLinked",
                "files.search",
                "files.find",
                "files.locate",
                "worktrees.prepare",
                "worktrees.release",
                "sessions.worktree",
                "sessions.worktreeSetup",
                "sessions.cancelWorktreeSetup",
                "sessions.setupAfterCleanup",
                "sessions.retryWorktreeSetup",
                "images.read",
                "media.read",
                "ports.list",
                "ports.stop",
                "copilot.agents",
                "agents.models",
                "projects.setTrust",
                "agents.getLaunch",
                "agents.setLaunch",
                "agents.setSecret",
                "projects.setVariables",
                "projects.setSecret",
                "projects.icon",
                "projects.icons",
                "projects.removal",
                "projects.remove",
                "settings.update",
                "settings.checkWindowsShells",
                "settings.follow",
                "record.add",
                "savedSettings.subscribe",
                "savedSettings.put",
                "titleApi.state",
                "titleApi.setKey",
                "titleApi.removeKey",
                "titleApi.check",
                "sessions.setModel",
                "sessions.compact",
                "pages.list",
                "pages.read",
                "pages.restore",
                "sessions.cli",
                "sessions.continueCli",
                "sessions.startComparison",
                "sessions.start",
                "sessions.sendWithSecrets",
                "projects.retiredSecrets",
                "projects.restoreSecret",
                "sessions.send",
                "sessions.queue",
                "sessions.unqueue",
                "sessions.editQueued",
                "sessions.moveQueued",
                "sessions.sendQueued",
                "sessions.restoreQueued",
                "sessions.answer",
                "sessions.suggestName",
                "sessions.rename",
                "sessions.keep",
                "sessions.unsent",
                "sessions.setAutoArchive",
                "sessions.previewArchive",
                "sessions.pin",
                "sessions.privateFiles",
                "sessions.delete",
                "sessions.archive",
                "sessions.archived",
                "sessions.get",
                "sessions.search",
                "sessions.snooze",
                "sessions.goOn",
                "sessions.markRead",
                "sessions.markUnread",
                "sessions.stop",
                "sessions.stopSubagent",
                "sessions.stopBackground",
                "sideChats.list",
                "sideChats.find",
                "sideChats.open",
                "sideChats.received",
                "sideChats.send",
                "sideChats.stop",
                "sideChats.delete",
                "sideChats.restore",
                "sessions.inspectMove",
                "sessions.expectMove",
                "sessions.decideMove",
                "sessions.startMove",
                "sessions.stopMove",
                "sessions.reclaimMove",
                "sessions.points",
                "sessions.goBack",
                "sessions.undoGoBack",
                "sessions.copy",
                "sessions.setMode",
                "sessions.switchAgent",
                "sessions.restartAgent",
                "folderApprovals.list",
                "folderApprovals.revoke",
                "git.init",
                "git.status",
                "git.turnChanges",
                "git.turnDiff",
                "git.diff",
                "git.baseFiles",
                "git.commits",
                "git.stage",
                "git.unstage",
                "git.commit",
                "git.stop",
                "git.fetch",
                "git.pull",
                "git.push",
                "git.branches",
                "git.switchBranch",
                "git.createBranch",
                "git.repositoryOwners",
                "git.putOnGitHub",
                "git.startBranch",
                "git.writeMessage",
                "usage.report",
                "usage.customLimits",
                "usage.limits",
                "usage.sources",
                "usage.spendReset",
                "computer.use",
                "computer.processes",
                "computer.stopProcess",
                "record.report",
                "record.export",
                "favorites.add",
                "favorites.remove",
                "timeline.subscribe",
                "timeline.unsubscribe",
                "timeline.find",
                "timeline.fetch",
                "terminals.list",
                "terminals.create",
                "terminals.attach",
                "terminals.detach",
                "terminals.input",
                "terminals.read",
                "terminals.resize",
                "terminals.close",
                "devices.conditions",
                "devices.setCondition",
                "devices.helperStatus",
                "devices.setHelpers",
                "devices.list",
                "devices.unwatch",
                "devices.attach",
                "devices.control",
                "devices.detach",
                "devices.giveBack",
                "devices.openBuild",
                "builds.read",
                "proofs.video",
                "devices.start",
                "devices.stop",
                "devices.create",
                "devices.change",
                "devices.delete",
                "devices.setAtOnce",
                "devices.pair",
                "devices.connect",
                "devices.moreVersions",
                "devices.toolsOffer",
                "devices.installTools",
                "devices.cancelTools",
            ) + (McpMethods.all + Missions.methods + MissionLibrary.methods).map { it.name }
        assertEquals(expected, SessionMethods.readers.keys)
        val plansOfSchedules = setOf(SessionMethods.createSchedule, SessionMethods.updateSchedule)
        for ((name, method) in SessionMethods.readers) {
            if (method in McpMethods.all || method in Missions.methods) continue
            val table = ExportedExamples.table("methods").obj(name)
            val calls =
                table.objects("params").mapNotNull { raw ->
                    params(name, raw)?.also {
                        assertEquals(method, it.method)
                        assertEquals(raw, it.params)
                    }
                }
            assertEquals(name, method in plansOfSchedules, calls.isEmpty())
            for (raw in table.objects("result")) {
                when (val result = method.result(raw.with("later", "field"))) {
                    is ComparisonResult -> compareFields(raw, result)
                    is CopilotAgents -> compareFields(raw, result)
                    is AgentLaunch -> compareFields(raw, result)
                    is AcpResult -> compareFields(raw, result)
                    is CliListing -> compareFields(raw, result)
                    is DeletionCheck -> compareFields(raw, result)
                    is WorktreeSetupResult -> compareFields(raw, result)
                    is DeleteResult -> compareFields(raw, result)
                    is DeviceConditions,
                    is DeviceHelperStatus -> compareFields(raw, result)
                    is DeviceList -> compareDevices(raw, result)
                    is RepositoryPage ->
                        assertEquals(
                            raw.getValue("repositories").jsonArray.map { it.jsonObject },
                            result.repositories.map(::listed),
                        )
                    is ListedRepository -> assertEquals(raw["repository"], listed(result))
                    is ProjectPlaces -> compareFields(raw, result)
                    is Relocation -> {
                        assertEquals(raw.str("warning"), result.warning)
                        assertEquals(raw.str("confirm"), result.confirm)
                        assertEquals(
                            raw.getValue("missing").jsonArray.map { it.jsonObject.str("folder") },
                            result.missing,
                        )
                    }
                    is Long -> {
                        assertEquals(SessionMethods.previewArchive, method)
                        assertEquals(raw.num("count"), result)
                    }
                    is Boolean ->
                        assertEquals(
                            raw[
                                if (name == "sideChats.received" || name == "worktrees.prepare")
                                    "accepted"
                                else if (method == SessionMethods.projectMissing) "missing"
                                else "holds"],
                            JsonPrimitive(result),
                        )
                    is Phones.Lists ->
                        assertEquals(
                            Phones.readChanged(Event("phones.changed", raw))!!.connected,
                            result.connected,
                        )
                    is Phones.Removed,
                    is Phones.SignedOut,
                    is PullReading,
                    is WatchResult,
                    is StackPlan,
                    is ForgeChange,
                    is ForgeAccount,
                    is ForgePage,
                    is ForgeIssueResult,
                    is ForgeComments,
                    is ForgeCommentResult,
                    is ForgeChoices,
                    is PullResult,
                    is RunResult,
                    is ChangedFiles,
                    is TurnChanges,
                    is ForgeDiff,
                    is LogPage,
                    is LogMatches,
                    is ForgeStartText,
                    is MoveInspection,
                    is MoveOffer,
                    is GoneBack,
                    is GitStatus -> compareFields(raw, result)
                    is SideChat -> compareFields(raw["chat"], result)
                    is GitWritten -> {
                        val status = raw["status"] as? JsonObject
                        assertEquals(status == null, result.status == null)
                        if (status != null) compareFields(status, result.status)
                        assertEquals(raw["commit"]?.jsonPrimitive?.content, result.commit)
                        if (method == GitWrites.startBranch)
                            assertEquals(raw.str("branch"), result.branch)
                    }
                    is TerminalRecord -> compareTerminal(raw.obj("terminal"), result)
                    is AttachedTerminal -> {
                        compareTerminal(raw.obj("terminal"), result.terminal)
                        assertEquals(raw.num("snapshotBytes"), result.snapshotSize.toLong())
                    }
                    is BranchCommits -> compareFields(raw, result)
                    is GitBranchChanges -> {
                        assertEquals(raw["base"]?.jsonPrimitive?.contentOrNull, result.base)
                        assertEquals(
                            raw.getValue("files").jsonArray.map { it.jsonObject.str("path") },
                            result.paths,
                        )
                        assertEquals(raw.flag("more"), result.more)
                    }
                    is PullProposal -> {
                        assertEquals(raw.str("title"), result.title)
                        assertEquals(raw.str("body"), result.body)
                        assertEquals(raw.str("base"), result.base)
                        assertEquals(raw.flag("generated"), result.generated)
                    }
                    is WrittenMessage,
                    is TerminalText -> compareFields(raw, result)
                    is PublishedPull -> {
                        assertEquals(raw.flag("created"), result.created)
                        compareFields(raw.obj("pullRequest"), result.pullRequest)
                    }
                    is TitleApiState -> compareFields(raw, result)
                    is DiagnosticsReport -> assertEquals(numbers(raw), written(result))
                    is ExportedRecord -> {
                        assertEquals(raw.str("text"), result.text)
                        assertEquals(raw["hours"]?.jsonPrimitive?.double, result.hours)
                    }
                    is ComputerProcesses -> {
                        assertEquals(raw.num("sampledAt"), result.sampledAt)
                        assertEquals(raw.num("speedLimit"), result.speedLimit)
                        val rows = raw.objects("processes")
                        assertEquals(rows.size, result.processes.size)
                        result.processes.forEachIndexed { index, row ->
                            val item = rows[index]
                            assertEquals(item.str("id"), row.id)
                            assertEquals(item.str("name"), row.name)
                            assertEquals(item.str("kind"), row.kind)
                            assertEquals(item.num("pid"), row.pid)
                            assertEquals(item["parent"]?.jsonPrimitive?.content, row.parent)
                            assertEquals(item["session"]?.jsonPrimitive?.content, row.session)
                            assertEquals(item["stopToken"]?.jsonPrimitive?.content, row.stopToken)
                            assertEquals(item["processor"]?.jsonPrimitive?.long, row.processor)
                            assertEquals(item["cpuMs"]?.jsonPrimitive?.long, row.cpuMs)
                            assertEquals(item["bytes"]?.jsonPrimitive?.long, row.bytes)
                            assertEquals(item["readBytes"]?.jsonPrimitive?.long, row.readBytes)
                            assertEquals(
                                item["writtenBytes"]?.jsonPrimitive?.long,
                                row.writtenBytes,
                            )
                        }
                    }
                    is ComputerUse -> {
                        assertEquals(raw.num("processor"), result.processor)
                        assertEquals(raw.num("memory"), result.memory)
                        assertEquals(raw.num("disk"), result.disk)
                        assertEquals(raw.flag("lowDisk"), result.lowDisk)
                        assertEquals(raw.flag("lowMemory"), result.lowMemory)
                        val row = raw.objects("sessions").single()
                        assertEquals(row.str("session"), result.sessions.single().first)
                        assertEquals(
                            ResourceShare(row.num("processor"), row.num("bytes")),
                            result.sessions.single().second,
                        )
                        assertEquals(
                            ResourceShare(raw.obj("other").num("processor"), null),
                            result.other,
                        )
                    }
                    is DictationBegin -> compareFields(raw, result)
                    is RecommendedModel -> compareFields(raw, result)
                    is WordList -> compareFields(raw, result)
                    is WordListTerm -> compareFields(raw, result)
                    is ReadAloudState -> assertReadAloud(raw, result)
                    is StartedReading -> compareFields(raw, result)
                    is ReadPiece -> {
                        assertEquals(raw.num("piece"), result.piece.toLong())
                        assertEquals(raw.str("audio"), result.audio)
                        assertEquals(raw.flag("last"), result.last)
                    }
                    is DictationState -> {
                        assertEquals(raw.str("model"), result.model)
                        assertEquals(raw.flag("dictating"), result.dictating)
                        assertEquals(raw.flag("cleanUp"), result.cleanUp)
                        assertEquals(
                            raw["cloud"]?.jsonObject?.str("provider") ?: "local",
                            result.provider,
                        )
                        assertEquals(
                            raw.obj("engine")["message"]?.jsonPrimitive?.content,
                            result.engineFailure,
                        )
                        val models = raw.objects("models")
                        assertEquals(models.size, result.models.size)
                        result.models.forEachIndexed { index, model ->
                            val source = models[index]
                            val download = source.obj("download")
                            assertEquals(source.str("id"), model.id)
                            assertEquals(source.str("name"), model.name)
                            assertEquals(source.num("bytes"), model.bytes)
                            assertEquals(source.str("languages"), model.languages)
                            assertEquals(
                                source["measured"]
                                    ?.jsonObject
                                    ?.get("wordErrors")
                                    ?.jsonPrimitive
                                    ?.double,
                                model.measured?.wordErrors,
                            )
                            assertEquals(download.str("state"), model.download.state)
                            assertEquals(
                                download["message"]?.jsonPrimitive?.content,
                                model.download.message,
                            )
                            assertEquals(
                                download["received"]?.jsonPrimitive?.long ?: 0L,
                                model.download.received,
                            )
                            assertEquals(
                                download["total"]?.jsonPrimitive?.long ?: 0L,
                                model.download.total,
                            )
                        }
                    }
                    is StandingNotifications -> compareFields(raw, result)
                    is ToolsOffer ->
                        assertEquals(
                            ToolsOffer(
                                raw.str("offer"),
                                raw.num("download"),
                                raw.num("disk"),
                                raw.str("terms"),
                            ),
                            result,
                        )
                    is TimelineFindResult -> compareFields(raw, result)
                    is TimelinePage -> {
                        compareItems(raw, result.items)
                        assertEquals(raw.flag("older"), result.older)
                    }
                    is TimelineSubscription -> {
                        compareItems(raw, result.items)
                        assertEquals(raw.str("epoch"), result.epoch)
                        assertEquals(raw.num("seq"), result.seq)
                        assertEquals(raw.flag("reset"), result.reset)
                        assertEquals(raw.flag("older"), result.older)
                    }
                    is ProjectIconImage -> {
                        val icon = raw.obj("icon")
                        assertEquals(icon.str("version"), result.version)
                        assertEquals(icon.str("type"), result.type)
                        assertEquals(
                            icon["data"]?.jsonPrimitive?.content,
                            result.data?.let(Base64.getEncoder()::encodeToString),
                        )
                    }
                    is MediaPage -> {
                        assertEquals(raw.str("version"), result.version)
                        assertEquals(raw.num("size"), result.size)
                        assertEquals(
                            raw.str("data"),
                            Base64.getEncoder().encodeToString(result.data),
                        )
                    }
                    is ImagePage -> {
                        assertEquals(raw.str("mediaType"), result.mediaType)
                        assertEquals(raw.str("version"), result.version)
                        assertEquals(raw.num("size"), result.size.toLong())
                        assertEquals(
                            raw.str("data"),
                            Base64.getEncoder().encodeToString(result.data),
                        )
                        assertEquals(raw["next"]?.jsonPrimitive?.longOrNull, result.next?.toLong())
                    }
                    is Brought.There -> assertEquals(raw.str("project"), result.project)
                    is Brought.Cloning -> assertEquals(raw.str("clone"), result.clone)
                    null ->
                        assertEquals(
                            JsonNull,
                            raw[if (name == "missions.libraryAdd") "entry" else "icon"],
                        )
                    is LibraryListing -> compareFields(raw, result)
                    is LibraryEntry -> compareFields(raw["entry"], result)
                    is RemovedPage -> {
                        val entries = raw.getValue("entries").jsonArray.map { it.jsonObject }
                        compareFields(JsonArray(entries), result.entries.map { it.entry })
                        assertEquals(
                            entries.map { it.num("files") },
                            result.entries.map { it.files },
                        )
                        compareFields(raw["next"], result.next)
                    }
                    is SetupRun -> compareFields(withWaiting(raw.obj("run")), result)
                    is PhonePairing ->
                        assertEquals(
                            raw.str("state"),
                            result.name.lowercase().replace('_', '-'),
                        )
                    is String ->
                        assertEquals(
                            raw.str(
                                when (name) {
                                    "sessions.moveToFolder",
                                    "sessions.continueWithoutFolder" -> "project"
                                    "projects.clone" -> "clone"
                                    "projects.freeName" -> "name"
                                    "sessions.worktree" -> "sessionFolder"
                                    "sessions.copy",
                                    "sessions.continueCli" -> "session"
                                    "sessions.suggestName" -> "title"
                                    "skills.read" -> "text"
                                    "devices.openBuild",
                                    "devices.start",
                                    "devices.create",
                                    "devices.change" -> "device"
                                    else -> "run"
                                }
                            ),
                            result,
                        )
                    is Map<*, *> ->
                        assertEquals(
                            raw.getValue("projects")
                                .jsonArray
                                .map { it.jsonObject }
                                .associate {
                                    "${it.str("owner")}/${it.str("name")}".lowercase() to
                                        it.str("project")
                                },
                            result,
                        )
                    is Attachment -> compareFields(raw["attachment"], result)
                    is FolderListing -> compareFields(raw, result)
                    is ProjectRemoval -> compareFields(raw, result)
                    is Schedule -> assertEquals(raw.obj("schedule").str("name"), result.name)
                    is ScheduleRun -> assertEquals(raw.obj("run").str("id"), result.id)
                    is ScheduleRuns ->
                        assertEquals(
                            raw.objects("runs").map { it.str("id") },
                            result.runs.map { it.id },
                        )
                    is KeptWorktrees -> compareFields(raw["kept"], result)
                    is Project -> compareProject(raw, result)
                    is AddedProject -> {
                        compareProject(raw, result.project)
                        val noCommit = raw["noCommit"]?.jsonObject
                        assertEquals(noCommit?.str("reason"), result.noCommit?.reason)
                        assertEquals(
                            noCommit?.get("message")?.jsonPrimitive?.content,
                            result.noCommit?.message,
                        )
                    }
                    is StartedSession -> {
                        val session = raw.obj("session")
                        val data = session.obj("data")
                        compareFields(
                            session.with(
                                "data",
                                data.with("unread", data["unread"] ?: JsonPrimitive(false)),
                            ),
                            result,
                        )
                    }
                    is ArchivedPage,
                    is FetchedSessions,
                    is SessionCommands,
                    is ListedSkills,
                    is FileListing,
                    is FilePage,
                    is FileSearch,
                    is FoundFiles,
                    is FoundPlaces,
                    is PageRead -> compareFields(raw, result)
                    is PageRecord -> compareFields(raw["page"], result)
                    is AgentLimits -> {
                        assertEquals(raw.str("agent"), result.agent)
                        assertEquals(raw.obj("limits").num("banked"), result.limits?.banked)
                    }
                    is CustomLimits -> compareFields(raw, result)
                    is UsageReport -> {
                        compareFigures(raw.obj("totals"), result.totals)
                        val rows = raw.objects("rows")
                        assertEquals(rows.size, result.rows.size)
                        rows.forEachIndexed { i, row ->
                            compareFigures(row, result.rows[i].figures)
                            (result.rows[i] as? UsageRow.Project)?.let {
                                assertEquals(row["removed"] == JsonPrimitive(true), it.removed)
                            }
                        }
                        assertEquals(raw["next"]?.jsonPrimitive?.longOrNull, result.next)
                    }
                    is List<*> -> {
                        if (name == "sideChats.list") {
                            compareFields(raw["chats"], result)
                            continue
                        }
                        if (method == GitWrites.branches) {
                            compareFields(raw["branches"], result)
                            continue
                        }
                        if (method == GitWrites.owners) {
                            assertEquals(raw.objects("owners").map { it.str("login") }, result)
                            continue
                        }
                        if (name == "clones.subscribe") {
                            assertEquals(
                                raw.getValue("clones").jsonArray.map { it.jsonObject.str("id") },
                                result.map { (it as Clone).id },
                            )
                            continue
                        }
                        if (method == SavedSettings.subscribe) {
                            assertEquals(
                                raw["settings"],
                                JsonArray(result.map { (it as SavedSetting).json() }),
                            )
                            continue
                        }
                        if (method == DeviceSetupMethods.moreVersions) {
                            compareFields(raw["versions"], result)
                            continue
                        }
                        if (method == SavedSettings.put) {
                            compareFields(raw["refused"], result)
                            continue
                        }
                        if (method == listApprovals) {
                            assertEquals(
                                raw.objects("approvals").map { it.str("id") },
                                result.map { (it as FolderApproval).id },
                            )
                            continue
                        }
                        if (method == SessionMethods.usageSources) {
                            compareFields(raw["agents"], result)
                            continue
                        }
                        if (method == SessionMethods.usageLimits) {
                            val agents = raw.objects("agents")
                            assertEquals(agents.size, result.size)
                            agents.forEachIndexed { i, agent ->
                                val read = result[i] as AgentLimits
                                assertEquals(agent.str("agent"), read.agent)
                                assertEquals(agent.str("state"), read.state.name.lowercase())
                                assertEquals(
                                    agent["choice"]?.jsonPrimitive?.content,
                                    read.choice?.name?.lowercase(),
                                )
                                val windows = (agent["limits"] as? JsonObject)?.objects("windows")
                                assertEquals(windows?.size, read.limits?.windows?.size)
                            }
                            continue
                        }
                        if (method == SessionMethods.setupRuns) {
                            val waiting =
                                if ("waiting" in raw) raw.objects("waiting") else emptyList()
                            val runs = (raw.objects("runs") + waiting).map(::withWaiting)
                            compareFields(JsonArray(runs), result)
                            continue
                        }
                        if (method == SessionMethods.setupProviders) {
                            val listed = raw.objects("providers")
                            val named = listed.map { row ->
                                row.with("name", row["name"] ?: row["id"]!!)
                            }
                            compareFields(JsonArray(named), result)
                            continue
                        }
                        if (method == SessionMethods.retiredSecrets) {
                            compareFields(raw["entries"], result)
                            continue
                        }
                        if (method == SessionMethods.queue) {
                            val entries =
                                raw.getValue("entries").jsonArray.map {
                                    val entry = it.jsonObject
                                    val from = entry["from"]?.jsonObject?.get("session")
                                    entry
                                        .with(
                                            "attachments",
                                            entry["attachments"] ?: JsonArray(emptyList()),
                                        )
                                        .with("from", from ?: JsonNull)
                                }
                            compareFields(JsonArray(entries), result)
                            continue
                        }
                        if (method == TerminalMethods.list) {
                            val terminals =
                                raw.getValue("terminals").jsonArray.map { it.jsonObject }
                            assertEquals(terminals.size, result.size)
                            result.forEachIndexed { i, read ->
                                compareTerminal(terminals[i], read as TerminalRecord)
                            }
                            continue
                        }
                        if (method == SessionMethods.listPorts) {
                            compareFields(raw["ports"], result)
                            continue
                        }
                        if (method == SessionMethods.projectIcons) {
                            assertEquals(
                                raw.getValue("icons").jsonArray.map { it.jsonObject.str("path") },
                                result.map { (it as IconChoice).path },
                            )
                            continue
                        }
                        if (name == "sideChats.find") {
                            compareFields(raw["chats"], result)
                            continue
                        }
                        if ("points" in raw) {
                            compareFields(raw["points"], result)
                            continue
                        }
                        if (method == SessionMethods.pages) {
                            compareFields(raw["pages"], result)
                            continue
                        }
                        if (method == SessionMethods.readAloudCloudModels) {
                            compareFields(raw["models"], result)
                            continue
                        }
                        if (method == SessionMethods.readAloudCloudVoices) {
                            compareFields(raw["voices"], result)
                            continue
                        }
                        if (method == SessionMethods.locateFiles) {
                            assertEquals(
                                raw.getValue("paths").jsonArray.map {
                                    it.jsonPrimitive.contentOrNull
                                },
                                result,
                            )
                            continue
                        }
                        if (
                            method == SessionMethods.models ||
                                method == SessionMethods.checkTitleApi
                        ) {
                            compareFields(raw["models"], result)
                            continue
                        }
                        val agents = raw.getValue("agents").jsonArray
                        assertEquals(agents.size, result.size)
                        result.forEachIndexed { i, entry ->
                            val agent = agents[i].jsonObject
                            val modes = agent["permissionModes"] ?: JsonArray(emptyList())
                            val capabilities = agent["capabilities"]?.jsonObject
                            val fields =
                                listOf(
                                        "steer",
                                        "models",
                                        "compact",
                                        "contextUsage",
                                        "images",
                                        "files",
                                        "commands",
                                        "stopSubagent",
                                        "sideChat",
                                    )
                                    .fold(agent.with("permissionModes", modes)) { fields, key ->
                                        fields.with(
                                            key,
                                            capabilities?.get(key) ?: JsonPrimitive(false),
                                        )
                                    }
                            compareFields(
                                withUnattended(fields)
                                    .with(
                                        "mcpServers",
                                        capabilities?.get("relayedServers") ?: JsonNull,
                                    )
                                    .with(
                                        "canWriteTitles",
                                        agent["canWriteTitles"] ?: JsonPrimitive(false),
                                    ),
                                entry,
                            )
                        }
                    }
                    else -> assertEquals(Unit, result)
                }
            }
        }
    }

    private fun compareProject(raw: JsonObject, result: Project) {
        val project = raw.obj("project")
        assertEquals(project.str("id"), result.id)
        compareFields(project, result.data)
    }

    @Test
    fun badResultsFailOnlyTheirCallAndBadEventsAreLeftOut() = runTest {
        val other = FakeServer().apply { accept() }
        for (method in
            listOf(
                "dictation.subscribe",
                "dictation.begin",
                "worktrees.prepare",
                "sessions.queue",
                "timeline.find",
                "timeline.fetch",
                "timeline.subscribe",
                "sessions.cli",
                "sessions.continueCli",
                "sessions.start",
                "attachments.upload",
                "folders.list",
                "projects.add",
                "projects.create",
                "projects.freeName",
                "projects.clone",
                "clones.subscribe",
                "projects.repositories",
                "projects.places",
                "projects.toTrust",
                "sessions.moveToFolder",
                "sessions.continueWithoutFolder",
                "projects.missing",
                "projects.relocate",
                "forge.repositories",
                "forge.repository",
                "projects.rename",
                "projects.setArchived",
                "projects.removal",
                "projects.remove",
                "forge.lineComment",
                "forge.reply",
                "forge.review",
                "forge.resolveThread",
                "forge.editPullRequest",
                "forge.requestReviews",
                "forge.setDraft",
                "forge.revertPullRequest",
                "forge.updateBranch",
                "forge.previewStackMerge",
                "forge.mergeStack",
                "forge.merge",
                "forge.setAutoMerge",
                "forge.setPullRequestState",
                "forge.createIssue",
                "forge.editIssue",
                "forge.setIssueState",
                "forge.addComment",
                "forge.setLabels",
                "forge.setAssignees",
                "forge.setMilestone",
                "forge.addSubIssue",
                "forge.removeSubIssue",
                "forge.rerunRun",
                "forge.approveRun",
                "forge.cancelRun",
                "forge.account",
                "forge.issues",
                "forge.pullRequests",
                "forge.issue",
                "forge.runs",
                "forge.choices",
                "forge.comments",
                "forge.comment",
                "forge.pullRequest",
                "forge.changedFiles",
                "forge.fileDiff",
                "forge.run",
                "forge.log",
                "forge.logSearch",
                "forge.startText",
                "forge.signIn",
                "notifications.subscribe",
                "agents.list",
                "agents.setupStart",
                "agents.setupRuns",
                "agents.setupProviders",
                "agents.getLaunch",
                "agents.setLaunch",
                "sessions.commands",
                "sessions.worktreeSetup",
                "sessions.cancelWorktreeSetup",
                "sessions.setupAfterCleanup",
                "sessions.retryWorktreeSetup",
                "skills.list",
                "skills.read",
                "files.list",
                "files.read",
                "files.readLinked",
                "files.search",
                "files.find",
                "sideChats.find",
                "files.locate",
                "copilot.agents",
                "agents.models",
                "pages.list",
                "pages.read",
                "pages.restore",
            )) {
            val server = FakeServer().apply { accept() }
            val call =
                async(start = CoroutineStart.UNDISPATCHED) {
                    runCatching { server.connection.call(method) }
                }
            server.send("""{"type":"reply","id":0,"result":{}}""")
            assertTrue(
                (call.await().exceptionOrNull() as CallException).failure is CallFailure.Unreadable
            )
            assertTrue(server.connection.state.value is ConnectionState.Open)
        }
        val data = ExportedExamples.table("events").objects("timeline.changed").first()
        for (bad in
            listOf(
                data.with("items", "x"),
                data.with("seq", data.getValue("previous")),
                data.with("seq", JsonPrimitive(0)),
            )) {
            assertEventLeftOut("timeline.changed", bad)
        }
        assertTrue(other.connection.state.value is ConnectionState.Open)
    }
}

private fun listed(repository: ListedRepository) =
    JsonObject(
        mapOf(
            "owner" to JsonPrimitive(repository.repository.owner),
            "name" to JsonPrimitive(repository.repository.name),
            "private" to JsonPrimitive(repository.private),
            "description" to JsonPrimitive(repository.description),
        )
    )

private fun lostFilesAnswer(p: JsonObject) =
    if ("keepFiles" in p) LostFilesAnswer.Keep
    else p["confirmed"]?.let { LostFilesAnswer.Change(it.jsonPrimitive.content) }

private fun forgeParams(name: String, p: JsonObject): SessionCall<*> {
    val refresh = p["refresh"]?.jsonPrimitive?.boolean
    if (name == "forge.account") return forgeAccount(refresh)
    if (name == "forge.signIn") return signInToGitHub(p.flag("git"))
    if (name == "forge.signInStop") return stopGitHubSignIn(p.str("run"))
    if (name == "forge.repositories")
        return listRepositories(
            p["query"]?.jsonPrimitive?.content,
            p["cursor"]?.jsonPrimitive?.content,
            refresh,
        )
    if (name == "forge.repository")
        return gitHubRepository(RepositoryName(p.str("owner"), p.str("name")))
    val t = p.obj("target")
    val target =
        if ("project" in t) FileTarget.Project(t.str("project"))
        else FileTarget.Session(t.str("session"))
    fun number() = p.num("number").toInt()
    val cursor = p["cursor"]?.jsonPrimitive?.content
    return when (name) {
        "forge.lineComment",
        "forge.reply",
        "forge.review",
        "forge.resolveThread",
        "forge.editPullRequest",
        "forge.requestReviews",
        "forge.setDraft",
        "forge.revertPullRequest",
        "forge.updateBranch",
        "forge.previewStackMerge",
        "forge.mergeStack",
        "forge.merge",
        "forge.setAutoMerge",
        "forge.setPullRequestState",
        "forge.createIssue",
        "forge.editIssue",
        "forge.setIssueState",
        "forge.addComment",
        "forge.setLabels",
        "forge.setAssignees",
        "forge.setMilestone",
        "forge.addSubIssue",
        "forge.removeSubIssue",
        "forge.rerunRun",
        "forge.approveRun",
        "forge.cancelRun" -> {
            val r = p.obj("repository")
            val d =
                ForgeDestination(
                    t.str("project"),
                    ForgeRepository(r.str("forge"), r.str("owner"), r.str("name")),
                    p.str("login"),
                )
            fun line(o: JsonObject) =
                ReviewLine(
                    Anchor(
                        o.str("path"),
                        o.str("side"),
                        o.num("line").toInt(),
                        o["startLine"]?.jsonPrimitive?.longOrNull?.toInt(),
                    ),
                    o.str("body"),
                )
            fun n(key: String) = p[key]?.jsonPrimitive?.longOrNull?.toInt()
            fun names(key: String) = p.getValue(key).jsonArray.map { it.jsonPrimitive.content }
            fun value(key: String) = p[key]?.jsonPrimitive?.contentOrNull
            when (name) {
                "forge.lineComment" -> d.lineComment(number(), p.str("commit"), line(p))
                "forge.reply" -> d.reply(number(), p.str("thread"), p.str("body"))
                "forge.review" ->
                    d.review(
                        number(),
                        p.str("commit"),
                        p.str("event"),
                        p.str("body"),
                        p.getValue("comments").jsonArray.map { line(it.jsonObject) },
                    )
                "forge.resolveThread" ->
                    d.resolveThread(number(), p.str("thread"), p.flag("resolved"))
                "forge.editPullRequest" ->
                    d.editPull(number(), p.num("expectedUpdatedAt"), value("title"), value("body"))
                "forge.requestReviews" ->
                    d.requestReviews(number(), names("reviewers"), names("teams"), p.flag("remove"))
                "forge.setDraft" -> d.setDraft(number(), p.flag("draft"))
                "forge.revertPullRequest" ->
                    d.revertPullRequest(number(), p.str("title"), p.str("body"), p.flag("draft"))
                "forge.updateBranch" -> d.updateBranch(number(), p.str("expectedHead"))
                "forge.previewStackMerge" -> d.previewStackMerge(number())
                "forge.mergeStack" -> d.mergeStack(number(), PullWrites.previewStackMerge.result(p))
                "forge.merge" ->
                    d.merge(
                        number(),
                        p.str("expectedHead"),
                        p.str("expectedBase"),
                        p.str("method"),
                        value("title"),
                        value("message"),
                    )
                "forge.setAutoMerge" ->
                    d.autoMerge(number(), p.flag("enabled"), value("method"), value("expectedHead"))
                "forge.setPullRequestState" -> d.pullState(number(), p.str("state") == "closed")
                "forge.createIssue" ->
                    d.create(
                        p.str("title"),
                        p.str("body"),
                        names("labels"),
                        names("assignees"),
                        n("milestone"),
                        n("parent"),
                    )
                "forge.editIssue" ->
                    d.edit(number(), p.num("expectedUpdatedAt"), value("title"), value("body"))
                "forge.setIssueState" ->
                    d.state(
                        number(),
                        p.str("state") == "closed",
                        value("reason"),
                        n("duplicateOf"),
                        value("comment"),
                    )
                "forge.addComment" -> d.comment(number(), p.str("body"))
                "forge.setLabels" -> d.labels(number(), names("labels"))
                "forge.setAssignees" -> d.assignees(number(), names("assignees"))
                "forge.setMilestone" -> d.milestone(number(), n("milestone"))
                "forge.rerunRun" -> d.rerun(p.str("run"), p.flag("failedOnly"))
                "forge.approveRun" -> d.approveRun(p.str("run"), p.str("headCommit"))
                "forge.cancelRun" -> d.cancel(p.str("run"), p.num("expectedAttempt"))
                else -> d.child(number(), p.num("child").toInt(), name == "forge.removeSubIssue")
            }
        }
        "forge.choices" -> forgeChoices(target, refresh)
        "forge.issue" -> forgeIssue(target, number(), refresh)
        "forge.comments" -> forgeComments(target, number(), cursor)
        "forge.comment" -> forgeComment(target, p.str("id"))
        "forge.pullRequest" -> forgePullRequest(target, number(), refresh)
        "forge.changedFiles" -> forgeChangedFiles(target, number(), cursor, refresh)
        "forge.fileDiff" -> forgeFileDiff(target, number(), p.str("path"), refresh)
        "forge.run" -> forgeRun(target, p.str("run"), refresh)
        "forge.log" ->
            forgeLog(target, p.str("job"), p.num("from"), p.num("count").toInt(), refresh)
        "forge.logSearch" -> forgeLogSearch(target, p.str("job"), p.str("text"))
        "forge.logEnd" -> forgeLogEnd(target, p.str("job"))
        "forge.startText" -> forgeStartText(target, number(), p.str("kind"))
        else -> {
            val filter =
                p["filter"]?.jsonObject?.let { f ->
                    fun value(key: String) = f[key]?.jsonPrimitive?.content
                    ForgeFilter(
                        value("state"),
                        value("query"),
                        value("author"),
                        value("assignee"),
                        f["labels"]?.jsonArray?.map { it.jsonPrimitive.content },
                        value("milestone"),
                        value("sort"),
                        value("review"),
                        value("checks"),
                        f["draft"]?.jsonPrimitive?.boolean,
                        value("branch"),
                        value("event"),
                        value("status"),
                        value("actor"),
                        value("pullRequest")?.toInt(),
                    )
                }
            forgeList(
                target,
                ForgeTab.entries.single { it.method.name == name },
                filter,
                cursor,
                p["limit"]?.jsonPrimitive?.long?.toInt(),
                refresh,
            )
        }
    }
}

private val changeKeys =
    setOf(
        "defaultPermissionMode",
        "defaultProjectTrust",
        "newSessionAgent",
        "titleWriter",
        "titleInstructions",
        "titleApi",
        "projectsFolder",
        "branchPrefix",
        "branchNaming",
        "branchInstructions",
        "gitTextStyle",
        "gitTextRules",
        "pullRequestTemplate",
        "dropAgentCredit",
        "continueAfterLimit",
        "archiveAfterMerge",
        "archiveInactive",
        "archiveIdleDays",
        "archiveKeepPullRequests",
        "archiveOnClose",
        "snoozeUntilLimit",
        "promptSuggestions",
        "keepAwake",
        "keepRecord",
        "prepareWorktrees",
        "worktreeSweep",
        "worktreeIdleDays",
        "updateByItself",
        "windowsShell",
        "allowPortForwardStreams",
        "discoverSessionPorts",
        "usageSources",
        "agentDetails",
        "changed",
        "scope",
    )

private fun settingsChange(p: JsonObject): SettingsChange? {
    if (!changeKeys.containsAll(p.keys)) return null
    val changed = p["changed"]?.jsonObject
    if (changed != null && changed.keys != setOf("usageSources")) return null
    fun text(key: String) = p[key]?.jsonPrimitive?.content
    fun flag(key: String) = p[key]?.jsonPrimitive?.boolean
    val agent = p["newSessionAgent"]
    return SettingsChange(
        defaultPermissionMode =
            text("defaultPermissionMode")?.let { wire ->
                PermissionMode.entries.first { it.wire == wire }
            },
        defaultProjectTrust =
            text("defaultProjectTrust")?.let { wire ->
                ProjectTrust.entries.first { it.wire == wire }
            },
        titleWriter = p["titleWriter"]?.let { readTitleWriter(it, "titleWriter") },
        titleInstructions = text("titleInstructions"),
        titleApi = p["titleApi"]?.let { readTitleApi(it, "titleApi") },
        clearTitleApi = p["titleApi"] == JsonNull,
        newSessionAgent =
            (agent as? JsonObject)?.let {
                NewSessionAgent(
                    it.getValue("agent").jsonPrimitive.content,
                    it["model"]?.jsonPrimitive?.contentOrNull,
                    it["thinkingLevel"]?.jsonPrimitive?.contentOrNull,
                    it.getValue("fast").jsonPrimitive.boolean,
                )
            },
        clearNewSessionAgent = agent is JsonNull,
        projectsFolder = p["projectsFolder"]?.jsonPrimitive?.contentOrNull,
        clearProjectsFolder = p["projectsFolder"] == JsonNull,
        branchPrefix = text("branchPrefix"),
        branchNaming =
            text("branchNaming")?.let { wire ->
                BranchNaming.entries.first { it.wire == wire }
            },
        branchInstructions = text("branchInstructions"),
        gitTextStyle = text("gitTextStyle")?.let(GitTextStyle::of),
        gitTextRules = text("gitTextRules"),
        pullRequestTemplate = flag("pullRequestTemplate"),
        dropAgentCredit = flag("dropAgentCredit"),
        continueAfterLimit = flag("continueAfterLimit"),
        archiveAfterMerge = text("archiveAfterMerge"),
        archiveInactive = flag("archiveInactive"),
        archiveIdleDays = p["archiveIdleDays"]?.jsonPrimitive?.int,
        archiveKeepPullRequests = flag("archiveKeepPullRequests"),
        archiveOnClose = flag("archiveOnClose"),
        snoozeUntilLimit = flag("snoozeUntilLimit"),
        promptSuggestions = flag("promptSuggestions"),
        keepAwake = flag("keepAwake"),
        keepRecord = flag("keepRecord"),
        prepareWorktrees = flag("prepareWorktrees"),
        worktreeSweep = flag("worktreeSweep"),
        worktreeIdleDays = p["worktreeIdleDays"]?.jsonPrimitive?.int,
        updateByItself = flag("updateByItself"),
        windowsShell = p["windowsShell"]?.let { readWindowsShell(it, "windowsShell") },
        allowPortForwardStreams = flag("allowPortForwardStreams"),
        discoverSessionPorts = flag("discoverSessionPorts"),
        usageSources = p["usageSources"]?.jsonObject?.mapValues { it.value.jsonPrimitive.boolean },
        agentDetails = p["agentDetails"]?.let(::readAgentDetails),
        changed =
            changed?.mapValues { (_, names) -> names.jsonArray.map { it.jsonPrimitive.content } },
        scope = text("scope")?.let { wire -> SettingsScope.entries.first { it.wire == wire } },
    )
}
