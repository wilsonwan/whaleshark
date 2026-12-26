package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ForgeTest {
    private val project = FileTarget.Project("a/b")

    private fun points(n: Int) = "🐋".repeat(n)

    private fun rejects(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    private fun sample(method: SessionMethod<*>, index: Int = 0) =
        ExportedExamples.table("methods").obj(method.name).objects("result")[index]

    @Test
    fun reviewWordsAreOptionalAndBounded() {
        val result = sample(Forge.pullRequest)
        val pull = result.obj("pullRequest")
        val review = pull.objects("reviews").single()
        fun read(value: JsonObject) =
            Forge.pullRequest
                .result(result.with("pullRequest", pull.with("reviews", JsonArray(listOf(value)))))
                .pull
                .reviews
                .single()
        assertNull(read(review).body)
        assertFalse(read(review).cut)
        val full = review.with("body", JsonPrimitive(points(65536)))
        assertEquals(points(65536), read(full).body)
        assertTrue(read(full.with("cut", JsonPrimitive(true))).cut)
        assertThrows(JsonReadException::class.java) {
            read(review.with("body", JsonPrimitive(points(65537))))
        }
        assertThrows(JsonReadException::class.java) { read(review.with("cut", JsonPrimitive(1))) }
    }

    @Test
    fun pullChainIsOptionalAndBounded() {
        val result = sample(Forge.pullRequest)
        val pull = result.obj("pullRequest")
        assertTrue(Forge.pullRequest.result(result).pull.chain.isEmpty())

        fun chain(size: Int): List<ForgeRelated> {
            val entries = JsonArray(List(size) { pull.with("number", JsonPrimitive(it + 1)) })
            return Forge.pullRequest
                .result(result.with("pullRequest", pull.with("chain", entries)))
                .pull
                .chain
        }
        assertEquals((1..10).toList(), chain(10).map { it.number })
        for (size in listOf(1, 11)) assertThrows(JsonReadException::class.java) { chain(size) }
    }

    @Test
    fun parameters() {
        fun check(max: Int, send: (String) -> Unit) {
            send("a")
            send(points(max))
            for (bad in listOf("", points(max + 1), "a\u0000")) rejects { send(bad) }
        }
        check(200) { forgeIssue(FileTarget.Project(it), 1) }
        check(200) { forgeChoices(FileTarget.Session(it)) }
        check(512) { forgeComments(project, Int.MAX_VALUE, it) }
        check(512) { forgeList(project, ForgeTab.RUNS, cursor = it) }
        check(39) { ForgeFilter(author = it, assignee = it).json(ForgeTab.ISSUES) }
        check(39) { ForgeFilter(actor = it).json(ForgeTab.RUNS) }
        check(100) { ForgeFilter(labels = List(5) { _ -> it }).json(ForgeTab.PULLS) }
        check(255) { ForgeFilter(milestone = it).json(ForgeTab.ISSUES) }
        for (limit in listOf(0, 1, 50, 51)) {
            fun send() = forgeList(project, ForgeTab.ISSUES, limit = limit)
            if (limit in 1..50) send() else rejects { send() }
        }
        for (id in listOf("", "a!", "a\u0000", "a".repeat(201))) rejects {
            forgeComment(project, id)
        }
        forgeComment(project, "a_-=".repeat(50))
        rejects { forgeStartText(project, 1, "run") }
        rejects { forgeStartText(project, 0, "issue") }
        rejects { forgeIssue(project, -1) }
        rejects { forgeComments(project, 0) }
        val filters =
            ForgeFilter(
                "all",
                points(256),
                "@me",
                "none",
                List(5) { points(100) },
                "none",
                "updated",
            )
        filters.json(ForgeTab.ISSUES)
        for (query in
            listOf(points(257), "\n", "\r", "\u0085", "\u2028", "\u2029", "\u0000")) rejects {
            filters.copy(query = query).json(ForgeTab.ISSUES)
        }
        for (filter in
            listOf(
                filters.copy(state = "merged"),
                filters.copy(labels = List(6) { "x" }),
                filters.copy(sort = "old"),
                filters.copy(author = "\u007f"),
                filters.copy(assignee = "\u0085"),
                filters.copy(draft = false),
                filters.copy(checks = "passed"),
                filters.copy(review = "approved"),
                filters.copy(branch = "a"),
            )) rejects { filter.json(ForgeTab.ISSUES) }
        rejects { filters.json(ForgeTab.PULLS) }
        for (review in
            listOf("required", "approved", "changes-requested", "requested-from-me")) for (checks in
            listOf("passed", "failed", "pending")) for (draft in listOf(true, false)) filters
            .copy(
                state = "merged",
                milestone = "Beta",
                review = review,
                checks = checks,
                draft = draft,
            )
            .json(ForgeTab.PULLS)
        for (filter in
            listOf(
                ForgeFilter(review = "no"),
                ForgeFilter(checks = "bad"),
                ForgeFilter(state = "bad"),
            )) rejects { filter.json(ForgeTab.PULLS) }
        val run = ForgeFilter(branch = points(63) + "abc", event = "_".repeat(50), actor = "me")
        for (status in listOf("queued", "running", "completed", "failed", "passed")) run.copy(
                status = status
            )
            .json(ForgeTab.RUNS)
        run.copy(branch = null, pullRequest = Int.MAX_VALUE).json(ForgeTab.RUNS)
        for (filter in
            listOf(
                run.copy(branch = points(64)),
                run.copy(branch = ""),
                run.copy(branch = "\u0000"),
                run.copy(pullRequest = 1),
                run.copy(branch = null, pullRequest = 0),
                run.copy(event = "a".repeat(51)),
                run.copy(event = "A"),
                run.copy(event = ""),
                run.copy(actor = "\n"),
                run.copy(status = "waiting"),
                run.copy(query = "x"),
            )) rejects { filter.json(ForgeTab.RUNS) }
    }

    private fun JsonElement.replace(path: List<String>, value: JsonElement): JsonElement {
        if (path.isEmpty()) return value
        if (this is JsonArray) return JsonArray(listOf(first().replace(path, value)))
        val key = path.first()
        return jsonObject.with(key, jsonObject.getValue(key).replace(path.drop(1), value))
    }

    private fun boundary(
        method: SessionMethod<*>,
        path: String,
        valid: JsonElement,
        vararg invalid: JsonElement,
        index: Int = 0,
    ) {
        fun read(value: JsonElement) =
            method.result(sample(method, index).replace(path.split('.'), value).jsonObject)
        read(valid)
        for (value in invalid) assertThrows(path, JsonReadException::class.java) { read(value) }
    }

    @Test
    fun fields() {
        fun text(method: SessionMethod<*>, path: String, max: Int) =
            boundary(
                method,
                path,
                JsonPrimitive(points(max)),
                JsonPrimitive(points(max + 1)),
                JsonPrimitive(false),
            )
        text(Forge.account, "login", 39)
        boundary(
            Forge.account,
            "message",
            JsonPrimitive(points(500)),
            JsonPrimitive(""),
            JsonPrimitive(points(501)),
            index = 1,
        )
        text(Forge.startText, "text", 16384)
        text(Forge.issue, "issue.body", 65536)
        text(Forge.comment, "comment.body", 65536)
        text(Forge.issue, "issue.parent.title", 300)
        text(Forge.choices, "labels.items.name", 100)
        text(Forge.choices, "labels.items.description", 200)
        text(Forge.choices, "milestones.items.title", 255)
        text(Forge.choices, "assignable.items.login", 39)
        text(Forge.runs, "items.id", 40)
        text(Forge.runs, "items.workflow", 200)
        text(Forge.runs, "items.event", 50)
        for (method in listOf(Forge.runs, Forge.issues, Forge.pullRequests)) {
            text(method, "repository.owner", 39)
            text(method, "repository.name", 100)
            text(method, "next", 512)
            text(method, "items.title", 300)
            text(method, "items.url", 2000)
            boundary(
                method,
                "total",
                JsonPrimitive(MAX_SAFE_INTEGER),
                JsonPrimitive(-1),
                JsonPrimitive(MAX_SAFE_INTEGER + 1),
                JsonPrimitive(0.5),
            )
            boundary(method, "next", JsonNull, JsonPrimitive(""), JsonPrimitive("\u0000"))
        }
        for (path in listOf("head", "base", "branch")) {
            val method = if (path == "branch") Forge.runs else Forge.pullRequests
            boundary(
                method,
                "items.$path",
                JsonPrimitive(points(63) + "abc"),
                JsonPrimitive(points(64)),
            )
        }
        for (method in listOf(Forge.runs, Forge.pullRequests)) {
            for (n in listOf(40, 64)) boundary(
                method,
                "items.headCommit",
                JsonPrimitive("b".repeat(n)),
                JsonPrimitive("a".repeat(n + 1)),
                JsonPrimitive("g".repeat(n)),
            )
        }
        boundary(
            Forge.runs,
            "items.id",
            JsonPrimitive("a/b"),
            JsonPrimitive(""),
            JsonPrimitive("\u0080"),
        )
        boundary(Forge.runs, "items.number", JsonPrimitive(MAX_SAFE_INTEGER), JsonPrimitive(0))
        boundary(Forge.issue, "issue.author", JsonNull, JsonPrimitive("x"))
        boundary(
            Forge.issue,
            "issue.labels.color",
            JsonPrimitive("ffFF00"),
            JsonPrimitive("gggggg"),
            JsonPrimitive("fffff"),
        )
        boundary(
            Forge.issue,
            "issue.author.login",
            JsonPrimitive("a"),
            JsonPrimitive("\u0001"),
            JsonPrimitive(""),
        )
        boundary(
            Forge.issue,
            "issue.number",
            JsonPrimitive(Int.MAX_VALUE),
            JsonPrimitive(0),
            JsonPrimitive(2147483648L),
        )
        boundary(
            Forge.comment,
            "comment.id",
            JsonPrimitive("x".repeat(200)),
            JsonPrimitive("x".repeat(201)),
            JsonPrimitive("a/b"),
        )
        val raw = sample(Forge.comment)
        val comment = raw.obj("comment")
        for (flag in listOf(true, false)) assertEquals(
            flag,
            Forge.comment
                .result(raw.with("comment", comment.with("fromApp", JsonPrimitive(flag))))
                .comment
                .fromApp,
        )
        assertThrows(JsonReadException::class.java) {
            Forge.comment.result(raw.with("comment", comment.with("fromApp", JsonNull)))
        }
        assertThrows(JsonReadException::class.java) {
            Forge.comment.result(raw.with("comment", JsonObject(comment - "author")))
        }
    }

    @Test
    fun arrays() {
        fun count(method: SessionMethod<*>, path: String, max: Int, entry: JsonElement) {
            boundary(
                method,
                path,
                JsonArray(List(max) { entry }),
                JsonArray(List(max + 1) { entry }),
            )
        }
        for (method in listOf(Forge.runs, Forge.issues, Forge.pullRequests, Forge.comments)) count(
            method,
            "items",
            50,
            sample(method).objects("items").first(),
        )
        val detail = sample(Forge.issue).obj("issue")
        count(Forge.issue, "issue.subIssueItems", 50, detail.obj("parent"))
        count(Forge.issue, "issue.labels", 20, detail.objects("labels").first())
        count(Forge.issue, "issue.assignees", 10, detail.obj("author"))
        count(Forge.pullRequests, "items.sessions", 10, JsonPrimitive(points(200)))
        count(Forge.runs, "items.pullRequests", 10, JsonPrimitive(Int.MAX_VALUE))
        count(Forge.choices, "labels.items", 500, detail.objects("labels").first())
        count(Forge.choices, "assignable.items", 500, detail.obj("author"))
        val milestone = detail.obj("milestone")
        fun milestones(a: Int, b: Int) =
            JsonArray(List(a) { milestone } + List(b) { milestone.with("state", "closed") })
        boundary(
            Forge.choices,
            "milestones.items",
            milestones(100, 100),
            milestones(101, 0),
            milestones(0, 101),
            milestones(100, 101),
        )
    }

    @Test
    fun escapedFrames() {
        fun fits(method: SessionMethod<*>, result: JsonObject, limit: Int) {
            method.result(result)
            val bytes = encodeMessage(Reply.Success(MAX_SAFE_INTEGER, result))
            assertTrue(bytes.size < limit && bytes.size < ProtocolLimits.MAX_FRAME_LENGTH)
        }
        val escape = "\u0001"
        val mib = 1024 * 1024
        fits(
            Forge.startText,
            sample(Forge.startText).with("text", escape.repeat(16384)),
            128 * 1024,
        )
        for (method in listOf(Forge.issues, Forge.pullRequests, Forge.runs)) {
            val page = sample(method)
            var row =
                page
                    .objects("items")
                    .first()
                    .with("url", escape.repeat(2000))
                    .with("title", escape.repeat(300))
            if (method == Forge.runs)
                row =
                    row.with("event", escape.repeat(50))
                        .with("workflow", escape.repeat(200))
                        .with("branch", escape.repeat(255))
            else {
                val label =
                    row.objects("labels")
                        .first()
                        .with("name", escape.repeat(100))
                        .with("description", escape.repeat(200))
                row =
                    row.with("labels", JsonArray(List(20) { label }))
                        .with(
                            "assignees",
                            JsonArray(List(10) { row.obj("author").with("login", points(39)) }),
                        )
                        .with("milestone", row.obj("milestone").with("title", escape.repeat(255)))
                if (method == Forge.pullRequests)
                    row =
                        row.with("head", escape.repeat(255))
                            .with("base", escape.repeat(255))
                            .with(
                                "sessions",
                                JsonArray(List(10) { JsonPrimitive(escape.repeat(200)) }),
                            )
            }
            fits(
                method,
                page.with("items", JsonArray(List(50) { row })),
                if (method == Forge.runs) mib else 4 * mib,
            )
        }
        val comment = sample(Forge.comment).obj("comment")
        fits(
            Forge.comment,
            sample(Forge.comment).with("comment", comment.with("body", escape.repeat(65536))),
            4 * mib,
        )
        val items = JsonArray(List(50) { comment.with("body", escape.repeat(2 * mib / 6 / 50)) })
        fits(Forge.comments, sample(Forge.comments).with("items", items), 4 * mib)
    }

    @Test
    fun escapedIssueAndFirstPageFitTogether() {
        val original = sample(Forge.issue)
        val detail = original.obj("issue")
        val comment = sample(Forge.comment).obj("comment")
        val mib = 1024 * 1024
        val max = (2 * mib - 2 * 51) / 6
        fun escaped(count: Int) = "\u0001".repeat(count)
        val remaining = max - 65536
        val notes =
            JsonArray(
                List(50) { i ->
                    val body =
                        escaped(remaining / 50 + if (i < remaining % 50) 1 else 0) +
                            if (i == 0) "\n" else ""
                    comment
                        .with("id", "a".repeat(200))
                        .with("author", detail.obj("author").with("login", points(39)))
                        .with("body", body)
                }
            )
        val label =
            detail
                .objects("labels")
                .first()
                .with("name", escaped(100))
                .with("description", escaped(200))
        val related = detail.obj("parent").with("title", escaped(300))
        val result =
            original.with(
                "issue",
                detail
                    .with("body", escaped(65536))
                    .with("title", escaped(300))
                    .with("url", escaped(2000))
                    .with("labels", JsonArray(List(20) { label }))
                    .with("parent", related)
                    .with("subIssueItems", JsonArray(List(50) { related }))
                    .with(
                        "assignees",
                        JsonArray(List(10) { detail.obj("author").with("login", points(39)) }),
                    )
                    .with("milestone", detail.obj("milestone").with("title", escaped(255)))
                    .with(
                        "commentPage",
                        detail.obj("commentPage").with("items", notes).with("next", escaped(512)),
                    ),
            )
        val issue = Forge.issue.result(result).issue
        fun bytes(body: String) = JsonPrimitive(body).toString().encodeToByteArray().size
        assertEquals(2 * mib, bytes(issue.body) + issue.commentPage.items.sumOf { bytes(it.body) })
        val size = encodeMessage(Reply.Success(MAX_SAFE_INTEGER, result)).size
        assertTrue(size in 2 * mib until 4 * mib && size < ProtocolLimits.MAX_FRAME_LENGTH)
    }

    @Test
    fun detailParameters() {
        val id = "9".repeat(40)
        forgeLog(project, id, -MAX_SAFE_INTEGER, 2000, true)
        forgeLog(project, id, MAX_SAFE_INTEGER, 1)
        forgeRun(project, id)
        forgePullRequest(FileTarget.Project(points(200)), Int.MAX_VALUE)
        forgeChangedFiles(project, 1, points(512))
        forgeFileDiff(project, 1, points(1024))
        forgeLogSearch(project, id, points(200))
        for (bad in listOf("", id + "0", "0", "-1", "01", "a", "1\n")) {
            rejects { forgeRun(project, bad) }
            rejects { forgeLog(project, bad, -200, 200) }
            rejects { forgeLogSearch(project, bad, "a") }
        }
        for (bad in listOf("", points(201), "\u0000")) rejects { forgeLogSearch(project, id, bad) }
        for (n in listOf(0L, MAX_SAFE_INTEGER + 1, -MAX_SAFE_INTEGER - 1)) rejects {
            forgeLog(project, id, n, 1)
        }
        for (n in listOf(0, 2001)) rejects { forgeLog(project, id, 1, n) }
        for (bad in
            listOf(
                "/x",
                "x/",
                "x//y",
                "a/../b",
                ".",
                ".gIt/config",
                "a\n",
                "ghp_abc",
                "\ud800",
                points(1024) + "a",
            )) rejects { forgeFileDiff(project, 1, bad) }
        rejects { forgeChangedFiles(project, 1, points(513)) }
        rejects { forgePullRequest(project, 0) }
        rejects { forgePullRequest(FileTarget.Project(points(201)), 1) }
    }

    @Test
    fun detailResults() {
        val pr = Forge.pullRequest
        fun length(m: SessionMethod<*>, path: String, n: Int) =
            boundary(m, path, JsonPrimitive(points(n)), JsonPrimitive(points(n + 1)), JsonNull)
        for ((k, n) in
            mapOf(
                "body" to 65536,
                "threads.id" to 200,
                "threads.path" to 1024,
                "checks.items.run" to 40,
                "checks.items.job" to 40,
                "checks.items.name" to 200,
                "commits.headline" to 300,
            )) length(pr, "pullRequest.$k", n)
        for (k in listOf("threads.line", "threads.startLine")) boundary(
            pr,
            "pullRequest.$k",
            JsonNull,
            JsonPrimitive(0),
        )
        for (k in listOf("commits.author", "reviews.author")) boundary(
            pr,
            "pullRequest.$k",
            JsonNull,
            JsonPrimitive(1),
        )
        val check = sample(pr).obj("pullRequest").obj("checks").objects("items").first()
        boundary(
            pr,
            "pullRequest.checks.items",
            JsonArray(listOf(JsonObject(check - "run" - "job"))),
            JsonArray(listOf(JsonObject(check - "run"))),
            JsonArray(listOf(JsonObject(check - "job"))),
        )
        for ((k, n) in mapOf("id" to 40, "steps.name" to 200, "name" to 200)) length(
            Forge.run,
            "run.jobs.$k",
            n,
        )
        boundary(
            Forge.run,
            "run.jobs.steps.number",
            JsonPrimitive(MAX_SAFE_INTEGER),
            JsonPrimitive(0),
        )
        boundary(Forge.run, "run.jobs.steps.result", JsonNull)
        boundary(Forge.run, "run.jobs.status", JsonPrimitive("completed"))
        val unknown = Fields(JsonObject(mapOf("status" to JsonPrimitive("done"))), "run")
        assertEquals(UNKNOWN_WORD, unknown.word("status", "queued", "completed"))
        boundary(Forge.changedFiles, "unreadable", JsonPrimitive(98), JsonPrimitive(99))
        length(Forge.changedFiles, "items.path", 1024)
        length(Forge.fileDiff, "diff.hunks.lines.text", 9999)
        boundary(
            Forge.fileDiff,
            "shown",
            JsonPrimitive(true),
            JsonPrimitive(false),
            JsonPrimitive("binary"),
        )
        length(Forge.log, "lines.text", 2000)
        boundary(
            Forge.log,
            "lines.text",
            JsonPrimitive("\t"),
            JsonPrimitive("\n"),
            JsonPrimitive("\u007f"),
        )
        boundary(
            Forge.logSearch,
            "matches",
            JsonArray(listOf(JsonPrimitive(1))),
            JsonArray(listOf(JsonPrimitive(0))),
        )
        fun array(m: SessionMethod<*>, path: String, size: Int, entry: JsonElement) {
            fun items(n: Int) = JsonArray(List(n) { entry })
            boundary(m, path, items(size), items(size + 1))
        }
        val pull = sample(pr).obj("pullRequest")
        for ((key, n) in
            mapOf(
                "reviews" to 50,
                "requestedReviewers" to 20,
                "threads" to 100,
                "commits" to 100,
                "mergeMethods" to 3,
            )) array(pr, "pullRequest.$key", n, pull.getValue(key).jsonArray.first())
        array(
            pr,
            "pullRequest.threads.comments",
            10,
            pull.objects("threads").first().objects("comments").first(),
        )
        array(pr, "pullRequest.checks.items", 100, check)
        val job = sample(Forge.run).obj("run").objects("jobs").first()
        array(Forge.run, "run.jobs", 300, job)
        array(Forge.run, "run.jobs.steps", 100, job.objects("steps").first())
        array(Forge.log, "lines", 2000, sample(Forge.log).objects("lines").first())
        array(Forge.logSearch, "matches", 200, JsonPrimitive(MAX_SAFE_INTEGER))
        val line =
            sample(Forge.fileDiff).obj("diff").objects("hunks").first().objects("lines").first()
        array(Forge.fileDiff, "diff.hunks.lines", 19999, line)
    }

    @Test
    fun escapedDetailFrames() {
        val mib = 1024 * 1024
        fun frame(method: SessionMethod<*>, value: JsonObject, limit: Int) {
            val raw = value.with("future", "field")
            method.result(raw)
            val size = encodeMessage(Reply.Success(MAX_SAFE_INTEGER, raw)).size
            assertTrue("$size", size < limit && size < ProtocolLimits.MAX_FRAME_LENGTH)
        }
        val pull = sample(Forge.pullRequest)
        val pr = pull.obj("pullRequest")
        val thread = pr.objects("threads").first()
        val note = thread.objects("comments").first().with("body", "\u0001".repeat(320))
        val threads = JsonArray(List(100) { thread.with("comments", JsonArray(List(10) { note })) })
        frame(
            Forge.pullRequest,
            pull.with(
                "pullRequest",
                pr.with("threads", threads).with("body", "\u0001".repeat(65536)),
            ),
            4 * mib,
        )
        val files = sample(Forge.changedFiles)
        val file =
            files
                .objects("items")
                .first()
                .with("path", "\"".repeat(4096))
                .with("oldPath", "\\".repeat(4096))
        frame(
            Forge.changedFiles,
            files.with("items", JsonArray(List(100) { file })).with("unreadable", JsonPrimitive(0)),
            2 * mib,
        )
        val diff = sample(Forge.fileDiff)
        val hunk = diff.obj("diff").objects("hunks").first()
        val line = hunk.objects("lines").first().with("text", "\"".repeat(9999))
        fun patch(n: Int) =
            diff.with(
                "diff",
                diff
                    .obj("diff")
                    .with(
                        "hunks",
                        JsonArray(listOf(hunk.with("lines", JsonArray(List(n) { line })))),
                    ),
            )
        frame(Forge.fileDiff, patch(104), 4 * mib)
        assertThrows(JsonReadException::class.java) { Forge.fileDiff.result(patch(105)) }
        val run = sample(Forge.run)
        val job = run.obj("run").objects("jobs").first().with("url", "\u0001".repeat(900))
        frame(
            Forge.run,
            run.with("run", run.obj("run").with("jobs", JsonArray(List(300) { job }))),
            2 * mib,
        )
        val log = sample(Forge.log)
        val record = log.objects("lines").first().with("text", "\t".repeat(2000))
        fun page(n: Int) = log.with("lines", JsonArray(List(n) { record }))
        frame(Forge.log, page(255), mib)
        assertThrows(JsonReadException::class.java) { Forge.log.result(page(260)) }
        frame(
            Forge.logSearch,
            sample(Forge.logSearch)
                .with("matches", JsonArray(List(200) { JsonPrimitive(MAX_SAFE_INTEGER) })),
            8192,
        )
    }

    @Test
    fun checkResultsAndTimesAreOptional() {
        val raw = sample(Forge.pullRequest)
        val pull = raw.obj("pullRequest")
        val check = pull.obj("checks").objects("items").first()
        fun read(c: JsonObject) =
            Forge.pullRequest
                .result(
                    raw.with(
                        "pullRequest",
                        pull.with(
                            "checks",
                            pull.obj("checks").with("items", JsonArray(listOf(c))),
                        ),
                    )
                )
                .pull
                .checks
                .single()
        val bare = JsonObject(check - "result" - "startedAt" - "completedAt")
        assertEquals(
            Triple(null, null, null),
            read(bare).let { Triple(it.result, it.startedAt, it.completedAt) },
        )
        val timed =
            read(
                bare
                    .with("result", JsonPrimitive("timed-out"))
                    .with("startedAt", JsonPrimitive(5))
                    .with("completedAt", JsonNull)
            )
        assertEquals(
            Triple("timed-out", 5L, null),
            Triple(timed.result, timed.startedAt, timed.completedAt),
        )
        assertEquals(UNKNOWN_WORD, read(bare.with("result", JsonPrimitive("exploded"))).result)
    }

    @Test
    fun logEndKeepsItsLimits() {
        val end = sample(Forge.logEnd)
        assertEquals(3, Forge.logEnd.result(end).lines.size)
        assertEquals(LogEnd(emptyList(), 0), Forge.logEnd.result(sample(Forge.logEnd, 1)))
        val line = end.objects("lines").first()
        fun lines(n: Int, l: JsonObject = line) = end.with("lines", JsonArray(List(n) { l }))
        assertEquals(40, Forge.logEnd.result(lines(40)).lines.size)
        assertThrows(JsonReadException::class.java) { Forge.logEnd.result(lines(41)) }
        val long = line.with("text", "x".repeat(2000))
        assertThrows(JsonReadException::class.java) { Forge.logEnd.result(lines(17, long)) }
        assertEquals(
            buildJsonObject {
                putJsonObject("target") { put("session", "s1") }
                put("job", "2001")
            },
            forgeLogEnd(FileTarget.Session("s1"), "2001").params,
        )
        rejects { forgeLogEnd(FileTarget.Session("s1"), "0") }
    }

    @Test
    fun itemsCarryTheirSessionsAndFork() {
        val pull = sample(Forge.pullRequest)
        val summary = pull.obj("pullRequest")
        assertEquals(false, Forge.pullRequest.result(pull).pull.summary.fromFork)
        assertEquals(
            true,
            Forge.pullRequest
                .result(pull.with("pullRequest", summary.with("fromFork", JsonPrimitive(true))))
                .pull
                .summary
                .fromFork,
        )
        val issue = sample(Forge.issue)
        val raw = issue.obj("issue")
        assertEquals(emptyList<String>(), Forge.issue.result(issue).issue.startedSessions)
        val started = JsonArray(listOf(JsonPrimitive("s2"), JsonPrimitive("s1")))
        assertEquals(
            listOf("s2", "s1"),
            Forge.issue
                .result(issue.with("issue", raw.with("startedSessions", started)))
                .issue
                .startedSessions,
        )
        assertEquals(
            buildJsonObject {
                put("kind", "pullRequest")
                put("number", 421)
            },
            startSession("p1", "claude", from = StartedFrom(pull = true, number = 421))
                .params["from"],
        )
        assertEquals(
            JsonPrimitive("issue"),
            startSession("p1", "claude", from = StartedFrom(pull = false, number = 7))
                .params
                .obj("from")["kind"],
        )
        assertFalse("from" in startSession("p1", "claude").params)
        rejects { startSession("p1", "claude", from = StartedFrom(pull = false, number = 0)) }
        val eleven = JsonArray(List(11) { JsonPrimitive("s$it") })
        assertThrows(JsonReadException::class.java) {
            Forge.issue.result(issue.with("issue", raw.with("startedSessions", eleven)))
        }
    }

    @Test
    fun hiddenDiffReasonsAndCounts() {
        val original = sample(Forge.fileDiff)
        val hidden = JsonObject(original.obj("diff") - "hunks").with("binary", JsonPrimitive(true))
        for (reason in listOf("binary", "not-utf8", "too-large", "unavailable")) {
            val count = if (reason == "binary") JsonNull else JsonPrimitive(0)
            val raw =
                original
                    .with("diff", hidden)
                    .with("shown", reason)
                    .with("added", count)
                    .with("removed", count)
            val result = Forge.fileDiff.result(raw)
            assertEquals(reason, result.hidden)
            assertEquals(reason == "binary", result.added == null)
            assertThrows(JsonReadException::class.java) {
                Forge.fileDiff.result(
                    raw.with("removed", if (count == JsonNull) JsonPrimitive(1) else JsonNull)
                )
            }
        }
    }

    @Test
    fun gitPathUsesLowercaseInsteadOfCaseFolding() {
        val path = ".gıt/x"
        assertEquals(JsonPrimitive(path), forgeFileDiff(project, 42, path).params["path"])
        rejects { forgeFileDiff(project, 42, ".GiT/x") }
    }

    @Test
    fun changedFilesAndBothDiffPathsFollowGitPathRules() {
        val path = ".gıt/x"
        for (key in listOf("path", "oldPath")) {
            boundary(
                Forge.changedFiles,
                "items.$key",
                JsonPrimitive(path),
                JsonPrimitive(".GiT/x"),
                JsonPrimitive("../x"),
            )
            boundary(
                Forge.fileDiff,
                "diff.$key",
                JsonPrimitive(path),
                JsonPrimitive(".GiT/x"),
                JsonPrimitive("../x"),
            )
        }
        val page = sample(Forge.changedFiles).with("unreadable", JsonPrimitive(0))
        fun files(n: Int) = page.with("items", JsonArray(List(n) { page.objects("items").first() }))
        assertEquals(100, Forge.changedFiles.result(files(100)).items.size)
        val error =
            assertThrows(JsonReadException::class.java) { Forge.changedFiles.result(files(101)) }
        assertEquals("result.items", error.path)
    }
}
