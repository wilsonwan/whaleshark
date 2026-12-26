package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

/** The feature of a server that keeps several pull requests and issues for a session. */
const val SESSION_LINKS = "session-links"

private const val MAX_LINKS = 50
private const val MAX_WORD_LENGTH = 32
private const val MAX_HOST_LENGTH = 253
private const val MAX_STACK_ID_LENGTH = 500
private const val MAX_LINK_ADDRESS_LENGTH = 2000
private const val MAX_PROBLEM_LENGTH = 2000

/** How urgent a link is, or the most urgent link of a session. */
enum class LinkState(val wire: String) {
    FAILED("failed"),
    ATTENTION("attention"),
    RUNNING("running"),
    OPEN("open"),
    DONE("done"),
}

private fun linkState(word: String) = LinkState.entries.find { it.wire == word }

/**
 * [state] is null when the server sends none and when this version does not know its word. [ready]
 * says that one can be merged and none waits for the person or failed. Older servers never say it.
 */
data class LinkSummary(
    val pulls: Long,
    val issues: Long,
    val state: LinkState?,
    val ready: Boolean = false,
)

internal fun readLinkSummary(f: Fields) =
    LinkSummary(
        f.count("pulls"),
        f.count("issues"),
        f.orNull("state", ::readString)?.let(::linkState),
        (f.json["ready"] as? JsonPrimitive)?.booleanOrNull == true,
    )

data class LinkRepository(
    val forge: String,
    val host: String,
    val owner: String,
    val name: String,
) {
    val onForge
        get() = ForgeRepository(forge, owner, name)

    /** Whether this is [other], which names no host. */
    fun matches(other: ForgeRepository) =
        forge == other.forge &&
            owner.equals(other.owner, ignoreCase = true) &&
            name.equals(other.name, ignoreCase = true)
}

enum class LinkedKind(val wire: String) {
    PULL("pullRequest"),
    ISSUE("issue"),
}

data class LinkKey(val kind: LinkedKind, val repository: LinkRepository, val number: Int)

sealed interface SessionLink {
    val key: LinkKey
    val url: String?
    val title: String

    /** An open word. */
    val linkedBy: String
    val linkedAt: Long
    val checkedAt: Long
    val state: String

    val repository
        get() = key.repository

    val number
        get() = key.number
}

data class LinkChecks(val summary: String, val counts: CheckCounts, val held: Long? = null)

/** [position] counts from 1 at the bottom of the stack. */
data class StackPlace(val id: String, val position: Long, val size: Long)

/** [review] is an open word. [conflict] is null while the forge has not worked it out. */
data class PullLink(
    override val key: LinkKey,
    override val url: String?,
    override val title: String,
    override val linkedBy: String,
    override val linkedAt: Long,
    override val checkedAt: Long,
    override val state: String,
    val head: String,
    val base: String,
    val urgency: LinkState?,
    val checks: LinkChecks,
    val conflict: Boolean?,
    val review: String?,
    val reviewRequested: Boolean,
    val ready: Boolean,
    val stack: StackPlace?,
    val watch: FullWatch?,
    val main: Boolean,
) : SessionLink

data class LinkedIssue(
    override val key: LinkKey,
    override val url: String?,
    override val title: String,
    override val linkedBy: String,
    override val linkedAt: Long,
    override val checkedAt: Long,
    override val state: String,
) : SessionLink

/** [pulls] are the linked layers, bottom first. [size] also counts the layers not linked. */
data class LinkStack(
    val id: String,
    val repository: LinkRepository,
    val base: String,
    val size: Long,
    val pulls: List<Int>,
)

/** [pulls] are most urgent first, with the layers of one stack together, bottom first. */
data class Links(
    val pulls: List<PullLink>,
    val issues: List<LinkedIssue>,
    val stacks: List<LinkStack>,
)

/** [key] is null for a kind this version does not know. */
data class LinkProblem(val key: LinkKey?, val code: String, val message: String)

data class RefreshedLinks(val links: Links, val problems: List<LinkProblem>)

data class LinkReading(val link: PullLink, val pullRequest: LinkedPull)

/** [added] is null for a kind this version does not know. */
data class AddedLink(val added: LinkKey?, val links: Links)

private fun Fields.repository() =
    with(fields("repository")) {
        LinkRepository(
            text("forge", MAX_WORD_LENGTH),
            text("host", MAX_HOST_LENGTH),
            text("owner", 39),
            text("name", 100),
        )
    }

private fun Fields.key(kind: LinkedKind) = LinkKey(kind, repository(), itemNumber())

private fun Fields.anyKey(): LinkKey? {
    val kind = text("kind", MAX_WORD_LENGTH)
    return LinkedKind.entries.find { it.wire == kind }?.let(::key)
}

