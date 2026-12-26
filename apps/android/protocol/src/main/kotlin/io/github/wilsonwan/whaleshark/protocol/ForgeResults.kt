package io.github.wilsonwan.whaleshark.protocol

internal fun Fields.bounded(key: String, max: Int) =
    string(key).also {
        if (it.codePointCount(0, it.length) > max) invalid(at(key), "too long")
    }

internal fun Fields.one(key: String, vararg allowed: String) =
    string(key).also {
        if (it !in allowed) invalid(at(key), "unknown value")
    }

/** A word a newer server may add to; one this version does not know reads as this. */
const val UNKNOWN_WORD = "unknown"

internal fun Fields.word(key: String, vararg known: String) =
    string(key).let { if (it in known) it else UNKNOWN_WORD }

private val forgeResults =
    setOf("passed", "failed", "cancelled", "skipped", "timed-out", "needs-action", "neutral")

internal fun Fields.forgeResult(key: String) =
    string(key).let { if (it in forgeResults) it else UNKNOWN_WORD }

internal fun Fields.match(key: String, pattern: Regex) =
    string(key).also {
        if (!pattern.matches(it)) invalid(at(key), "invalid value")
    }

internal fun Fields.positive(key: String) =
    count(key).also {
        if (it == 0L) invalid(at(key), "expected positive number")
    }

internal fun Fields.itemNumber() =
    positive("number")
        .also {
            if (it > Int.MAX_VALUE) invalid(at("number"), "item number too large")
        }
        .toInt()

internal fun Fields.ref(key: String) =
    string(key).also {
        if (it.toByteArray().size > ProtocolLimits.MAX_BASE_NAME_BYTES)
            invalid(at(key), "reference too long")
    }

internal fun Fields.identifier(key: String, max: Int) =
    text(key, max).also {
        if (it.any(Char::isISOControl)) invalid(at(key), "control in identifier")
    }

internal fun Fields.nextCursor() =
    orNull("next") { v, p ->
        readText(v, p, 512).also {
            if ('\u0000' in it) invalid(p, "invalid cursor")
        }
    }

private fun <T> Fields.values(
    key: String,
    read: (kotlinx.serialization.json.JsonElement, String) -> T,
): List<T> {
    val entries = array(key)
    if (entries.size > 10) invalid(at(key), "too many entries")
    return entries.mapIndexed { index, e -> read(e, "${at(key)}[$index]") }
}

sealed interface ForgeRow {
    val title: String
    val updatedAt: Long
    val url: String?
    val key: String
}

data class ForgeAccount(
    val state: String,
    val login: String? = null,
    val message: String? = null,
    /** GitHub refused a sign-in that the computer still keeps. */
    val expired: Boolean? = null,
)

internal fun readForgeAccount(f: Fields): ForgeAccount {
    val state = f.one("state", "signed-in", "signed-out", "unavailable")
    return if (state == "signed-in") ForgeAccount(state, login = f.text("login", 39))
    else
        ForgeAccount(
            state,
            message = f.text("message", 500),
            expired = f.optional("expired") { _, _ -> f.boolean("expired") },
        )
}

data class ForgeRepository(
    val forge: String,
    val owner: String,
    val name: String,
)

internal fun readForgeRepository(f: Fields) =
    ForgeRepository(
        forge = f.one("forge", "github"),
        owner = f.text("owner", 39),
        name = f.text("name", 100),
    )

data class ForgePerson(val login: String)

internal fun readForgePerson(f: Fields) = ForgePerson(login = f.identifier("login", 39))

data class ForgeLabel(
    val name: String,
    val color: String?,
    val description: String?,
)

internal fun readForgeLabel(f: Fields) =
    ForgeLabel(
        name = f.bounded("name", 100),
        color = f.orNull("color") { _, _ -> f.match("color", Regex("[a-fA-F0-9]{6}")) },
        description = f.orNull("description") { _, _ -> f.bounded("description", 200) },
    )

data class ForgeMilestone(
    val number: Int,
    val title: String,
    val state: String,
    val dueOn: Long?,
)

internal fun readForgeMilestone(f: Fields) =
    ForgeMilestone(
        number = f.itemNumber(),
        title = f.bounded("title", 255),
        state = f.word("state", "open", "closed"),
        dueOn = f.orNull("dueOn") { _, _ -> f.count("dueOn") },
    )

data class ForgeProgress(
    val total: Long,
    val completed: Long,
)

internal fun readForgeProgress(f: Fields) =
    ForgeProgress(
        total = f.count("total"),
        completed = f.count("completed"),
    )

data class ForgeComment(
    val id: String,
    val author: ForgePerson?,
    val editable: Boolean,
    val fromApp: Boolean?,
    val createdAt: Long,
    val updatedAt: Long,
    val body: String,
    val cut: Boolean,
)

