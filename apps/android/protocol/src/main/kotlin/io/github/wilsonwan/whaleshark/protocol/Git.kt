package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

const val GIT_STATUS_PAGES = "git-status-pages"
const val GIT_INIT = "git-init"
const val GIT_COMMIT_CHECKOUT = "git-commit-checkout"
const val GIT_COMMIT_INDEX = "git-commit-index"
const val GIT_PUSH_CHECKOUT = "git-push-checkout"
const val GIT_PUSH_HOOKS = "git-push-hooks"
const val GIT_PUSH_EXPECTED = "git-push-expected"
const val GIT_BRANCH_REVIEW = "git-branch-review"
const val GIT_TURN_CHANGES = "git-turn-changes"
const val GIT_COMMITS = "git-commits"
const val PULL_PUBLISH_EXPECTED = "pull-publish-expected"
const val GIT_AUTO_STAGE = "git-auto-stage"
const val PUT_ON_GITHUB = "put-on-github"

data class BranchCommit(val id: String, val subject: String, val at: Long)

data class GitComparison(val name: String? = null, val remote: String? = null) {
    init {
        require(name == null || validBranchName(name))
        require(remote == null || name != null && validBranchName(remote))
    }

    val label
        get() = remote?.let { "$it/$name" } ?: name ?: "Automatic"
}

internal fun JsonObjectBuilder.putComparison(value: GitComparison?) {
    if (value == null) return
    if (value.name == null) put("comparison", "auto")
    else
        putJsonObject("comparison") {
            put("name", value.name)
            put("remote", value.remote)
        }
}

data class BranchCommits(
    val base: String?,
    val commits: List<BranchCommit>,
    val more: Boolean,
    val scope: String? = null,
)

enum class GitEntryKind {
    CHANGED,
    UNTRACKED,
    CONFLICTED,
}

/**
 * One file of a status. [staged] and [unstaged] name the change on each side, [oldPath] is where a
 * staged rename or copy came from, and [conflict] says how a conflicted file conflicts. A file that
 * is [leftOut] likely holds a secret, and only staging its own path stages it.
 */
data class GitEntry(
    val kind: GitEntryKind,
    val path: String,
    val submodule: Boolean,
    val staged: String? = null,
    val unstaged: String? = null,
    val oldPath: String? = null,
    val conflict: String? = null,
    val leftOut: Boolean = false,
)

/** [ahead] and [behind] are null when the upstream is [gone]. */
data class GitUpstream(val name: String, val gone: Boolean, val ahead: Long?, val behind: Long?)

data class GitCounts(
    val conflicted: Long,
    val staged: Long,
    val unstaged: Long,
    val untracked: Long,
)

/**
 * [entries] hold conflicted files first, then those with something staged, then other changed ones,
 * then untracked ones. [counts] count every file, listed or not, and are lower bounds when the
 * status is not [complete].
 */
data class GitRepository(
    val root: String,
    val branch: String?,
    val head: String?,
    val upstream: GitUpstream?,
    val operation: String?,
    val entries: List<GitEntry>,
    val counts: GitCounts,
    val complete: Boolean,
    val truncated: Boolean,
    val unlisted: Long,
    val noRemote: Boolean? = null,
    val pushAhead: Long? = null,
    val pushBehind: Long? = null,
    val index: String? = null,
)

data class StatusCursor(val group: Long, val path: String)

/** The [repository] is null when the [folder] is not inside a Git working tree. */
data class GitStatus(
    val folder: String,
    val repository: GitRepository?,
    val gitDirectory: Boolean? = null,
    val next: StatusCursor? = null,
)

/** The [status] is null when it could not be read after the change, which was made all the same. */
data class GitWritten(
    val status: GitStatus?,
    val commit: String? = null,
    /** The branch that was started. */
    val branch: String? = null,
)

/**
 * [message] is one line, empty when there is nothing to describe, and [body] stands below it. It is
 * [generated] when a model wrote it.
 */
data class WrittenMessage(val message: String, val generated: Boolean, val body: String? = null) {
    val text
        get() = if (body == null) message else "$message\n\n$body"
}

data class ReviewTurn(val turn: Long, val number: Long, val at: Long)

data class TurnFile(val path: String, val change: String, val uncertain: Boolean)