private fun readPull(f: Fields) =
    with(f) {
        PullLink(
            key = key(LinkedKind.PULL),
            url = url(),
            title = bounded("title", 300),
            linkedBy = text("linkedBy", MAX_WORD_LENGTH),
            linkedAt = count("linkedAt"),
            checkedAt = count("checkedAt"),
            state = pullState(),
            head = ref("head"),
            base = ref("base"),
            urgency = linkState(text("urgency", MAX_WORD_LENGTH)),
            checks =
                with(fields("checks")) {
                    LinkChecks(
                        checkState("summary"),
                        checkCounts(),
                        optional("held") { _, _ -> count("held") },
                    )
                },
            conflict = orNull("conflict") { _, _ -> boolean("conflict") },
            review = orNull("review") { _, _ -> text("review", MAX_WORD_LENGTH) },
            reviewRequested = boolean("reviewRequested"),
            ready = boolean("ready"),
            stack =
                orNull("stack") { _, _ ->
                    with(fields("stack")) {
                        StackPlace(
                            text("id", MAX_STACK_ID_LENGTH),
                            positive("position"),
                            positive("size"),
                        )
                    }
                },
            watch = orNull("watch", ::fullWatch),
            main = boolean("main"),
        )
    }

private fun readIssue(f: Fields) =
    with(f) {
        LinkedIssue(
            key(LinkedKind.ISSUE),
            url(),
            bounded("title", 300),
            text("linkedBy", MAX_WORD_LENGTH),
            count("linkedAt"),
            count("checkedAt"),
            word("state", "open", "closed"),
        )
    }

private fun readStack(f: Fields): LinkStack =
    with(f) {
        LinkStack(
            text("id", MAX_STACK_ID_LENGTH),
            repository(),
            ref("base"),
            positive("size"),
            array("pulls").mapIndexed { index, value ->
                val path = "${at("pulls")}[$index]"
                val number = readCount(value, path)
                if (number !in 1..Int.MAX_VALUE) invalid(path, "expected an item number")
                number.toInt()
            },
        )
    }

private fun readLinks(f: Fields) =
    Links(
        f.list("pulls", max = MAX_LINKS, read = ::readPull),
        f.list("issues", max = MAX_LINKS, read = ::readIssue),
        f.list("stacks", max = MAX_LINKS, read = ::readStack),
    )

private fun Fields.problem() =
    LinkProblem(anyKey(), text("code", 64), bounded("message", MAX_PROBLEM_LENGTH))

object SessionLinks {
    val list = SessionMethod("links.list", ::readLinks)
    val refresh =
        SessionMethod("links.refresh") { f ->
            RefreshedLinks(
                readLinks(f),
                f.list("problems", max = MAX_LINKS * 2) { it.problem() },
            )
        }
    val get =
        SessionMethod("links.get") { f ->
            LinkReading(
                readPull(f.fields("link")),
                f.fields("pullRequest").linkedPull(),
            )
        }
    val add =
        SessionMethod("links.add") { f ->
            AddedLink(f.fields("added").anyKey(), readLinks(f.fields("links")))
        }
    val remove = SessionMethod("links.remove") { readLinks(it.fields("links")) }
}

private fun JsonObjectBuilder.repository(value: LinkRepository) {
    putJsonObject("repository") {
        put("forge", value.forge)
        put("host", value.host)
        put("owner", value.owner)
        put("name", value.name)
    }
}

private fun JsonObjectBuilder.number(value: Int) {
    require(value > 0)
    put("number", value)
}

private fun <T> linkCall(
    method: SessionMethod<T>,
    session: String,
    more: JsonObjectBuilder.() -> Unit = {},
) =
    SessionCall(
        method,
        buildJsonObject {
            put("session", entityId(session))
            more()
        },
    )

fun listLinks(session: String) = linkCall(SessionLinks.list, session)

fun refreshLinks(session: String, force: Boolean = false) =
    linkCall(SessionLinks.refresh, session) { if (force) put("force", true) }

fun getLink(session: String, key: LinkKey) =
    linkCall(SessionLinks.get, session) {
        require(key.kind == LinkedKind.PULL)
        repository(key.repository)
        number(key.number)
    }

/** What a person or an undo adds: a [Number] of the session's own repository has no repository. */
sealed interface LinkTarget {
    data class Number(val number: Int, val repository: LinkRepository? = null) : LinkTarget

    data class Address(val url: String) : LinkTarget
}

private val linkNumber = Regex("#?([1-9][0-9]{0,9})")
private val linkAddress = Regex("(https?://)?[^\\s/]+\\.[^\\s/]+/\\S+", RegexOption.IGNORE_CASE)

/** The number or address in [text], or null when it is neither. */
fun linkTarget(text: String): LinkTarget? {
    val trimmed = text.trim()
    linkNumber.matchEntire(trimmed)?.let { match ->
        return match.groupValues[1].toIntOrNull()?.let { LinkTarget.Number(it) }
    }
    val address = linkAddress.matchEntire(trimmed) ?: return null
    val url = if (address.groupValues[1].isEmpty()) "https://$trimmed" else trimmed
    return LinkTarget.Address(url).takeIf {
        url.codePointCount(0, url.length) <= MAX_LINK_ADDRESS_LENGTH
    }
}

fun addLink(session: String, target: LinkTarget) =
    linkCall(SessionLinks.add, session) {
        when (target) {
            is LinkTarget.Number -> {
                number(target.number)
                target.repository?.let { repository(it) }
            }
            is LinkTarget.Address -> put("url", target.url)
        }
    }

fun removeLink(session: String, key: LinkKey) =
    linkCall(SessionLinks.remove, session) {
        put("kind", key.kind.wire)
        repository(key.repository)
        number(key.number)
    }