internal fun readForgeComment(f: Fields) =
    ForgeComment(
        id = f.match("id", commentId),
        author = f.orNull("author") { _, _ -> readForgePerson(f.fields("author")) },
        editable = f.boolean("editable"),
        fromApp = f.optional("fromApp") { _, _ -> f.boolean("fromApp") },
        createdAt = f.count("createdAt"),
        updatedAt = f.count("updatedAt"),
        body = f.bounded("body", 65536),
        cut = f.boolean("cut"),
    )

data class ForgeComments(
    val items: List<ForgeComment>,
    val next: String?,
)

internal fun readForgeComments(f: Fields) =
    ForgeComments(
        items = f.list("items", max = 50, read = ::readForgeComment),
        next = f.nextCursor(),
    )

data class ForgeCommentResult(val comment: ForgeComment)

internal fun readForgeCommentResult(f: Fields) =
    ForgeCommentResult(comment = readForgeComment(f.fields("comment")))

data class ForgeStartText(val text: String, val remote: String? = null)

internal fun readForgeStartText(f: Fields) =
    ForgeStartText(f.text("text", 16384), f.optional("remote") { _, _ -> f.ref("remote") })

data class ForgeRelated(
    val number: Int,
    val title: String,
    val state: String,
)

internal fun readForgeRelated(f: Fields) =
    ForgeRelated(
        number = f.itemNumber(),
        title = f.bounded("title", 300),
        state = f.word("state", "open", "closed"),
    )

data class ForgeIssue(
    val number: Int,
    override val title: String,
    val state: String,
    override val url: String?,
    val author: ForgePerson?,
    val labels: List<ForgeLabel>,
    val labelsMore: Boolean,
    val assignees: List<ForgePerson>,
    val assigneesMore: Boolean,
    val milestone: ForgeMilestone?,
    val comments: Long,
    val createdAt: Long,
    override val updatedAt: Long,
    val stateReason: String?,
    val subIssues: ForgeProgress?,
    val startedSessions: List<String> = emptyList(),
) : ForgeRow {
    override val key
        get() = number.toString()
}

internal fun readForgeIssue(f: Fields) =
    ForgeIssue(
        number = f.itemNumber(),
        title = f.bounded("title", 300),
        state = f.word("state", "open", "closed"),
        url = f.orNull("url") { _, _ -> f.text("url", 2000) },
        author = f.orNull("author") { _, _ -> readForgePerson(f.fields("author")) },
        labels = f.list("labels", max = 20, read = ::readForgeLabel),
        labelsMore = f.boolean("labelsMore"),
        assignees = f.list("assignees", max = 10, read = ::readForgePerson),
        assigneesMore = f.boolean("assigneesMore"),
        milestone = f.orNull("milestone") { _, _ -> readForgeMilestone(f.fields("milestone")) },
        comments = f.count("comments"),
        createdAt = f.count("createdAt"),
        updatedAt = f.count("updatedAt"),
        stateReason =
            f.orNull("stateReason") { _, _ ->
                f.word("stateReason", "completed", "not-planned", "duplicate", "reopened")
            },
        subIssues = f.orNull("subIssues") { _, _ -> readForgeProgress(f.fields("subIssues")) },
        startedSessions = f.startedSessions(),
    )

data class ForgeViewer(
    val canEdit: Boolean,
    val canComment: Boolean,
)

internal fun readForgeViewer(f: Fields) =
    ForgeViewer(
        canEdit = f.boolean("canEdit"),
        canComment = f.boolean("canComment"),
    )

data class ForgeDetail(
    val number: Int,
    override val title: String,
    val state: String,
    override val url: String?,
    val author: ForgePerson?,
    val labels: List<ForgeLabel>,
    val labelsMore: Boolean,
    val assignees: List<ForgePerson>,
    val assigneesMore: Boolean,
    val milestone: ForgeMilestone?,
    val comments: Long,
    val createdAt: Long,
    override val updatedAt: Long,
    val stateReason: String?,
    val subIssues: ForgeProgress?,
    val body: String,
    val cut: Boolean,
    val commentPage: ForgeComments,
    val locked: Boolean,
    val parent: ForgeRelated?,
    val subIssueItems: List<ForgeRelated>,
    val subIssuesMore: Boolean,
    val viewer: ForgeViewer,
    val startedSessions: List<String> = emptyList(),
) : ForgeRow {
    override val key
        get() = number.toString()
}

