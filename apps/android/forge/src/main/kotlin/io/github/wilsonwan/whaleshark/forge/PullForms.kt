package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.forge.ForgeOperation.*
import io.github.wilsonwan.whaleshark.protocol.*

fun PullDetail.mergeProblem(): String? =
    with(summary) {
        when {
            state != "open" -> "The pull request is no longer open for merging"
            !viewer.canMerge || mergeMethods.isEmpty() -> "You cannot merge this pull request"
            mergeable == "clean" || mergeable == "unstable" -> null
            mergeable == "unknown" -> null
            mergeable == "conflicting" -> "Resolve conflicts with $base"
            mergeable == "behind" -> "Bring in the latest changes from $base"
            review == "changes-requested" -> "Changes were asked for"
            review == "required" -> "A review is needed"
            checks.waitsForApproval -> "Checks need your approval"
            checks.summary == "failed" -> "Checks failed"
            checks.summary == "pending" -> "Checks are running"
            mergeable == "blocked" -> "A repository rule blocks merging"
            else -> "This pull request cannot be merged"
        }
    }

data class PendingLine(val commit: String, val line: ReviewLine)

fun PullDetail.offers(action: ForgeOperation, thread: String? = null): Boolean {
    val open = summary.state == "open"
    val merge =
        viewer.canMerge && mergeMethods.isNotEmpty() && summary.state !in setOf("merged", "closed")
    return when (action) {
        COMMENT,
        REVIEW,
        LINE -> true
        ASK,
        AGAIN,
        WITHDRAW -> viewer.canRequestReviews && (open || summary.state == "draft")
        EDIT -> viewer.canEdit
        REVERT -> summary.state == "merged" && viewer.canRevert == true
        CLOSE -> open || summary.state == "draft"
        REOPEN -> summary.state == "closed"
        READY -> summary.state == "draft"
        DRAFT -> open
        UPDATE -> open && summary.mergeable == "behind"
        MERGE -> merge
        ENABLE -> open && merge && !summary.autoMerge && summary.mergeable != "clean"
        DISABLE -> summary.autoMerge
        REPLY,
        RESOLVE,
        UNRESOLVE ->
            thread != null &&
                writableThread(thread) &&
                threads
                    .singleOrNull { it.id == thread }
                    ?.let {
                        if (action == REPLY) it.canReply
                        else it.canResolve && it.resolved == (action == UNRESOLVE)
                    } == true
        else -> false
    }
}

fun PullDetail.available(name: String, remove: Boolean = false): Boolean {
    val team = '/' in name
    val pending =
        if (team) requestedTeams.any { it.slug.equals(name.substringAfter('/'), true) }
        else requestedReviewers.any { it.login.equals(name, true) }
    return pending == remove &&
        (remove || !name.equals(summary.author?.login, true)) &&
        name.substringAfter('/').matches(Regex("[a-zA-Z0-9_-]+"))
}

internal fun ForgeForm.fingerprint(): List<Byte> =
    java.security.MessageDigest.getInstance("SHA-256")
        .digest(request().params.toString().toByteArray())
        .toList()

fun ForgeForm.problem(view: Browser): String? {
    val problem = validate(view)
    if (problem != null) return problem
    if (protectedWrites.isNotEmpty() && fingerprint() in protectedWrites)
        return "This change was already sent. Check the PR before making another change."
    return null
}

