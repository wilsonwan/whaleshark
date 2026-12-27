package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

internal val commentId = Regex("[A-Za-z0-9_=-]{1,200}")

private fun String.checked(max: Int, min: Int = 1): String {
    require(codePointCount(0, length) in min..max && '\u0000' !in this)
    return this
}

object Forge {
    val account = SessionMethod("forge.account", ::readForgeAccount)
    val issues = forgePage("issues", ::readForgeIssue)
    val pullRequests = forgePage("pullRequests", ::readForgePull)
    val runs = forgePage("runs", ::readForgeRun)
    val issue = SessionMethod("forge.issue", ::readForgeIssueResult)
    val comments = SessionMethod("forge.comments", ::readForgeComments)
    val comment = SessionMethod("forge.comment", ::readForgeCommentResult)
    val choices = SessionMethod("forge.choices", ::readForgeChoices)
    val pullRequest = SessionMethod("forge.pullRequest", ::readPullRequestResult)
    val changedFiles = SessionMethod("forge.changedFiles", ::readChangedFilesResult)
    val fileDiff = SessionMethod("forge.fileDiff", ::readFileDiffResult)
    val run = SessionMethod("forge.run", ::readRunResult)
    val log = SessionMethod("forge.log", ::readLogResult)
    val logEnd = SessionMethod("forge.logEnd", ::readLogEndResult)
    val logSearch = SessionMethod("forge.logSearch", ::readLogSearchResult)
    val startText = SessionMethod("forge.startText", ::readForgeStartText)
    val signIn = SessionMethod("forge.signIn") { it.runId("run") }
    val signInStop = SessionMethod("forge.signInStop") { Unit }
    val repositories = SessionMethod("forge.repositories", ::readRepositoryPage)
    val repository = SessionMethod("forge.repository", ::readListedRepository)
}

enum class ForgeTab(val method: SessionMethod<ForgePage>) {
    PULLS(Forge.pullRequests),
    ISSUES(Forge.issues),
    RUNS(Forge.runs),
}

data class ForgeFilter(
    val state: String? = null,
    val query: String? = null,
    val author: String? = null,
    val assignee: String? = null,
    val labels: List<String>? = null,
    val milestone: String? = null,
    val sort: String? = null,
    val review: String? = null,
    val checks: String? = null,
    val draft: Boolean? = null,
    val branch: String? = null,
    val event: String? = null,
    val status: String? = null,
    val actor: String? = null,
    val pullRequest: Int? = null,
) {
    fun json(tab: ForgeTab) = buildJsonObject {
        fun choice(key: String, value: String?, vararg options: String) {
            if (value != null) {
                require(value in options)
                put(key, value)
            }
        }
        fun login(key: String, value: String?) {
            if (value != null) {
                require(value.none(Char::isISOControl))
                put(key, value.checked(39))
            }
        }
        if (tab == ForgeTab.RUNS) {
            require(
                this@ForgeFilter ==
                    ForgeFilter(
                        branch = branch,
                        event = event,
                        status = status,
                        actor = actor,
                        pullRequest = pullRequest,
                    )
            )
            branch?.let {
                require(pullRequest == null && it.toByteArray().size <= 255)
                put("branch", it.checked(255))
            }
            event?.let {
                require(it.matches(Regex("[a-z_]{1,50}")))
                put("event", it)
            }
            choice("status", status, "queued", "running", "completed", "failed", "passed")
            login("actor", actor)
            pullRequest?.let {
                require(it > 0)
                put("pullRequest", it)
            }
        } else {
            require(
                branch == null &&
                    event == null &&
                    status == null &&
                    actor == null &&
                    pullRequest == null
            )
            if (tab == ForgeTab.ISSUES)
                require(state != "merged" && review == null && checks == null && draft == null)
            else require(milestone != "none")
            choice("state", state, "open", "closed", "all", "merged")
            choice("sort", sort, "updated", "created", "comments")
            query?.let {
                require(it.none { c -> c in "\r\n\u0085\u2028\u2029" })
                put("query", it.checked(256, 0))
            }
            login("author", author)
            login("assignee", assignee)
            labels?.let {
                require(it.size <= 5)
                put("labels", JsonArray(it.map { name -> JsonPrimitive(name.checked(100)) }))
            }
            milestone?.let { put("milestone", it.checked(255)) }
            choice(
                "review",
                review,
                "required",
                "approved",
                "changes-requested",
                "requested-from-me",
            )
            choice("checks", checks, "passed", "failed", "pending")
            draft?.let { put("draft", it) }
        }
    }
}

private fun JsonObjectBuilder.refresh(value: Boolean?) {
    value?.let { put("refresh", it) }
}

private fun JsonObjectBuilder.target(value: FileTarget) {
    when (value) {
        is FileTarget.Project -> value.id
        is FileTarget.Session -> value.id
    }.checked(ProtocolLimits.MAX_ENTITY_ID_LENGTH)
    fileTarget(value)
}

private fun JsonObjectBuilder.number(value: Int) {
    require(value > 0)
    put("number", value)
}

fun forgeAccount(refresh: Boolean? = null) =
    SessionCall(
        Forge.account,
        buildJsonObject {
            put("forge", "github")
            refresh(refresh)
        },
    )