data class TurnChanges(
    val turns: List<ReviewTurn>,
    val selected: Long?,
    val state: String,
    val files: List<TurnFile>,
    val more: Boolean,
    val incomplete: Boolean?,
)

internal fun readTurnChanges(f: Fields) =
    TurnChanges(
        f.list("turns") {
            ReviewTurn(it.positive("turn"), it.positive("number"), it.count("at"))
        },
        f.orNull("selected") { _, _ -> f.positive("selected") },
        f.word("state", "ready", "pending", "unavailable"),
        f.list("files", max = 500) {
            TurnFile(
                it.gitPath("path"),
                it.word("change", "added", "modified", "deleted"),
                it.boolean("uncertain"),
            )
        },
        f.boolean("more"),
        f.optional("incomplete") { _, _ -> f.boolean("incomplete") },
    )

data class BranchFile(val path: String, val change: String, val oldPath: String? = null)

data class CommitDetails(val message: String, val author: String, val authoredAt: Long)

data class GitBranchChanges(
    val base: String?,
    val files: List<BranchFile>,
    val more: Boolean,
    val details: CommitDetails? = null,
) {
    val paths
        get() = files.map { it.path }
}

internal fun readBranchCommits(f: Fields) =
    BranchCommits(
        f.orNull("base") { _, _ -> f.bounded("base", Limits.MAX_PATH_LENGTH) },
        f.list("commits", max = 50) {
            BranchCommit(it.match("id", commitId), it.string("subject"), it.count("at"))
        },
        f.boolean("more"),
        f.optional("scope") { _, _ -> f.word("scope", "branch", "history") },
    )

internal fun readBranchChanges(f: Fields) =
    GitBranchChanges(
        f.orNull("base") { _, _ -> f.bounded("base", Limits.MAX_PATH_LENGTH) },
        f.list("files", max = 500) {
            val change = it.word("change", "added", "modified", "deleted", "renamed")
            it.presentIf("oldPath", change == "renamed")
            BranchFile(
                it.gitPath("path"),
                change,
                it.optional("oldPath") { _, _ -> it.gitPath("oldPath") },
            )
        },
        f.boolean("more"),
        f.optional("details") { _, _ ->
            val details = f.fields("details")
            CommitDetails(
                details.string("message"),
                details.string("author"),
                details.count("authoredAt"),
            )
        },
    )

enum class GitSide(val wire: String) {
    STAGED("staged"),
    UNSTAGED("unstaged"),
    BASE("base"),
    COMMIT("commit"),
}

private val stagedChanges =
    arrayOf("added", "modified", "deleted", "renamed", "copied", "type-changed")
private val unstagedChanges = arrayOf("modified", "deleted", "type-changed")
private val conflicts =
    arrayOf(
        "both-modified",
        "both-added",
        "both-deleted",
        "added-by-us",
        "added-by-them",
        "deleted-by-us",
        "deleted-by-them",
    )

private fun Fields.gitPath(key: String) =
    string(key).also { if (!validFilePath(it)) invalid(at(key), "invalid path") }

internal fun Fields.realPath(key: String) =
    text(key, Limits.MAX_PATH_LENGTH).also {
        if (!isLocalPath(it)) invalid(at(key), "expected an absolute path")
    }

private fun readEntry(f: Fields): GitEntry {
    val kind = f.enum<GitEntryKind>("kind")
    val path = f.gitPath("path")
    val submodule = f.boolean("submodule")
    return when (kind) {
        GitEntryKind.CHANGED -> {
            val staged = f.orNull("staged") { _, _ -> f.word("staged", *stagedChanges) }
            val unstaged = f.orNull("unstaged") { _, _ -> f.word("unstaged", *unstagedChanges) }
            f.presentIf("oldPath", staged == "renamed" || staged == "copied")
            GitEntry(
                kind,
                path,
                submodule,
                staged,
                unstaged,
                f.optional("oldPath") { _, _ -> f.gitPath("oldPath") },
            )
        }
        GitEntryKind.UNTRACKED ->
            GitEntry(
                kind,
                path,
                submodule,
                leftOut = f.optional("leftOut", ::readBoolean) == true,
            )
        GitEntryKind.CONFLICTED ->
            GitEntry(kind, path, submodule, conflict = f.word("conflict", *conflicts))
    }
}