internal fun readForgeDetail(f: Fields) =
    ForgeDetail(
        number = f.itemNumber(),
        title = f.bounded("title", 300),
        state = f.word("state", "open", "closed"),
        url = f.orNull("url") { _, _ -> f.text("url", 2000) },
        author = f.orNull("author") { _, _ -> readForgePerson(f.fields("author")) },
        labels = f.list("labels", max = 20, read = ::readForgeLabel),
        labelsMore = f.boolean("labelsMore"),
        assignees = f.list("assignees", max = 10, read = ::readForgePerson),
        assigneesMore = f.boolean("assigneesMore"),
        milestone = f.orNull("milestone") { _, _ -> readForgeMilestone(f.fields("milestone")) },
        comments = f.count("comments"),
        createdAt = f.count("createdAt"),
        updatedAt = f.count("updatedAt"),
        stateReason =
            f.orNull("stateReason") { _, _ ->
                f.word("stateReason", "completed", "not-planned", "duplicate", "reopened")
            },
        subIssues = f.orNull("subIssues") { _, _ -> readForgeProgress(f.fields("subIssues")) },
        body = f.bounded("body", 65536),
        cut = f.boolean("cut"),
        commentPage = readForgeComments(f.fields("commentPage")),
        locked = f.boolean("locked"),
        parent = f.orNull("parent") { _, _ -> readForgeRelated(f.fields("parent")) },
        subIssueItems = f.list("subIssueItems", max = 50, read = ::readForgeRelated),
        subIssuesMore = f.boolean("subIssuesMore"),
        viewer = readForgeViewer(f.fields("viewer")),
        startedSessions = f.startedSessions(),
    )

data class ForgeIssueResult(
    val repository: ForgeRepository,
    val issue: ForgeDetail,
)

internal fun readForgeIssueResult(f: Fields) =
    ForgeIssueResult(
        repository = readForgeRepository(f.fields("repository")),
        issue = readForgeDetail(f.fields("issue")),
    )

data class ForgeCounts(
    val passed: Long,
    val failed: Long,
    val pending: Long,
    val skipped: Long,
)

internal fun readForgeCounts(f: Fields) =
    ForgeCounts(
        passed = f.count("passed"),
        failed = f.count("failed"),
        pending = f.count("pending"),
        skipped = f.count("skipped"),
    )

data class ForgeChecks(
    val summary: String,
    val counts: ForgeCounts,
    val held: Long? = null,
) {
    val waitsForApproval
        get() = counts.failed > 0 && held == counts.failed
}

internal fun readForgeChecks(f: Fields) =
    ForgeChecks(
        summary = f.word("summary", "none", "pending", "passed", "failed"),
        counts = readForgeCounts(f.fields("counts")),
        held = f.optional("held") { _, _ -> f.count("held") },
    )

data class ForgePull(
    val number: Int,
    override val title: String,
    val state: String,
    override val url: String?,
    val author: ForgePerson?,
    val labels: List<ForgeLabel>,
    val labelsMore: Boolean,
    val assignees: List<ForgePerson>,
    val assigneesMore: Boolean,
    val milestone: ForgeMilestone?,
    val comments: Long,
    val createdAt: Long,
    override val updatedAt: Long,
    val head: String,
    val base: String,
    val headCommit: String,
    val checks: ForgeChecks,
    val review: String?,
    val mergeable: String,
    val autoMerge: Boolean,
    val additions: Long,
    val deletions: Long,
    val changedFiles: Long,
    val sessions: List<String>,
    val fromFork: Boolean = false,
) : ForgeRow {
    override val key
        get() = number.toString()
}

internal fun readForgePull(f: Fields) =
    ForgePull(
        number = f.itemNumber(),
        title = f.bounded("title", 300),
        state = f.word("state", "open", "draft", "merged", "closed"),
        url = f.orNull("url") { _, _ -> f.text("url", 2000) },
        author = f.orNull("author") { _, _ -> readForgePerson(f.fields("author")) },
        labels = f.list("labels", max = 20, read = ::readForgeLabel),
        labelsMore = f.boolean("labelsMore"),
        assignees = f.list("assignees", max = 10, read = ::readForgePerson),
        assigneesMore = f.boolean("assigneesMore"),
        milestone = f.orNull("milestone") { _, _ -> readForgeMilestone(f.fields("milestone")) },
        comments = f.count("comments"),
        createdAt = f.count("createdAt"),
        updatedAt = f.count("updatedAt"),
        head = f.ref("head"),
        base = f.ref("base"),
        headCommit = f.match("headCommit", Regex("(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")),
        checks = readForgeChecks(f.fields("checks")),
        review =
            f.orNull("review") { _, _ ->
                f.word("review", "approved", "changes-requested", "required")
            },
        mergeable =
            f.word(
                "mergeable",
                "clean",
                "behind",
                "blocked",
                "conflicting",
                "unstable",
                "draft",
                "unknown",
            ),
        autoMerge = f.boolean("autoMerge"),
        additions = f.count("additions"),
        deletions = f.count("deletions"),
        changedFiles = f.count("changedFiles"),
        sessions = f.values("sessions", ::readSessionId),
        fromFork = f.optional("fromFork") { _, _ -> f.boolean("fromFork") } ?: false,
    )

