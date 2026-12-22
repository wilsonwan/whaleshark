package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.AgentModel

/** With no more models than this, every section opens. */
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

/** A model that a search over every agent goes through. */
internal data class FoundModel(val agent: String, val model: AgentModel) {
    val ref
        get() = ModelRef(agent, model.id)
}

private fun rank(model: AgentModel, query: String, words: List<String>): Int? {
    val name = model.name.lowercase()
    val provider = model.provider.orEmpty().lowercase()
    val id = model.id.lowercase()
    fun held(vararg texts: String) = words.all { word -> texts.any { word in it } }
    return when {
        name == query -> 0
        name.startsWith(query) -> 1
        held(name) -> 2
        held(name, provider) -> 3
        held(name, provider, id) -> 4
        else -> null
    }
}

/**
 * The models of every agent that hold each word of the query in their name, provider or id, in that
 * order. Equal matches start with the [favoured] ones in their order, and the others keep theirs.
 */
internal fun searchEveryAgent(
    models: List<FoundModel>,
    text: String,
    favoured: List<ModelRef>,
): List<FoundModel> {
    val query = text.trim().lowercase()
    if (query.isEmpty()) return emptyList()
    val words = query.split(spaces)
    val places = favoured.distinct().withIndex().associate { it.value to it.index }
    return models
        .mapNotNull { found -> rank(found.model, query, words)?.let { found to it } }
        .sortedWith(compareBy({ it.second }, { places[it.first.ref] ?: places.size }))
        .map { it.first }
}

private val providerId = Regex("Provider: \\S+")

/** Pi's descriptions hold only the provider's id, for clients that do not read its name. */
internal val AgentModel.ownDescription
    get() = description?.takeUnless { provider != null && providerId.matches(it) }
