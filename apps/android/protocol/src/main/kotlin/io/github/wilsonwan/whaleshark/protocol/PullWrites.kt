package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

private val headPattern = Regex("(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")
private val threadPattern = Regex("[A-Za-z0-9_=-]{1,200}")

fun writableThread(id: String) = threadPattern.matches(id) && !token.containsMatchIn(id)

data class Anchor(val path: String, val side: String, val line: Int, val startLine: Int? = null) {
    val valid
        get() =
            forgePath(path) &&
                side in setOf("old", "new") &&
                line > 0 &&
                (startLine == null || startLine in 1 until line)
}

data class ReviewLine(val anchor: Anchor, val body: String)

const val GITHUB_REVERT = "github-revert"

data class Reverted(val number: Int) : ForgeChange

data class ChangedPull(val pullRequest: ForgePull) : ForgeChange

data class ReviewReceipt(val state: String, val submittedAt: Long)

data class Reviewed(val review: ReviewReceipt) : ForgeChange

data class ThreadState(val id: String, val resolved: Boolean)

data class Resolved(val thread: ThreadState) : ForgeChange

data class ReviewRequestsChanged(val accepted: Boolean) : ForgeChange

data class Updating(val accepted: Boolean) : ForgeChange

data class Merged(val merged: Boolean, val commit: String?) : ForgeChange

data class AutoSetting(val enabled: Boolean, val method: String?)

data class Automatic(val autoMerge: AutoSetting) : ForgeChange

private fun Fields.confirm(key: String) =
    boolean(key).also { if (!it) invalid(at(key), "expected true") }

object PullWrites {
    private fun changed(f: Fields) = ChangedPull(readForgePull(f.fields("pullRequest")))

    private fun posted(f: Fields) = Posted(readForgeComment(f.fields("comment")))

    val lineComment = SessionMethod("forge.lineComment", ::posted)
    val reply = SessionMethod("forge.reply", ::posted)
    val review =
        SessionMethod("forge.review") { f ->
            with(f.fields("review")) {
                Reviewed(
                    ReviewReceipt(
                        one("state", "approved", "changes-requested", "commented"),
                        count("submittedAt"),
                    )
                )
            }
        }
    val resolveThread =
        SessionMethod("forge.resolveThread") { f ->
            with(f.fields("thread")) {
                Resolved(ThreadState(match("id", threadPattern), boolean("resolved")))
            }
        }
    val editPullRequest = SessionMethod("forge.editPullRequest", ::changed)
    val requestReviews =
        SessionMethod("forge.requestReviews") { ReviewRequestsChanged(it.confirm("accepted")) }
    val revertPullRequest = SessionMethod("forge.revertPullRequest") { Reverted(it.itemNumber()) }
    val setDraft = SessionMethod("forge.setDraft", ::changed)
    val updateBranch = SessionMethod("forge.updateBranch") { Updating(it.confirm("accepted")) }
    val previewStackMerge = SessionMethod("forge.previewStackMerge", ::readStackPlan)
    val mergeStack = SessionMethod("forge.mergeStack", ::readStackReport)
    val merge =
        SessionMethod("forge.merge") { f ->
            Merged(
                f.confirm("merged"),
                f.orNull("commit") { _, _ -> f.match("commit", headPattern) },
            )
        }
    val setAutoMerge =
        SessionMethod("forge.setAutoMerge") { f ->
            with(f.fields("autoMerge")) {
                val enabled = boolean("enabled")
                val method = orNull("method") { _, _ -> one("method", "merge", "squash", "rebase") }
                if (enabled != (method != null)) invalid(at("method"), "unexpected method")
                Automatic(AutoSetting(enabled, method))
            }
        }
    val setPullRequestState = SessionMethod("forge.setPullRequestState", ::changed)
    val methods =
        setOf(
            lineComment,
            reply,
            review,
            resolveThread,
            editPullRequest,
            requestReviews,
            revertPullRequest,
            setDraft,
            updateBranch,
            mergeStack,
            merge,
            setAutoMerge,
            setPullRequestState,
        )
}

private fun JsonObjectBuilder.lineFields(value: ReviewLine) {
    val a = value.anchor
    require(a.valid && forgeCommentValid(value.body))
    put("path", a.path)
    put("side", a.side)
    put("line", a.line)
    a.startLine?.let { put("startLine", it) }
    put("body", value.body)
}