private fun readRepository(f: Fields): GitRepository {
    val counts = f.fields("counts")
    return GitRepository(
        f.realPath("root"),
        f.orNull("branch") { _, _ -> f.bounded("branch", Limits.MAX_PATH_LENGTH) },
        f.orNull("head") { _, _ -> f.match("head", commitId) },
        f.orNull("upstream") { _, _ ->
            val u = f.fields("upstream")
            val gone = u.boolean("gone")
            val ahead = u.orNull("ahead") { _, _ -> u.count("ahead") }
            val behind = u.orNull("behind") { _, _ -> u.count("behind") }
            if (gone != (ahead == null) || gone != (behind == null))
                invalid(u.path, "expected ahead and behind exactly when the upstream is there")
            GitUpstream(u.bounded("name", Limits.MAX_PATH_LENGTH), gone, ahead, behind)
        },
        f.orNull("operation") { _, _ ->
            f.word("operation", "merge", "rebase", "cherry-pick", "revert", "bisect")
        },
        f.list("entries", max = MAX_STATUS_ENTRIES, read = ::readEntry),
        GitCounts(
            counts.count("conflicted"),
            counts.count("staged"),
            counts.count("unstaged"),
            counts.count("untracked"),
        ),
        f.boolean("complete"),
        f.boolean("truncated"),
        f.count("unlisted"),
        f.optional("noRemote") { _, _ -> f.boolean("noRemote") },
        f.optional("pushAhead") { _, _ -> f.count("pushAhead") },
        f.optional("pushBehind") { _, _ -> f.count("pushBehind") },
        f.optional("index") { _, _ -> f.match("index", Regex("[0-9a-f]{64}")) },
    )
}

private val commitId = Regex("[0-9a-f]{40}|[0-9a-f]{64}")

/** The most entries a status lists. */
private const val MAX_STATUS_ENTRIES = 1000

internal fun readGitStatus(f: Fields) =
    GitStatus(
        f.realPath("folder"),
        f.orNull("repository") { _, _ -> readRepository(f.fields("repository")) },
        f.optional("gitDirectory") { _, _ -> f.boolean("gitDirectory") },
        f.optional("next") { _, _ ->
            val next = f.fields("next")
            val group = next.count("group")
            if (group > 3) invalid(next.at("group"), "invalid status group")
            StatusCursor(group, next.gitPath("path"))
        },
    )

internal fun readGitDiff(f: Fields) =
    readDiffResult(
        f,
        ::validFilePath,
        { hidden, counted ->
            when (hidden) {
                null -> counted
                "binary" -> !counted
                else -> true
            }
        },
        "binary",
        "too-large",
        "not-utf8",
    )

fun gitInit(target: FileTarget) =
    SessionCall(SessionMethods.gitInit, buildJsonObject { fileTarget(target) })

fun gitStatus(target: FileTarget, after: StatusCursor? = null) =
    SessionCall(
        SessionMethods.gitStatus,
        buildJsonObject {
            fileTarget(target)
            if (after != null)
                putJsonObject("after") {
                    put("group", after.group)
                    put("path", after.path)
                }
        },
    )

fun gitDiff(
    target: FileTarget,
    path: String,
    side: GitSide,
    oldPath: String? = null,
    commit: String? = null,
    comparison: GitComparison? = null,
) =
    SessionCall(
        SessionMethods.gitDiff,
        buildJsonObject {
            require(validFilePath(path) && oldPath?.let(::validFilePath) != false)
            require(oldPath == null || side != GitSide.UNSTAGED)
            require(comparison == null || side == GitSide.BASE)
            putComparison(comparison)
            fileTarget(target)
            put("path", path)
            if (oldPath != null) put("oldPath", oldPath)
            put("side", side.wire)
            require((side == GitSide.COMMIT) == (commit != null))
            if (commit != null) put("commit", commit)
        },
    )

private fun Fields.statusAfter() = orNull("status") { _, _ -> readGitStatus(fields("status")) }

const val GIT_SWITCH = "git-switch"
const val GIT_CREATE_BRANCH = "git-create-branch"

data class GitBranch(val name: String, val remote: String?, val inUse: Boolean) {
    val label
        get() = remote?.let { "$it/$name" } ?: name
}

