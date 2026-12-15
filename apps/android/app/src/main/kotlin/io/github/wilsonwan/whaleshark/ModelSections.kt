package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.AgentModel

/** With no more models than this, every section opens and there is no search. */
internal const val OPEN_ALL_LIMIT = 8

/** The provider is null for the models that name none, which come first. */
internal data class ModelSection(val provider: String?, val models: List<AgentModel>)

/** By provider, in the order each is first listed. Null unless the models name several. */
internal fun modelSections(models: List<AgentModel>): List<ModelSection>? {
    val groups = models.groupBy { it.provider }
    if (groups.keys.count { it != null } < 2) return null
    return groups.map { ModelSection(it.key, it.value) }.sortedBy { it.provider != null }
}

private fun nameRank(text: String, query: String) =
    when {
        text == query -> 0
        text.startsWith(query) -> 1
        " $query" in text -> 2
        query in text -> 3
        else -> null
    }

private val spaces = Regex("\\s+")

/**
 * The models that hold every word of the query in their name, provider or id. A match in the name
 * comes before one in the provider, and equal matches keep their order.
 */
internal fun searchModels(models: List<AgentModel>, text: String): List<AgentModel> {
    val query = text.trim().lowercase()
    if (query.isEmpty()) return models
    val words = query.split(spaces)
    return models
        .mapNotNull { model ->
            val name = model.name.lowercase()
            val provider = model.provider.orEmpty().lowercase()
            val all = listOf(name, provider, model.id.lowercase())
            if (words.any { word -> all.none { word in it } }) return@mapNotNull null
            val inName = nameRank(name, query) ?: 4.takeIf { words.first() in name }
            model to (inName ?: nameRank(provider, query)?.plus(5) ?: 9)
        }
        .sortedBy { it.second }
        .map { it.first }
}

private val providerId = Regex("Provider: \\S+")

/** Pi's descriptions hold only the provider's id, for clients that do not read its name. */
internal val AgentModel.ownDescription
    get() = description?.takeUnless { provider != null && providerId.matches(it) }
