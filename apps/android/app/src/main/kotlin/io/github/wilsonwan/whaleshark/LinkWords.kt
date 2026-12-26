package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** What the list and the header show of everything linked to a session. */
internal data class Linked(
    val pulls: Long,
    val issues: Long,
    val state: LinkState?,
    val ready: Boolean = false,
    /** How the one pull request stands on the forge, or null when there are several. */
    private val only: String? = null,
) {
    /** Whether the icon and the count are those of the issues. */
    val issuesOnly
        get() = pulls == 0L

    val count
        get() = if (issuesOnly) issues else pulls

    val icon
        get() = if (issuesOnly) LineIcons.circleDot else pullIcon(only)

    val tone
        get() =
            when {
                issuesOnly -> LinkTone.QUIET
                state == LinkState.FAILED -> LinkTone.FAILED
                ready -> LinkTone.READY
                state == LinkState.ATTENTION -> LinkTone.WAITING
                only == "closed" -> LinkTone.CLOSED
                only == "merged" || state == LinkState.DONE -> LinkTone.MERGED
                else -> LinkTone.QUIET
            }

    /** What a screen reader says for the icon and its count. */
    val label: String
        get() {
            val what = if (issuesOnly) counted(issues, "issue") else counted(pulls, "pull request")
            val stands = if (ready) "ready to merge" else state?.words
            return listOfNotNull(what, stands.takeUnless { issuesOnly }).joinToString(", ")
        }
}

private fun counted(count: Long, what: String) = if (count == 1L) "1 $what" else "$count ${what}s"

private val LinkState.words
    get() =
        when (this) {
            LinkState.FAILED -> "failed"
            LinkState.ATTENTION -> "needs you"
            LinkState.RUNNING -> "running"
            LinkState.OPEN -> "open"
            LinkState.DONE -> "done"
        }

/** An older server sends only the one pull request. */
internal fun EntityData.Session.linked(): Linked? {
    links
        ?.takeIf { it.pulls + it.issues > 0 }
        ?.let {
            val only = pullRequest?.state.takeIf { _ -> it.pulls == 1L }
            return Linked(it.pulls, it.issues, it.state, it.ready, only)
        }
    return pullRequest?.let { Linked(1, 0, it.linkState(), only = it.state) }
}

private fun SessionPull.linkState() =
    when {
        state == "merged" || state == "closed" -> LinkState.DONE
        failed > 0 -> LinkState.FAILED
        checks == "pending" -> LinkState.RUNNING
        else -> LinkState.OPEN
    }

internal enum class LinkTone {
    QUIET,
    FAILED,
    READY,
    WAITING,
    MERGED,
    CLOSED,
}

/** The icon of a pull request by how it stands on the forge. */
internal fun pullIcon(state: String?) =
    when (state) {
        "merged" -> LineIcons.gitMerge
        "closed" -> LineIcons.gitPullRequestClosed
        "draft" -> LineIcons.gitPullRequestDraft
        else -> LineIcons.gitPullRequest
    }

internal enum class LinkIcon {
    PULL,
    MERGED,
    CLOSED,
    READY,
    FAILED,
    ISSUE_OPEN,
    ISSUE_CLOSED,
}

internal data class LinkStatus(val words: String, val tone: LinkTone, val icon: LinkIcon)

internal fun SessionLink.status(): LinkStatus =
    when (this) {
        is LinkedIssue ->
            if (state == "closed") LinkStatus("Closed", LinkTone.QUIET, LinkIcon.ISSUE_CLOSED)
            else LinkStatus("Open", LinkTone.QUIET, LinkIcon.ISSUE_OPEN)
        is PullLink -> pullStatus()
    }

private fun PullLink.pullStatus() =
    when {
        state == "merged" -> LinkStatus("Merged", LinkTone.MERGED, LinkIcon.MERGED)
        state == "closed" -> LinkStatus("Closed", LinkTone.CLOSED, LinkIcon.CLOSED)
        checks.held != null && checks.held == checks.counts.failed ->
            LinkStatus("Waits for your yes", LinkTone.WAITING, LinkIcon.PULL)
        checks.summary == "failed" -> LinkStatus("Checks failed", LinkTone.FAILED, LinkIcon.FAILED)
        conflict == true -> LinkStatus("Conflicts", LinkTone.FAILED, LinkIcon.FAILED)
        reviewRequested -> LinkStatus("Waits for your review", LinkTone.WAITING, LinkIcon.PULL)
        review == "changes-requested" ->
            LinkStatus("Changes requested", LinkTone.WAITING, LinkIcon.PULL)
        ready -> LinkStatus("Ready to merge", LinkTone.READY, LinkIcon.READY)
        state == "draft" -> LinkStatus("Draft", LinkTone.QUIET, LinkIcon.PULL)
        checks.summary == "pending" -> LinkStatus("Checks running", LinkTone.QUIET, LinkIcon.PULL)
        else -> LinkStatus("Open", LinkTone.QUIET, LinkIcon.PULL)
    }

internal val PullLink.watchable
    get() = state == "open" || state == "draft"

internal fun WatchSummary?.word() =
    when (this?.state) {
        "on" -> "Watching"
        "paused" -> "Watching paused"
        else -> null
    }

/** Pull requests that stand together: a stack, or one by itself. */
internal sealed interface PullGroup {
    data class Single(val pull: PullLink) : PullGroup

    /** [pulls] are the linked layers as they are shown, the top one first. */
    data class Stack(val id: String, val base: String, val size: Long, val pulls: List<PullLink>) :
        PullGroup {
        val heading
            get() = "Stack of $size on $base"

        /** How a screen reader places [pull] in the stack. */
        fun place(pull: PullLink): String {
            val position = pull.stack?.position ?: return heading
            return "Layer $position of $size on $base, counted from the bottom"
        }
    }
}

internal fun Links.pullGroups(): List<PullGroup> {
    val layers = pulls.filter { it.stack != null }.groupBy { it.stack?.id }
    val seen = mutableSetOf<String>()
    return pulls.mapNotNull { pull ->
        val place = pull.stack ?: return@mapNotNull PullGroup.Single(pull)
        if (!seen.add(place.id)) return@mapNotNull null
        val linked = layers.getValue(place.id).sortedByDescending { it.stack?.position }
        PullGroup.Stack(
            place.id,
            stacks.find { it.id == place.id }?.base ?: linked.last().base,
            place.size,
            linked,
        )
    }
}
