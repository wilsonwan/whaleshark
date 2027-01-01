package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers that list repositories on GitHub and choose where a clone goes. */
const val GITHUB_REPOSITORIES = "github-repositories"

data class RepositoryName(val owner: String, val name: String) {
    /** The same for two spellings of one repository. */
    val key
        get() = toString().lowercase()

    override fun toString() = "$owner/$name"
}

/** A repository of the GitHub account. [description] is empty when it has none. */
data class ListedRepository(
    val repository: RepositoryName,
    val private: Boolean,
    val description: String,
)

/** [complete] is false when a search left out some it found, or did not look at all of them. */
data class RepositoryPage(
    val repositories: List<ListedRepository>,
    val next: String?,
    val complete: Boolean,
)

private val ownerForm = Regex("[a-zA-Z0-9](?:-?[a-zA-Z0-9])*")
private val nameForm = Regex("[a-zA-Z0-9._-]{1,100}")
private const val MAX_OWNER = 39
private const val MAX_LISTED = 100
private const val MAX_DESCRIPTION = 300
private const val MAX_CURSOR = 512

/** The most characters of a search. */
const val MAX_REPOSITORY_QUERY = 256

private fun repositoryName(owner: String, name: String) =
    RepositoryName(owner, name).takeIf {
        owner.length <= MAX_OWNER &&
            ownerForm.matches(owner) &&
            nameForm.matches(name) &&
            name != "." &&
            name != ".."
    }

data class ConversationPull(val url: String, val repository: LinkRepository, val number: Int)

private val pullAddress =
    Regex(
        """(?i:https://(?:www\.)?github\.com)(?::443)?/([^/?#]+)/([^/?#]+)/pull/([0-9]+)/?(?:[?#].*)?"""
    )

fun conversationPull(url: String): ConversationPull? {
    val (owner, name, digits) = pullAddress.matchEntire(url)?.destructured ?: return null
    repositoryName(owner, name) ?: return null
    val number = digits.toIntOrNull()?.takeIf { it > 0 } ?: return null
    return ConversationPull(url, LinkRepository("github", "github.com", owner, name), number)
}

private fun Fields.repository() =
    repositoryName(string("owner"), string("name")) ?: invalid(path, "expected a repository")

private fun Fields.listedRepository(): ListedRepository {
    val description = string("description")
    if (description.codePointCount(0, description.length) > MAX_DESCRIPTION)
        invalid(at("description"), "description too long")
    return ListedRepository(repository(), boolean("private"), description)
}

internal fun readListedRepository(result: Fields) = result.fields("repository").listedRepository()

internal fun readRepositoryPage(result: Fields) =
    RepositoryPage(
        result.list("repositories", max = MAX_LISTED) { it.listedRepository() },
        result.orNull("next") { value, path -> readText(value, path, MAX_CURSOR) },
        result.boolean("complete"),
    )

/** The project each repository on GitHub is, by [RepositoryName.key]. */
internal fun readProjectRepositories(result: Fields): Map<String, String> {
    val rows = result.array("projects")
    return rows.indices.associate { index ->
        val path = "${result.at("projects")}[$index]"
        val row = Fields(readObject(rows[index], path), path)
        row.repository().key to row.text("project", ProtocolLimits.MAX_ENTITY_ID_LENGTH)
    }
}

/** The repositories of the GitHub account, last pushed to first, or those a [query] finds. */
fun listRepositories(query: String? = null, cursor: String? = null, refresh: Boolean? = null) =
    SessionCall(
        Forge.repositories,
        buildJsonObject {
            require(query == null || cursor == null)
            put("forge", "github")
            query?.let {
                require(it.codePointCount(0, it.length) in 1..MAX_REPOSITORY_QUERY)
                put("query", it)
            }
            cursor?.let { put("cursor", it) }
            refresh?.let { put("refresh", it) }
        },
    )

fun projectRepositories() = SessionCall(SessionMethods.projectRepositories, JsonObject(emptyMap()))

/** What a text a person gives names. */
sealed interface RepositoryAddress {
    /**
     * A repository to clone from [url]. [label] is how a person reads it, and [folder] what its
     * folder is called, empty when the address gives no name. The server checks the address.
     */
    data class Found(
        val url: String,
        val label: String,
        val folder: String,
        val gitHub: RepositoryName?,
    ) : RepositoryAddress

    /** An address on github.com that is not of a repository. */
    data object NoRepository : RepositoryAddress
}

/** The first parts of addresses on github.com that name a page of GitHub, not an owner. */
private val gitHubPages =
    setOf(
        "about",
        "apps",
        "collections",
        "contact",
        "customer-stories",
        "enterprise",
        "explore",
        "features",
        "issues",
        "login",
        "marketplace",
        "new",
        "notifications",
        "orgs",
        "pricing",
        "pulls",
        "search",
        "security",
        "settings",
        "signup",
        "site",
        "sponsors",
        "stars",
        "topics",
        "trending",
        "users",
    )

private val webAddress =
    Regex("(?:https?://)?(?:www\\.)?github\\.com(?:/([^?#]*).*|)", RegexOption.IGNORE_CASE)
private val sshAddress =
    Regex(
        "(?:ssh://)?git@(?:github\\.com|ssh\\.github\\.com:443)[:/]([^/]+)/([^/]+)/?",
        RegexOption.IGNORE_CASE,
    )
private val withoutScheme = Regex("^[a-z0-9-]+(?:\\.[a-z0-9-]+)+/[^/]", RegexOption.IGNORE_CASE)
private val otherAddress = Regex("^[^\\s/]+://|^[^\\s/]+@[^\\s/]+:")

fun gitHubAddress(repository: RepositoryName) =
    RepositoryAddress.Found(
        "https://github.com/$repository.git",
        repository.toString(),
        repository.name,
        repository,
    )

/**
 * Reads the repository a text names: `owner/name`, any address on github.com below one, or an
 * address Git clones. Null for a text that names none, such as words to search for.
 */
fun repositoryAddress(text: String): RepositoryAddress? {
    val given = text.trimmed()
    fun named(owner: String?, name: String?) =
        repositoryName(owner.orEmpty(), name.orEmpty().removeSuffix(".git"))
    webAddress.matchEntire(given)?.let { web ->
        val parts = web.groupValues[1].split('/')
        if (parts[0].lowercase() in gitHubPages) return RepositoryAddress.NoRepository
        return named(parts[0], parts.getOrNull(1))?.let(::gitHubAddress)
            ?: RepositoryAddress.NoRepository
    }
    val short = given.split('/')
    if (short.size == 2)
        named(short[0], short[1])?.let {
            return gitHubAddress(it)
        }
    sshAddress.matchEntire(given)?.let { ssh ->
        named(ssh.groupValues[1], ssh.groupValues[2])?.let {
            return gitHubAddress(it).copy(url = given)
        }
    }
    val url = if (withoutScheme.containsMatchIn(given)) "https://$given" else given
    if (!otherAddress.containsMatchIn(url)) return null
    return RepositoryAddress.Found(url, url, cloneFolder(url), null)
}

private fun cloneFolder(url: String): String {
    val path = url.substringAfter("://").trimEnd('/')
    if ('/' !in path && ':' !in path) return ""
    return path.split('/', ':').last().removeSuffix(".git")
}
