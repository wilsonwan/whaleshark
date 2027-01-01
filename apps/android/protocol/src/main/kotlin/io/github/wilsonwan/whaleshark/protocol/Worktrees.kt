package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What a new worktree starts from. */
sealed interface Base {
    data object Current : Base

    data class Local(val branch: String) : Base

    /** With [fetch] the server fetches the branch first. */
    data class Remote(val remote: String, val branch: String, val fetch: Boolean = true) : Base
}

/** A null [branch] is a detached head, and a null [commit] a repository with no commit yet. */
data class Checkout(val branch: String?, val commit: String?)

/** Both lists hold the newest commit first. */
data class Bases(
    val current: Checkout,
    val local: List<Base.Local>,
    val remote: List<Base.Remote>,
    val default: Base,
    val truncated: Boolean,
    val worktreeByDefault: Boolean,
    val insideRepository: Boolean = false,
    val worktreeByDefaultSource: String? = null,
) {
    fun offers(base: Base): Boolean =
        when (base) {
            Base.Current -> current.commit != null
            is Base.Local -> base == default || base in local
            is Base.Remote -> (remote + default).any { it is Base.Remote && it.same(base) }
        }
}

fun Base.Remote.same(other: Base.Remote) = remote == other.remote && branch == other.branch

private fun Fields.local() = Base.Local(ref("branch"))

private fun Fields.remote() =
    Base.Remote(
        ref("remote"),
        ref("branch"),
        optional("fetch") { _, _ -> boolean("fetch") } != false,
    )

internal fun readBase(f: Fields): Base =
    when (f.string("kind")) {
        "current" -> Base.Current
        "local" -> f.local()
        "remote" -> f.remote()
        else -> invalid(f.at("kind"), "unknown base")
    }

internal fun readBases(result: Fields): Bases {
    val current = result.fields("current")
    return Bases(
        Checkout(
            current.orNull("branch") { _, _ -> current.ref("branch") },
            current.orNull("commit") { _, _ -> current.text("commit", MAX_COMMIT) },
        ),
        result.list("local", read = Fields::local),
        result.list("remote", read = Fields::remote),
        readBase(result.fields("default")),
        result.boolean("truncated"),
        result.fields("defaults").boolean("worktreeByDefault"),
        result.optional("insideRepository") { _, _ -> result.boolean("insideRepository") } == true,
        result.fields("defaults").optional("worktreeByDefaultSource", ::readString),
    )
}

/** The length of a full object name in a repository that uses SHA-256. */
private const val MAX_COMMIT = 64

const val WORKTREE_PREPARATION = "worktree-preparation"

fun prepareWorktree(project: String, base: Base, preparation: String) =
    SessionCall(
        SessionMethods.prepareWorktree,
        buildJsonObject {
            put("project", entityId(project))
            put("base", base.json())
            put("preparation", preparation)
        },
    )

fun releaseWorktree(preparation: String) =
    SessionCall(SessionMethods.releaseWorktree, buildJsonObject { put("preparation", preparation) })

fun listBases(project: String) =
    SessionCall(SessionMethods.bases, buildJsonObject { put("project", entityId(project)) })

/** The folder that a session with a worktree of its own works in. */
fun worktreeFolder(session: String) =
    SessionCall(
        SessionMethods.worktreeFolder,
        buildJsonObject { put("session", entityId(session)) },
    )

data class WorktreeDetails(
    val branch: String,
    val base: Base,
    val commit: String,
    val sessionFolder: String,
)

private val details =
    SessionMethod(SessionMethods.worktreeFolder.name) {
        val base = it.fields("base")
        WorktreeDetails(
            it.ref("branch"),
            readBase(base.fields("given")),
            base.text("commit", MAX_COMMIT),
            it.text("sessionFolder", Limits.MAX_PATH_LENGTH),
        )
    }

fun worktreeDetails(session: String) = SessionCall(details, worktreeFolder(session).params)

private fun branchName(name: String) = name.also {
    require(it.isNotEmpty() && it.toByteArray().size <= Limits.MAX_BASE_NAME_BYTES)
}

internal fun Base.json(): JsonObject = buildJsonObject {
    when (val base = this@json) {
        Base.Current -> put("kind", "current")
        is Base.Local -> {
            put("kind", "local")
            put("branch", branchName(base.branch))
        }
        is Base.Remote -> {
            put("kind", "remote")
            put("remote", branchName(base.remote))
            put("branch", branchName(base.branch))
            put("fetch", base.fetch)
        }
    }
}