private fun ForgeForm.validate(view: Browser): String? {
    if (place.tab != ForgeTab.PULLS) return problem(view.detail)
    if (sent) return "This change may have happened. Check the PR before starting a new draft."
    val pull = view.selection.pull ?: return "Load the PR again."
    if (action == MERGE)
        pull.mergeProblem()?.let {
            return it
        }
    if (!pull.offers(action, key.thread)) return "This action is no longer available."
    if (action in setOf(REVIEW, LINE, MERGE, UPDATE, ENABLE) && commit != pull.summary.headCommit)
        return "The head changed. Compare your work with the new head."
    if (action in setOf(ASK, AGAIN, WITHDRAW)) {
        if (reviewers.size !in 1..20) return "Choose up to 20 reviewers."
        if (
            reviewers.distinctBy { it.lowercase() }.size != reviewers.size ||
                reviewers.any { !pull.available(it, action == WITHDRAW) }
        )
            return "Check the reviewers again."
    }
    if (action == REVIEW) {
        if (
            event !in setOf("approve", "request-changes", "comment") ||
                event != "comment" && !pull.viewer.canReview
        )
            return "Choose an available review event."
        if (
            lines.size > 50 ||
                lines.any {
                    it.commit != commit || !it.line.anchor.valid || !forgeCommentValid(it.line.body)
                }
        )
            return "Check each pending comment and choose its line on the reviewed head."
    }
    if (action == LINE && (anchor?.valid != true || view.anchor != null && anchor != view.anchor))
        return "Check the selected line and confirm where to post."

    if (action in setOf(MERGE, ENABLE)) {
        if (method !in pull.mergeMethods) return "Choose a merge method."
        if (method == "rebase") return null
        if (title.isNotEmpty() && !forgeTitle(title))
            return "Enter a non-blank title on one line, up to 256 characters."
    }
    refusals.values.firstOrNull()?.let {
        return it
    }
    if (action == REVERT && !forgeTitle(title))
        return "Enter a non-blank title on one line, up to 256 characters."
    if (action == EDIT) {
        if (conflict || original != Original(pull)) return "Compare your edit with the latest PR."
        if (changedTitle == null && changedBody == null) return "Change the title or body."
        if (changedTitle != null && !forgeTitle(title))
            return "Enter a non-blank title on one line, up to 256 characters."
        if (original.cut && body.isNotEmpty()) return "The full body is unavailable."
    }
    if ('\u0000' in body || body.codePointCount(0, body.length) > 65536)
        return "Check the body length and remove NUL characters."
    if (
        action in setOf(COMMENT, REPLY, LINE, REVIEW) &&
            !(action == REVIEW && event == "approve" && body.isEmpty()) &&
            !forgeCommentValid(body)
    )
        return "Enter a non-blank comment without controls, up to 65,503 characters."
    return null
}

internal fun ForgeForm.pullRequest(confirmation: Submission?): SessionCall<out ForgeChange> =
    with(place.destination) {
        val n = checkNotNull(number)
        when (action) {
            ASK,
            AGAIN,
            WITHDRAW ->
                requestReviews(
                    n,
                    reviewers.filterNot { '/' in it },
                    reviewers.filter { '/' in it }.map { it.substringAfter('/') },
                    action == WITHDRAW,
                )
            COMMENT -> comment(n, body)
            REVERT -> revertPullRequest(n, title, body, asDraft)
            EDIT -> editPull(n, checkNotNull(original).updatedAt, changedTitle, changedBody)
            CLOSE,
            REOPEN -> pullState(n, action == CLOSE)
            LINE -> lineComment(n, checkNotNull(commit), ReviewLine(checkNotNull(anchor), body))
            REVIEW -> review(n, checkNotNull(commit), event, body, lines.map { it.line })
            REPLY -> reply(n, checkNotNull(key.thread), body)
            RESOLVE,
            UNRESOLVE -> resolveThread(n, checkNotNull(key.thread), action == RESOLVE)
            READY,
            DRAFT -> setDraft(n, action == DRAFT)
            UPDATE -> updateBranch(n, checkNotNull(commit))
            MERGE ->
                merge(
                    n,
                    checkNotNull(commit),
                    confirmation?.let { checkNotNull(it.pull).summary.base },
                    method,
                    title.takeIf { method != "rebase" && it.isNotEmpty() },
                    body.takeIf { method != "rebase" && it.isNotEmpty() },
                )
            ENABLE,
            DISABLE -> autoMerge(n, action == ENABLE, method.takeIf { action == ENABLE }, commit)
            else -> error("Not a pull request action")
        }
    }
