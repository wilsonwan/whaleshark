package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

private val readId = Regex("[1-9][0-9]{0,39}")

fun forgeReadId(id: String) = readId.matches(id)

internal val token = Regex("(?:gh[pousr]_|github_pat_)[A-Za-z0-9_.-]+", RegexOption.IGNORE_CASE)

internal fun forgePath(value: String) =
    value.length <= 4096 &&
        value.toByteArray().size <= 4096 &&
        value.codePoints().noneMatch { Character.isISOControl(it) || it in 0xd800..0xdfff } &&
        !token.containsMatchIn(value) &&
        value.split('/').all {
            it.isNotEmpty() && it != "." && it != ".." && it.lowercase() != ".git"
        }

data class ForgeCommit(
    val id: String,
    val headline: String,
    val author: ForgePerson?,
    val committedAt: Long,
)

data class ForgeReview(
    val author: ForgePerson?,
    val state: String,
    val submittedAt: Long,
    val body: String? = null,
    val cut: Boolean = false,
)

data class ForgeThread(
    val id: String,
    val path: String,
    val line: Long?,
    val startLine: Long?,
    val side: String,
    val resolved: Boolean,
    val outdated: Boolean,
    val comments: List<ForgeComment>,
    val commentsMore: Boolean,
    val canResolve: Boolean,
    val canReply: Boolean,
)

data class ForgeCheck(
    val name: String,
    val state: String,
    val url: String?,
    val run: String?,
    val job: String?,
    val result: String? = null,
    val startedAt: Long? = null,
    val completedAt: Long? = null,
)

data class PullViewer(
    val canEdit: Boolean,
    val canMerge: Boolean,
    val canReview: Boolean,
    val canRequestReviews: Boolean = false,
    val canRevert: Boolean? = null,
)

data class PullDetail(
    val summary: ForgePull,
    val body: String,
    val cut: Boolean,
    val commentPage: ForgeComments,
    val locked: Boolean,
    val checks: List<ForgeCheck>,
    val truncated: Boolean,
    val commits: List<ForgeCommit>,
    val commitsTotal: Long,
    val reviews: List<ForgeReview>,
    val requestedReviewers: List<ForgePerson>,
    val threads: List<ForgeThread>,
    val threadsMore: Boolean,
    val mergeMethods: List<String>,
    val viewer: PullViewer,
    val requestedTeams: List<ForgeTeam> = emptyList(),
    val chain: List<ForgeRelated> = emptyList(),
)

data class PullResult(val repository: ForgeRepository, val pull: PullDetail)

private fun Fields.author() = orNull("author") { _, _ -> readForgePerson(fields("author")) }

private fun Fields.address() = orNull("url") { _, _ -> text("url", 2000) }

private fun readThread(f: Fields) =
    with(f) {
        ForgeThread(
            text("id", 200),
            string("path").also {
                if (it.toByteArray().size > 4096) invalid(at("path"), "too long")
            },
            orNull("line") { _, _ -> positive("line") },
            orNull("startLine") { _, _ -> positive("startLine") },
            one("side", "old", "new"),
            boolean("resolved"),
            boolean("outdated"),
            list("comments", max = 10, read = ::readForgeComment),
            boolean("commentsMore"),
            boolean("canResolve"),
            boolean("canReply"),
        )
    }

