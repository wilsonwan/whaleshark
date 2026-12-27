package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** Words for a pull request. They are [generated] when the agent wrote them. */
data class PullProposal(
    val title: String,
    val body: String,
    val base: String,
    val generated: Boolean,
)

/** The pull request is not [created] when the branch had an open one already. */
data class PublishedPull(val created: Boolean, val pullRequest: LinkedPull)

object PullPublishing {
    val generate =
        SessionMethod("pullRequests.generate") { f ->
            f.boolean("cut")
            PullProposal(
                f.text("title", 100),
                f.bounded("body", 8000),
                f.ref("base"),
                f.boolean("generated"),
            )
        }
    val publish =
        SessionMethod("pullRequests.publish") { f ->
            PublishedPull(f.boolean("created"), f.fields("pullRequest").linkedPull())
        }
}

const val MAX_PULL_TITLE = 256
const val MAX_PULL_BODY = 65_536

private val lineBreaks = "\r\n\u0085\u2028\u2029"

fun validPullTitle(text: String) =
    text.trim().let { title ->
        title.codePointCount(0, title.length) in 1..MAX_PULL_TITLE &&
            title.none { it in lineBreaks }
    }

fun validPullBody(text: String) = text.codePointCount(0, text.length) <= MAX_PULL_BODY

/** Asks for a title and a text. Without a [base] the server takes the one it suggests. */
fun proposePullRequest(
    session: String,
    base: String?,
    includeChanges: Boolean,
    paths: List<String>? = null,
) =
    SessionCall(
        PullPublishing.generate,
        buildJsonObject {
            require(base == null || validBranchName(base))
            put("session", entityId(session))
            if (base != null) put("base", base)
            put("includeChanges", includeChanges)
            if (paths != null) gitPaths(paths)
        },
    )

/** A commit made before the push: of what is staged, or of [all] changes. */
data class PullCommit(val message: String, val all: Boolean)

data class PullPlan(
    val title: String,
    val body: String,
    val base: String?,
    val draft: Boolean,
    val commit: PullCommit?,
    val expected: GitRepository? = null,
    val repository: ForgeRepository? = null,
)

fun publishPullRequest(session: String, plan: PullPlan) =
    SessionCall(
        PullPublishing.publish,
        buildJsonObject {
            require(validPullTitle(plan.title) && validPullBody(plan.body))
            require(plan.base == null || validBranchName(plan.base))
            require(plan.commit == null || validCommitMessage(plan.commit.message))
            put("session", entityId(session))
            expectedCheckout(plan.expected, plan.repository, checkIndex = plan.commit != null)
            put("title", plan.title)
            put("body", plan.body)
            if (plan.base != null) put("base", plan.base)
            put("draft", plan.draft)
            if (plan.commit != null)
                putJsonObject("commit") {
                    put("message", plan.commit.message)
                    put("all", plan.commit.all)
                }
        },
    )
