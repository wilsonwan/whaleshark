package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

data class WatchSummary(val state: String, val reason: String?, val until: Long?, val wakes: Long)

data class SessionPull(
    val number: Long,
    val state: String,
    val checks: String,
    val failed: Long,
    val pending: Long,
    val watch: WatchSummary?,
    val supportsWatch: Boolean,
)

data class FullWatch(
    val summary: WatchSummary,
    val on: Boolean,
    val by: String,
    val since: Long,
    val lastWakeAt: Long?,
    val pending: Long,
)

data class WatchResult(val watch: FullWatch?)

data class LinkedCheck(
    val name: String,
    val state: String,
    val url: String?,
    val run: String?,
    val job: String?,
)

data class CheckCounts(val passed: Long, val failed: Long, val pending: Long, val skipped: Long)

data class LinkedChecks(
    val summary: String,
    val counts: CheckCounts,
    val items: List<LinkedCheck>,
    val truncated: Boolean,
    val held: Long? = null,
)

data class LinkedPull(
    val number: Long,
    val state: String,
    val url: String?,
    val title: String,
    val head: String,
    val base: String,
    val headCommit: String,
    val checks: LinkedChecks,
    val linkedBy: String,
    val checkedAt: Long,
)

data class PullReading(
    val pullRequest: LinkedPull?,
    val branch: String?,
    val repository: ForgeRepository?,
    val linkedRepository: ForgeRepository?,
    val watch: FullWatch?,
    val suggestedBase: String?,
    val upstream: Boolean,
    val supportsWatch: Boolean,
)

private val word = Regex("[a-z-]{1,16}")

private fun Fields.limit(key: String, max: Long) =
    count(key).also { if (it > max) invalid(at(key), "too large") }

private fun Fields.watchSummary() =
    WatchSummary(
        match("state", word),
        optionalReason(),
        nullable("until", ::readCount),
        limit("wakes", 5),
    )

private fun Fields.optionalReason() = nullable("reason") { _, _ -> match("reason", word) }

internal fun Fields.pullState() = word("state", "open", "draft", "merged", "closed")

internal fun Fields.checkState(key: String) = word(key, "none", "pending", "passed", "failed")

internal fun readSessionPull(f: Fields) =
    with(f) {
        SessionPull(
            positive("number"),
            pullState(),
            checkState("checks"),
            limit("failed", 99999),
            limit("pending", 99999),
            nullable("watch") { _, _ -> fields("watch").watchSummary() },
            "watch" in json,
        )
    }

internal fun fullWatch(value: JsonElement, path: String) =
    with(Fields(readObject(value, path), path)) {
        FullWatch(
            watchSummary(),
            boolean("on"),
            one("by", "person", "agent"),
            count("since"),
            orNull("lastWakeAt", ::readCount),
            limit("pending", 50),
        )
    }

internal fun Fields.url() = orNull("url") { _, _ -> text("url", 2000) }

internal fun Fields.checkCounts() =
    with(fields("counts")) {
        CheckCounts(count("passed"), count("failed"), count("pending"), count("skipped"))
    }

private fun Fields.linkedChecks(): LinkedChecks {
    val items = array("items")
    if (items.size > 100) invalid(at("items"), "too many checks")
    return LinkedChecks(
        checkState("summary"),
        checkCounts(),
        items.mapIndexed { i, v ->
            val path = "${at("items")}[$i]"
            with(Fields(readObject(v, path), path)) {
                presentIf("job", "run" in json)
                LinkedCheck(
                    bounded("name", 200),
                    word("state", "passed", "failed", "pending", "skipped"),
                    url(),
                    optional("run") { _, _ -> identifier("run", 40) },
                    optional("job") { _, _ -> identifier("job", 40) },
                )
            }
        },
        boolean("truncated"),
        optional("held") { _, _ -> count("held") },
    )
}

internal fun Fields.linkedPull() =
    LinkedPull(
        positive("number"),
        pullState(),
        url(),
        bounded("title", 300),
        ref("head"),
        ref("base"),
        match("headCommit", Regex("[a-fA-F0-9]{40}([a-fA-F0-9]{24})?")),
        fields("checks").linkedChecks(),
        text("linkedBy", 32),
        count("checkedAt"),
    )

fun validBranchName(name: String) =
    name.toByteArray().size <= ProtocolLimits.MAX_BASE_NAME_BYTES &&
        name != "HEAD" &&
        !name.startsWith("-") &&
        !name.endsWith(".") &&
        ".." !in name &&
        "@{" !in name &&
        name.none { it.code < 32 || it.code == 127 || it in " ~^:?*[\\" } &&
        name.split('/').all { it.isNotEmpty() && !it.startsWith(".") && !it.endsWith(".lock") }

object PullWatching {
    val get =
        SessionMethod("pullRequests.get") { f ->
            with(f) {
                PullReading(
                    orNull("pullRequest") { _, _ -> fields("pullRequest").linkedPull() },
                    orNull("branch") { _, _ -> text("branch", ProtocolLimits.MAX_PATH_LENGTH) },
                    orNull("repository") { _, _ -> readForgeRepository(fields("repository")) },
                    nullable("linkedRepository") { _, _ ->
                        readForgeRepository(fields("linkedRepository"))
                    },
                    nullable("watch", ::fullWatch),
                    orNull("suggestedBase") { _, path ->
                        ref("suggestedBase").also {
                            if (!validBranchName(it)) invalid(path, "invalid branch")
                        }
                    },
                    boolean("upstream"),
                    "watch" in json,
                )
            }
        }
    val watch = SessionMethod("pullRequests.watch") { WatchResult(it.orNull("watch", ::fullWatch)) }
}

fun getPullRequest(session: String) =
    SessionCall(PullWatching.get, buildJsonObject { put("session", entityId(session)) })

fun watchPullRequest(session: String, repository: ForgeRepository, number: Long, on: Boolean) =
    SessionCall(
        PullWatching.watch,
        buildJsonObject {
            require(number in 1L..Int.MAX_VALUE.toLong())
            require(
                repository.forge == "github" &&
                    repository.owner.codePointCount(0, repository.owner.length) in 1..39 &&
                    repository.name.codePointCount(0, repository.name.length) in 1..100
            )
            put("session", entityId(session))
            putJsonObject("repository") {
                put("forge", repository.forge)
                put("owner", repository.owner)
                put("name", repository.name)
            }
            put("number", number)
            put("on", on)
        },
    )