private fun JsonObjectBuilder.head(value: String, key: String = "expectedHead") {
    require(headPattern.matches(value))
    put(key, value)
}

private fun JsonObjectBuilder.method(value: String) {
    require(value in setOf("merge", "squash", "rebase"))
    put("method", value)
}

fun ForgeDestination.lineComment(number: Int, commit: String, line: ReviewLine) =
    call(PullWrites.lineComment, number) {
        head(commit, "commit")
        lineFields(line)
    }

fun ForgeDestination.reply(number: Int, thread: String, body: String) =
    call(PullWrites.reply, number) {
        require(writableThread(thread) && forgeCommentValid(body))
        put("thread", thread)
        put("body", body)
    }

fun ForgeDestination.review(
    number: Int,
    commit: String,
    event: String,
    body: String,
    comments: List<ReviewLine>,
) =
    call(PullWrites.review, number) {
        require(event in setOf("approve", "request-changes", "comment") && comments.size <= 50)
        require(event == "approve" && body.isEmpty() || forgeCommentValid(body))
        head(commit, "commit")
        put("event", event)
        put("body", body)
        putJsonArray("comments") { comments.forEach { addJsonObject { lineFields(it) } } }
    }

fun ForgeDestination.resolveThread(number: Int, thread: String, resolved: Boolean) =
    call(PullWrites.resolveThread, number) {
        require(writableThread(thread))
        put("thread", thread)
        put("resolved", resolved)
    }

private fun JsonObjectBuilder.description(title: String?, body: String?, key: String) {
    title?.let {
        require(forgeTitle(it))
        put("title", it.forgeTrim())
    }
    body?.let {
        require(it.codePointCount(0, it.length) <= 65536 && '\u0000' !in it)
        put(key, it)
    }
}

fun ForgeDestination.editPull(number: Int, updatedAt: Long, title: String?, body: String?) =
    call(PullWrites.editPullRequest, number) {
        require(updatedAt in 0..MAX_SAFE_INTEGER && (title != null || body != null))
        put("expectedUpdatedAt", updatedAt)
        description(title, body, "body")
    }

fun ForgeDestination.requestReviews(
    number: Int,
    reviewers: List<String>,
    teams: List<String>,
    remove: Boolean,
) =
    call(PullWrites.requestReviews, number) {
        require(reviewers.size + teams.size in 1..20)
        fun names(key: String, values: List<String>, limit: Int) {
            require(values.distinctBy { it.lowercase() }.size == values.size)
            require(values.all { it.length <= limit && it.matches(Regex("[a-zA-Z0-9_-]+")) })
            putJsonArray(key) { values.forEach { add(it) } }
        }
        names("reviewers", reviewers, 39)
        names("teams", teams, 100)
        put("remove", remove)
    }

fun ForgeDestination.revertPullRequest(number: Int, title: String, body: String, draft: Boolean) =
    call(PullWrites.revertPullRequest, number) {
        description(title, body, "body")
        put("draft", draft)
    }

fun ForgeDestination.setDraft(number: Int, draft: Boolean) =
    call(PullWrites.setDraft, number) { put("draft", draft) }

fun ForgeDestination.updateBranch(number: Int, commit: String) =
    call(PullWrites.updateBranch, number) { head(commit) }

fun ForgeDestination.merge(
    number: Int,
    commit: String,
    base: String?,
    method: String,
    title: String?,
    message: String?,
) =
    call(PullWrites.merge, number) {
        require(method != "rebase" || title == null && message == null)
        method(method)
        head(commit)
        if (base != null) put("expectedBase", base)
        description(title, message, "message")
    }

fun ForgeDestination.autoMerge(number: Int, enabled: Boolean, method: String?, commit: String?) =
    call(PullWrites.setAutoMerge, number) {
        require(enabled == (method != null) && enabled == (commit != null))
        put("enabled", enabled)
        if (enabled) {
            method(requireNotNull(method))
            head(requireNotNull(commit))
        }
    }

fun ForgeDestination.pullState(number: Int, closed: Boolean) =
    call(PullWrites.setPullRequestState, number) { put("state", if (closed) "closed" else "open") }