fun gitBranches(target: FileTarget, forComparison: Boolean = false) =
    SessionCall(
        GitWrites.branches,
        buildJsonObject {
            fileTarget(target)
            if (forComparison) put("forComparison", true)
        },
    )

fun gitSwitchBranch(target: FileTarget, name: String, remote: String?) =
    SessionCall(
        GitWrites.switchBranch,
        buildJsonObject {
            fileTarget(target)
            put("name", name)
            put("remote", remote)
        },
    )

fun gitCreateBranch(target: FileTarget, name: String) =
    SessionCall(
        GitWrites.createBranch,
        buildJsonObject {
            fileTarget(target)
            put("name", name)
        },
    )

object GitWrites {
    private fun written(f: Fields) = GitWritten(f.statusAfter())

    val stage = SessionMethod("git.stage", ::written)
    val unstage = SessionMethod("git.unstage", ::written)
    val commit =
        SessionMethod("git.commit") { GitWritten(it.statusAfter(), it.match("commit", commitId)) }
    val stop = SessionMethod("git.stop") { Unit }
    val fetch = SessionMethod("git.fetch", ::written)
    val pull = SessionMethod("git.pull", ::written)
    val push = SessionMethod("git.push", ::written)
    val branches =
        SessionMethod("git.branches") { result ->
            result.list("branches") {
                GitBranch(
                    it.bounded("name", Limits.MAX_PATH_LENGTH),
                    it.orNull("remote") { _, _ -> it.bounded("remote", Limits.MAX_PATH_LENGTH) },
                    it.boolean("inUse"),
                )
            }
        }
    val switchBranch = SessionMethod("git.switchBranch", ::written)
    val createBranch = SessionMethod("git.createBranch", ::written)
    val putOnGitHub = SessionMethod("git.putOnGitHub", ::written)
    val owners =
        SessionMethod("git.repositoryOwners") { f ->
            f.list("owners", min = 1) { it.bounded("login", 39) }
        }
    val startBranch =
        SessionMethod("git.startBranch") {
            GitWritten(it.statusAfter(), branch = it.bounded("branch", Limits.MAX_PATH_LENGTH))
        }
    val writeMessage =
        SessionMethod("git.writeMessage") {
            WrittenMessage(
                it.bounded("message", MAX_WRITTEN_MESSAGE),
                it.boolean("generated"),
                it.optional("body") { value, path -> readText(value, path, MAX_WRITTEN_BODY) },
            )
        }
}

/** The most paths that one call stages or unstages. */
const val MAX_STAGED_PATHS = 1000

private const val MAX_WRITTEN_MESSAGE = 200
private const val MAX_WRITTEN_BODY = 4000

const val MAX_COMMIT_MESSAGE = 20_000

internal fun JsonObjectBuilder.gitPaths(paths: List<String>) {
    require(paths.size in 1..MAX_STAGED_PATHS && paths.all(::validFilePath))
    putJsonArray("paths") { for (path in paths.distinct()) add(path) }
}

/** Without [paths] it takes every change of the repository. */
private fun staging(
    method: SessionMethod<GitWritten>,
    target: FileTarget,
    paths: List<String>?,
    expected: GitRepository?,
    destination: ForgeRepository?,
) =
    SessionCall(
        method,
        buildJsonObject {
            fileTarget(target)
            expectedCheckout(expected, destination, allowDetached = true, checkIndex = true)
            if (paths == null) put("all", true) else gitPaths(paths)
        },
    )

fun gitStage(
    target: FileTarget,
    paths: List<String>? = null,
    expected: GitRepository? = null,
    destination: ForgeRepository? = null,
) = staging(GitWrites.stage, target, paths, expected, destination)

fun gitUnstage(
    target: FileTarget,
    paths: List<String>? = null,
    expected: GitRepository? = null,
    destination: ForgeRepository? = null,
) = staging(GitWrites.unstage, target, paths, expected, destination)

fun validCommitMessage(text: String) =
    text.trim().let { it.codePointCount(0, it.length) in 1..MAX_COMMIT_MESSAGE }