internal fun readPullRequestResult(f: Fields): PullResult {
    val p = f.fields("pullRequest")
    val checks = p.fields("checks")
    val viewer = p.fields("viewer")
    val methods = p.array("mergeMethods")
    if (methods.size > 3) invalid(p.at("mergeMethods"), "too many methods")
    return PullResult(
        readForgeRepository(f.fields("repository")),
        PullDetail(
            readForgePull(p),
            p.bounded("body", 65536),
            p.boolean("cut"),
            readForgeComments(p.fields("commentPage")),
            p.boolean("locked"),
            checks.list("items", max = 100) { c ->
                c.presentIf("job", "run" in c.json)
                ForgeCheck(
                    c.bounded("name", 200),
                    c.word("state", "passed", "failed", "pending", "skipped"),
                    c.address(),
                    c.optional("approvalRun") { _, _ -> c.identifier("approvalRun", 40) }
                        ?: c.optional("run") { _, _ -> c.identifier("run", 40) },
                    c.optional("job") { _, _ -> c.identifier("job", 40) },
                    c.nullable("result") { _, _ -> c.forgeResult("result") },
                    c.nullable("startedAt") { _, _ -> c.count("startedAt") },
                    c.nullable("completedAt") { _, _ -> c.count("completedAt") },
                )
            },
            checks.boolean("truncated"),
            p.list("commits", max = 100) {
                ForgeCommit(
                    it.match("id", Regex("(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")),
                    it.bounded("headline", 300),
                    it.author(),
                    it.count("committedAt"),
                )
            },
            p.count("commitsTotal"),
            p.list("reviews", max = 50) {
                ForgeReview(
                    it.author(),
                    it.word("state", "approved", "changes-requested", "commented", "dismissed"),
                    it.count("submittedAt"),
                    it.optional("body") { _, _ -> it.bounded("body", 65536) },
                    it.optional("cut", ::readBoolean) ?: false,
                )
            },
            p.list("requestedReviewers", max = 20, read = ::readForgePerson),
            p.list("threads", max = 100, read = ::readThread),
            p.boolean("threadsMore"),
            methods.map {
                readString(it, p.at("mergeMethods")).also { method ->
                    if (method !in setOf("merge", "squash", "rebase"))
                        invalid(p.at("mergeMethods"), "unknown method")
                }
            },
            PullViewer(
                viewer.boolean("canEdit"),
                viewer.boolean("canMerge"),
                viewer.boolean("canReview"),
                viewer.optional("canRequestReviews", ::readBoolean) ?: false,
                viewer.optional("canRevert") { _, _ -> viewer.boolean("canRevert") },
            ),
            p.optional("requestedTeams") { _, _ ->
                    p.list("requestedTeams", max = 100, read = ::readForgeTeam)
                }
                .orEmpty(),
            p.optional("chain") { _, _ ->
                    p.list("chain", max = 10) {
                            ForgeRelated(
                                it.itemNumber(),
                                it.bounded("title", 300),
                                it.word("state", "open", "draft", "merged", "closed"),
                            )
                        }
                        .also { if (it.size < 2) invalid(p.at("chain"), "too short") }
                }
                .orEmpty(),
        ),
    )
}

data class ChangedFile(
    val path: String,
    val oldPath: String?,
    val change: ChangeKind,
    val additions: Long,
    val deletions: Long,
    val binary: Boolean,
    val blob: String? = null,
)

data class ChangedFiles(
    val items: List<ChangedFile>,
    val next: String?,
    val filesCapped: Boolean,
    val unreadable: Long,
)

internal fun readChangedFilesResult(f: Fields): ChangedFiles {
    val items =
        f.list("items", max = 100) { c ->
            val change = c.enum<ChangeKind>("change")
            c.presentIf("oldPath", change == ChangeKind.RENAMED)
            fun path(key: String) =
                c.string(key).also { if (!forgePath(it)) invalid(c.at(key), "invalid path") }
            ChangedFile(
                path("path"),
                c.optional("oldPath") { _, _ -> path("oldPath") },
                change,
                c.count("additions"),
                c.count("deletions"),
                c.boolean("binary"),
                c.optional("blob") { _, _ -> c.match("blob", fileId) },
            )
        }
    val skipped = f.count("unreadable")
    if (items.size + skipped > 100) invalid(f.path, "too many files")
    return ChangedFiles(items, f.nextCursor(), f.boolean("filesCapped"), skipped)
}

data class ForgeDiff(
    val diff: FileChange,
    val hidden: String?,
    val added: Long?,
    val removed: Long?,
    val fallback: String? = null,
)

internal fun readFileDiffResult(f: Fields) =
    readDiffResult(
            f,
            ::forgePath,
            { hidden, counted -> counted == (hidden != "binary") },
            "binary",
            "too-large",
            "not-utf8",
            "unavailable",
        )
        .copy(
            fallback =
                f.optional("fallback") { _, _ -> f.one("fallback", "history", "unavailable") }
        )

internal fun readDiffResult(
    f: Fields,
    validPath: (String) -> Boolean,
    countsFit: (hidden: String?, counted: Boolean) -> Boolean,
    vararg hiddenKinds: String,
): ForgeDiff {
    val diff = readChange(f.fields("diff"))
    val hidden =
        if (f.required("shown") == JsonPrimitive(true)) null else f.one("shown", *hiddenKinds)
    val added = f.orNull("added", ::readCount)
    val removed = f.orNull("removed", ::readCount)
    if (
        diff.binary != (hidden != null) ||
            diff.linesOmitted != 0L ||
            (added == null) != (removed == null) ||
            !countsFit(hidden, added != null) ||
            !validPath(diff.path) ||
            diff.oldPath?.let { !validPath(it) } == true
    )
        invalid(f.path, "invalid file diff")
    var lines = 0
    var bytes = 0
    for (hunk in diff.hunks.orEmpty()) {
        lines += 1 + hunk.lines.size
        if (lines > ProtocolLimits.MAX_GIT_DIFF_LINES) invalid(f.path, "too many lines")
        for (line in hunk.lines) {
            bytes += 1 + line.text.toByteArray().size
            if (
                bytes > 1024 * 1024 ||
                    line.text.codePointCount(0, line.text.length) >=
                        ProtocolLimits.MAX_GIT_DIFF_LINE_LENGTH
            )
                invalid(f.path, "patch too large")
        }
    }
    return ForgeDiff(diff, hidden, added, removed)
}

