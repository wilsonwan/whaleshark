package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

enum class GitEntryKind {
    CHANGED,
    UNTRACKED,
    CONFLICTED,
}

/**
 * One file of a status. [staged] and [unstaged] name the change on each side, [oldPath] is where a
 * staged rename or copy came from, and [conflict] says how a conflicted file conflicts.
 */
data class GitEntry(
    val kind: GitEntryKind,
    val path: String,
    val submodule: Boolean,
    val staged: String? = null,
    val unstaged: String? = null,
    val oldPath: String? = null,
    val conflict: String? = null,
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
)

/** The [repository] is null when the [folder] is not inside a Git working tree. */
data class GitStatus(val folder: String, val repository: GitRepository?)

enum class GitSide(val wire: String) {
    STAGED("staged"),
    UNSTAGED("unstaged"),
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

private fun Fields.realPath(key: String) =
    text(key, Limits.MAX_PATH_LENGTH).also {
        if (!it.startsWith('/')) invalid(at(key), "expected an absolute path")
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
        GitEntryKind.UNTRACKED -> GitEntry(kind, path, submodule)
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
    )
}

private val commitId = Regex("[0-9a-f]{40}|[0-9a-f]{64}")

/** The most entries a status lists. */
private const val MAX_STATUS_ENTRIES = 1000

internal fun readGitStatus(f: Fields) =
    GitStatus(
        f.realPath("folder"),
        f.orNull("repository") { _, _ -> readRepository(f.fields("repository")) },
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

fun gitStatus(target: FileTarget) =
    SessionCall(SessionMethods.gitStatus, buildJsonObject { fileTarget(target) })

fun gitDiff(target: FileTarget, path: String, side: GitSide, oldPath: String? = null) =
    SessionCall(
        SessionMethods.gitDiff,
        buildJsonObject {
            require(validFilePath(path) && oldPath?.let(::validFilePath) != false)
            require(oldPath == null || side == GitSide.STAGED)
            fileTarget(target)
            put("path", path)
            if (oldPath != null) put("oldPath", oldPath)
            put("side", side.wire)
        },
    )