fun forgeList(
    target: FileTarget,
    tab: ForgeTab,
    filter: ForgeFilter? = null,
    cursor: String? = null,
    limit: Int? = null,
    refresh: Boolean? = null,
) =
    SessionCall(
        tab.method,
        buildJsonObject {
            target(target)
            filter?.let { put("filter", it.json(tab)) }
            cursor?.let { put("cursor", it.checked(512)) }
            limit?.let {
                require(it in 1..50)
                put("limit", it)
            }
            refresh(refresh)
        },
    )

fun forgeChoices(
    target: FileTarget,
    refresh: Boolean? = null,
    reviewers: Boolean = false,
    cursor: String? = null,
) =
    SessionCall(
        Forge.choices,
        buildJsonObject {
            if (reviewers) put("reviewers", true)
            cursor?.let { put("cursor", it.checked(512)) }
            target(target)
            refresh(refresh)
        },
    )

fun forgeIssue(target: FileTarget, number: Int, refresh: Boolean? = null) =
    SessionCall(
        Forge.issue,
        buildJsonObject {
            target(target)
            number(number)
            refresh(refresh)
        },
    )

private fun JsonObjectBuilder.itemKind(kind: String) {
    require(kind == "issue" || kind == "pullRequest")
    put("kind", kind)
}

fun forgeComments(target: FileTarget, number: Int, cursor: String? = null, kind: String? = null) =
    SessionCall(
        Forge.comments,
        buildJsonObject {
            target(target)
            kind?.let { itemKind(it) }
            number(number)
            cursor?.let { put("cursor", it.checked(512)) }
        },
    )

fun forgeComment(target: FileTarget, id: String, kind: String? = null) =
    SessionCall(
        Forge.comment,
        buildJsonObject {
            target(target)
            kind?.let { itemKind(it) }
            require(commentId.matches(id))
            put("id", id)
        },
    )

private fun JsonObjectBuilder.repository(value: ForgeRepository) {
    putJsonObject("repository") {
        put("forge", value.forge)
        put("owner", value.owner)
        put("name", value.name)
    }
}

fun forgeStartText(
    target: FileTarget,
    number: Int,
    kind: String,
    repository: ForgeRepository? = null,
) =
    SessionCall(
        Forge.startText,
        buildJsonObject {
            target(target)
            number(number)
            itemKind(kind)
            repository?.let { repository(it) }
        },
    )

fun forgePullRequest(target: FileTarget, number: Int, refresh: Boolean? = null) =
    SessionCall(
        Forge.pullRequest,
        buildJsonObject {
            target(target)
            number(number)
            refresh(refresh)
        },
    )

internal val fileId = Regex("(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")

data class FileComparison(val repository: ForgeRepository, val pull: ForgePull)

private fun JsonObjectBuilder.comparison(value: FileComparison?) {
    if (value == null) return
    putJsonObject("comparison") {
        put("base", value.pull.base)
        put("headCommit", value.pull.headCommit)
        repository(value.repository)
    }
}

fun forgeChangedFiles(
    target: FileTarget,
    number: Int,
    cursor: String? = null,
    refresh: Boolean? = null,
    comparison: FileComparison? = null,
) =
    SessionCall(
        Forge.changedFiles,
        buildJsonObject {
            comparison(comparison)
            target(target)
            number(number)
            cursor?.let { put("cursor", it.checked(512)) }
            refresh(refresh)
        },
    )

fun forgeFileDiff(
    target: FileTarget,
    number: Int,
    path: String,
    refresh: Boolean? = null,
    comparison: FileComparison? = null,
    since: String? = null,
) =
    SessionCall(
        Forge.fileDiff,
        buildJsonObject {
            comparison(comparison)
            if (since != null) {
                require(comparison != null && fileId.matches(since))
                put("since", since)
            }
            target(target)
            number(number)
            require(forgePath(path))
            put("path", path)
            refresh(refresh)
        },
    )

fun forgeRun(target: FileTarget, run: String, refresh: Boolean? = null, pullRequest: Int? = null) =
    SessionCall(
        Forge.run,
        buildJsonObject {
            target(target)
            require(forgeReadId(run))
            put("run", run)
            if (pullRequest != null) {
                require(pullRequest > 0)
                put("pullRequest", pullRequest)
            }
            refresh(refresh)
        },
    )

fun forgeLog(target: FileTarget, job: String, from: Long, count: Int, refresh: Boolean? = null) =
    SessionCall(
        Forge.log,
        buildJsonObject {
            target(target)
            require(forgeReadId(job))
            put("job", job)
            require(from != 0L && from in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER)
            put("from", from)
            require(count in 1..2000)
            put("count", count)
            refresh(refresh)
        },
    )

fun forgeLogEnd(target: FileTarget, job: String) =
    SessionCall(
        Forge.logEnd,
        buildJsonObject {
            target(target)
            require(forgeReadId(job))
            put("job", job)
        },
    )

fun forgeLogSearch(target: FileTarget, job: String, text: String) =
    SessionCall(
        Forge.logSearch,
        buildJsonObject {
            target(target)
            require(forgeReadId(job))
            put("job", job)
            put("text", text.checked(200))
        },
    )
