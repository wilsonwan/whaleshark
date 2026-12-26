package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.ForgeFilter
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import kotlinx.serialization.json.*

const val MAX_FILTERS = 20

data class KeptFilter(val name: String, val filter: ForgeFilter)

private fun JsonObject.readFilter(tab: ForgeTab): KeptFilter {
    val name = getValue("name").jsonPrimitive.content
    require(
        name.isNotBlank() &&
            name == name.trim() &&
            name.length <= 64 &&
            name.none(Char::isISOControl)
    )
    val fields = getValue("filter").jsonObject
    fun text(key: String) = fields[key]?.jsonPrimitive?.content
    val filter =
        ForgeFilter(
            state = text("state"),
            sort = text("sort"),
            query = text("query"),
            author = text("author"),
            assignee = text("assignee"),
            labels = fields["labels"]?.jsonArray?.map { it.jsonPrimitive.content },
            milestone = text("milestone"),
            draft = fields["draft"]?.jsonPrimitive?.boolean,
            checks = text("checks"),
            review = text("review"),
        )
    val item = KeptFilter(name, filter)
    require(item.json(tab) == this)
    return item
}

private fun KeptFilter.json(tab: ForgeTab) = buildJsonObject {
    put("name", name)
    put("filter", filter.json(tab))
}

private fun List<KeptFilter>.json(tab: ForgeTab) = JsonArray(map { it.json(tab) })

fun List<KeptFilter>.fits(tab: ForgeTab) = json(tab).toString().toByteArray().size <= 32 * 1024

internal fun keptFilters(name: String, tab: ForgeTab) =
    Setting(
        name,
        emptyList<KeptFilter>(),
        { json ->
            runCatching {
                val items = json.jsonArray
                require(items.size <= MAX_FILTERS)
                val read = items.map { it.jsonObject.readFilter(tab) }
                require(read.distinctBy { it.name }.size == read.size)
                Known(read)
            }
                .getOrNull()
        },
        { it.json(tab) },
    )