/** With [all], stages changes first if the index has no staged changes. */
fun gitCommit(
    target: FileTarget,
    message: String,
    all: Boolean = false,
    checkout: GitRepository? = null,
) =
    SessionCall(
        GitWrites.commit,
        buildJsonObject {
            require(validCommitMessage(message))
            fileTarget(target)
            put("message", message)
            if (all) put("all", true)
            expectedCheckout(checkout, key = "checkout", allowDetached = true, checkIndex = true)
        },
    )

fun gitStop(run: String) = SessionCall(GitWrites.stop, buildJsonObject { put("run", run) })

private fun remote(method: SessionMethod<GitWritten>, target: FileTarget, run: String?) =
    SessionCall(
        method,
        buildJsonObject {
            fileTarget(target)
            if (run != null) put("run", run)
        },
    )

fun gitFetch(target: FileTarget, run: String? = null) = remote(GitWrites.fetch, target, run)

fun gitPull(target: FileTarget, run: String? = null) = remote(GitWrites.pull, target, run)

internal fun JsonObjectBuilder.expectedCheckout(
    expected: GitRepository?,
    repository: ForgeRepository? = null,
    key: String = "expected",
    allowDetached: Boolean = false,
    checkIndex: Boolean = false,
) {
    if (expected == null) return
    putJsonObject(key) {
        put("root", expected.root)
        put("branch", if (allowDetached) expected.branch else requireNotNull(expected.branch))
        put("head", expected.head)
        if (checkIndex) expected.index?.let { put("index", it) }
        if (repository != null)
            putJsonObject("repository") {
                put("forge", repository.forge)
                put("owner", repository.owner)
                put("name", repository.name)
            }
    }
}

fun gitPush(
    target: FileTarget,
    run: String? = null,
    expected: GitRepository? = null,
    checkout: GitRepository? = null,
) =
    SessionCall(
        GitWrites.push,
        buildJsonObject {
            fileTarget(target)
            if (run != null) put("run", run)
            if (expected != null) requireNotNull(expected.head)
            expectedCheckout(expected)
            expectedCheckout(checkout, key = "checkout")
        },
    )

/** Moves to a new branch with every change. The server makes its name from the [hint]. */
fun gitStartBranch(target: FileTarget, hint: String) =
    SessionCall(
        GitWrites.startBranch,
        buildJsonObject {
            require(validCommitMessage(hint))
            fileTarget(target)
            put("hint", hint.trim())
        },
    )

fun gitWriteMessage(session: String, paths: List<String>? = null, staged: Boolean = false) =
    SessionCall(
        GitWrites.writeMessage,
        buildJsonObject {
            put("session", entityId(session))
            put("staged", staged)
            if (paths != null) gitPaths(paths)
        },
    )

fun gitTurnChanges(session: String, turn: Long? = null) =
    SessionCall(
        SessionMethods.gitTurnChanges,
        buildJsonObject {
            put("session", session)
            if (turn != null) put("turn", turn)
        },
    )

fun gitTurnDiff(session: String, turn: Long, path: String) =
    SessionCall(
        SessionMethods.gitTurnDiff,
        buildJsonObject {
            put("session", session)
            put("turn", turn)
            put("path", path)
        },
    )

fun gitCommits(session: String, offset: Int, comparison: GitComparison? = null) =
    SessionCall(
        SessionMethods.gitCommits,
        buildJsonObject {
            fileTarget(FileTarget.Session(session))
            put("offset", offset)
            putComparison(comparison)
        },
    )

fun gitBranchChanges(
    session: String,
    commit: String? = null,
    comparison: GitComparison? = null,
    details: Boolean = false,
) =
    SessionCall(
        SessionMethods.gitBaseFiles,
        buildJsonObject {
            require(if (commit == null) !details else comparison == null)
            fileTarget(FileTarget.Session(session))
            putComparison(comparison)
            if (details) put("details", true)
            if (commit != null) put("commit", commit)
        },
    )

fun repositoryOwners(target: FileTarget) =
    SessionCall(GitWrites.owners, buildJsonObject { fileTarget(target) })

fun putOnGitHub(
    target: FileTarget,
    owner: String,
    name: String,
    private: Boolean,
    checkout: GitRepository? = null,
) =
    SessionCall(
        GitWrites.putOnGitHub,
        buildJsonObject {
            fileTarget(target)
            put("owner", owner)
            put("name", name)
            put("private", private)
            expectedCheckout(checkout, key = "checkout")
        },
    )