data class ForgeTask(
    val name: String,
    val status: String,
    val result: String?,
    val startedAt: Long?,
    val completedAt: Long?,
)

data class ForgeStep(val number: Long, val task: ForgeTask)

data class ForgeJob(
    val id: String,
    val url: String?,
    val task: ForgeTask,
    val steps: List<ForgeStep>,
    val stepsMore: Long,
)

data class RunApproval(
    val login: String,
    val fork: String,
    val number: Long,
    val files: List<String>,
)

data class RunDetail(
    val summary: ForgeRun,
    val jobs: List<ForgeJob>,
    val jobsMore: Long,
    val canRerun: Boolean,
    val canCancel: Boolean,
    val approval: RunApproval? = null,
)

data class RunResult(val repository: ForgeRepository, val run: RunDetail)

private fun Fields.task() =
    ForgeTask(
        bounded("name", 200),
        word("status", "queued", "waiting", "running", "completed"),
        orNull("result") { _, _ ->
            word(
                "result",
                "passed",
                "failed",
                "cancelled",
                "skipped",
                "timed-out",
                "needs-action",
                "neutral",
            )
        },
        orNull("startedAt", ::readCount),
        orNull("completedAt", ::readCount),
    )

internal fun readRunResult(f: Fields): RunResult {
    val r = f.fields("run")
    return RunResult(
        readForgeRepository(f.fields("repository")),
        RunDetail(
            readForgeRun(r),
            r.list("jobs", max = 300) { j ->
                ForgeJob(
                    j.identifier("id", 40),
                    j.address(),
                    j.task(),
                    j.list("steps", max = 100) { ForgeStep(it.positive("number"), it.task()) },
                    j.count("stepsMore"),
                )
            },
            r.count("jobsMore"),
            r.boolean("canRerun"),
            r.boolean("canCancel"),
            r.optional("approval") { _, _ ->
                val a = r.fields("approval")
                RunApproval(
                    a.bounded("login", 100),
                    a.bounded("fork", 140),
                    a.positive("number"),
                    a.array("files").map {
                        val name = readText(it, a.at("files"), 4096)
                        if (!forgePath(name) || !name.startsWith(".github/"))
                            invalid(a.at("files"), "expected a path in .github")
                        name
                    },
                )
            },
        ),
    )
}

data class LogLine(val line: Long, val time: Long?, val text: String, val cut: Boolean)

data class LogPage(
    val lines: List<LogLine>,
    val total: Long,
    val dropped: Long,
    val complete: Boolean,
    val more: Boolean,
)

data class LogMatches(val matches: List<Long>, val more: Boolean)

data class LogEnd(val lines: List<LogLine>, val total: Long)

private fun readLogLine(l: Fields) =
    LogLine(
        l.positive("line"),
        l.orNull("time", ::readCount),
        l.bounded("text", 2000).also {
            if (it.any { c -> c != '\t' && c.isISOControl() })
                invalid(l.at("text"), "control character")
        },
        l.boolean("cut"),
    )

private fun logLinesJson(lines: List<LogLine>) = buildJsonArray {
    for (l in lines) addJsonObject {
        put("line", l.line)
        put("time", l.time)
        put("text", l.text)
        put("cut", l.cut)
    }
}

internal fun readLogEndResult(f: Fields): LogEnd {
    val end =
        LogEnd(
            f.list("lines", max = ProtocolLimits.MAX_FORGE_LOG_END_LINES, read = ::readLogLine),
            f.count("total"),
        )
    val json = buildJsonObject {
        put("lines", logLinesJson(end.lines))
        put("total", end.total)
    }
    if (json.toString().toByteArray().size > ProtocolLimits.MAX_FORGE_LOG_END_BYTES)
        invalid(f.path, "log end too large")
    return end
}

internal fun readLogResult(f: Fields): LogPage {
    val page =
        LogPage(
            f.list("lines", max = 2000, read = ::readLogLine),
            f.count("total"),
            f.count("dropped"),
            f.boolean("complete"),
            f.boolean("more"),
        )
    val json = buildJsonObject {
        put("lines", logLinesJson(page.lines))
        put("total", page.total)
        put("dropped", page.dropped)
        put("complete", page.complete)
        put("more", page.more)
    }
    if (json.toString().toByteArray().size > ProtocolLimits.MAX_FORGE_LOG_BYTES)
        invalid(f.path, "log too large")
    return page
}

internal fun readLogSearchResult(f: Fields): LogMatches {
    val matches = f.array("matches")
    if (matches.size > 200) invalid(f.at("matches"), "too many matches")
    return LogMatches(
        matches.map {
            readCount(it, f.at("matches")).also { n ->
                if (n == 0L) invalid(f.at("matches"), "invalid line")
            }
        },
        f.boolean("more"),
    )
}