private fun Fields.startedSessions() =
    if ("startedSessions" in json) values("startedSessions", ::readSessionId) else emptyList()

private fun readSessionId(value: kotlinx.serialization.json.JsonElement, path: String) =
    readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)

data class ForgeRun(
    val id: String,
    val number: Long,
    val attempt: Long,
    override val title: String,
    val workflow: String,
    val event: String,
    val branch: String?,
    val headCommit: String,
    val actor: ForgePerson?,
    val pullRequests: List<Int>,
    val pullRequestsMore: Boolean,
    override val url: String?,
    val status: String,
    val result: String?,
    val startedAt: Long?,
    val createdAt: Long,
    override val updatedAt: Long,
) : ForgeRow {
    override val key
        get() = id
}

internal fun readForgeRun(f: Fields) =
    ForgeRun(
        id = f.identifier("id", 40),
        number = f.positive("number"),
        attempt = f.positive("attempt"),
        title = f.bounded("title", 300),
        workflow = f.bounded("workflow", 200),
        event = f.bounded("event", 50),
        branch = f.orNull("branch") { _, _ -> f.ref("branch") },
        headCommit = f.match("headCommit", Regex("(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")),
        actor = f.orNull("actor") { _, _ -> readForgePerson(f.fields("actor")) },
        pullRequests =
            f.values("pullRequests") { value, path ->
                readCount(value, path)
                    .also { if (it !in 1..Int.MAX_VALUE) invalid(path, "invalid number") }
                    .toInt()
            },
        pullRequestsMore = f.boolean("pullRequestsMore"),
        url = f.orNull("url") { _, _ -> f.text("url", 2000) },
        status = f.word("status", "queued", "waiting", "running", "completed"),
        result = f.orNull("result") { _, _ -> f.forgeResult("result") },
        startedAt = f.orNull("startedAt") { _, _ -> f.count("startedAt") },
        createdAt = f.count("createdAt"),
        updatedAt = f.count("updatedAt"),
    )

data class ForgeLabels(
    val items: List<ForgeLabel>,
    val more: Boolean,
)

internal fun readForgeLabels(f: Fields) =
    ForgeLabels(
        items = f.list("items", max = 500, read = ::readForgeLabel),
        more = f.boolean("more"),
    )

data class ForgeMilestones(
    val items: List<ForgeMilestone>,
    val more: Boolean,
)

internal fun readForgeMilestones(f: Fields) =
    ForgeMilestones(
            items = f.list("items", max = 200, read = ::readForgeMilestone),
            more = f.boolean("more"),
        )
        .also { choices ->
            val open = choices.items.count { it.state == "open" }
            if (open > 100 || choices.items.size - open > 100)
                invalid(f.at("items"), "too many milestones")
        }

data class ForgePeople(
    val items: List<ForgePerson>,
    val more: Boolean,
)

internal fun readForgePeople(f: Fields) =
    ForgePeople(
        items = f.list("items", max = 500, read = ::readForgePerson),
        more = f.boolean("more"),
    )

data class ForgeTeam(val slug: String)

data class ForgeTeams(val items: List<ForgeTeam>, val more: Boolean)

internal fun readForgeTeam(f: Fields) = ForgeTeam(f.match("slug", Regex("[a-zA-Z0-9_-]{1,100}")))

data class ForgeChoices(
    val labels: ForgeLabels,
    val milestones: ForgeMilestones,
    val assignable: ForgePeople,
    val teams: ForgeTeams? = null,
    val next: String? = null,
)

internal fun readForgeChoices(f: Fields) =
    ForgeChoices(
        labels = readForgeLabels(f.fields("labels")),
        milestones = readForgeMilestones(f.fields("milestones")),
        assignable = readForgePeople(f.fields("assignable")),
        next = f.optional("next") { _, _ -> f.nextCursor() },
        teams =
            f.optional("teams") { _, _ ->
                val teams = f.fields("teams")
                ForgeTeams(
                    teams.list("items", max = 500, read = ::readForgeTeam),
                    teams.boolean("more"),
                )
            },
    )

data class ForgePage(
    val repository: ForgeRepository,
    val items: List<ForgeRow>,
    val next: String?,
    val total: Long,
    val capped: Boolean,
    val unreadable: Long,
)

internal fun forgePage(name: String, read: (Fields) -> ForgeRow) =
    SessionMethod("forge.$name") { f ->
        ForgePage(
            readForgeRepository(f.fields("repository")),
            f.list("items", max = 50, read = read),
            f.nextCursor(),
            f.count("total"),
            f.boolean("capped"),
            f.count("unreadable"),
        )
    }
