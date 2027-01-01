package io.github.wilsonwan.whaleshark.protocol

import java.math.BigDecimal
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class PriceRow(
    val agent: String?,
    val model: String,
    val input: BigDecimal,
    val output: BigDecimal,
    val cacheRead: BigDecimal,
    val cacheWrite: BigDecimal,
) {
    internal fun json() = buildJsonObject {
        put("agent", agent)
        put("model", model)
        put("input", input)
        put("output", output)
        put("cacheRead", cacheRead)
        put("cacheWrite", cacheWrite)
    }
}

data class ModelAlias(val agent: String?, val model: String, val countAs: String) {
    internal fun json() = buildJsonObject {
        put("agent", agent)
        put("model", model)
        put("countAs", countAs)
    }
}

fun priceEntryName(agent: String?, model: String) = agent.orEmpty() + "/" + model.lowercase()

fun validUsageAgent(id: String) =
    id.length <= ProtocolLimits.MAX_AGENT_ID_LENGTH && agentId.matches(id)

fun validPrice(value: BigDecimal) =
    value.signum() >= 0 && value <= BigDecimal("10000") && value.stripTrailingZeros().scale() <= 6

fun validPrices(rows: List<PriceRow>) =
    rows.size <= 200 &&
        rows.distinctBy { priceEntryName(it.agent, it.model) }.size == rows.size &&
        rows.all {
            (it.agent == null || validUsageAgent(it.agent)) &&
                validModelId(it.model) &&
                listOf(it.input, it.output, it.cacheRead, it.cacheWrite).all(::validPrice)
        }

fun validAliases(rows: List<ModelAlias>): Boolean {
    if (rows.size > 200) return false
    val index = rows.associateBy { priceEntryName(it.agent, it.model) }
    if (index.size != rows.size) return false
    for (row in rows) {
        if (row.agent != null && !validUsageAgent(row.agent)) return false
        if (!validModelId(row.model) || !validModelId(row.countAs)) return false
        val seen = mutableSetOf<String>()
        var model = row.model
        while (true) {
            if (!seen.add(model.lowercase())) return false
            val next =
                index[priceEntryName(row.agent, model)]
                    ?: index[priceEntryName(null, model)]
                    ?: break
            model = next.countAs
        }
    }
    return true
}

private fun Fields.price(key: String): BigDecimal {
    val value = required(key)
    if (value !is JsonPrimitive || value.isString) invalid(at(key), "invalid price")
    return value.content.toBigDecimalOrNull()?.takeIf(::validPrice)
        ?: invalid(at(key), "invalid price")
}

internal fun readPrices(value: JsonElement, path: String): List<PriceRow> {
    val rows = readArray(value, path)
    if (rows.size > 200) invalid(path, "too many prices")
    return rows
        .map {
            val f = Fields(readObject(it, path), path)
            PriceRow(
                f.orNull("agent", ::readString),
                readModelId(f.required("model"), path),
                f.price("input"),
                f.price("output"),
                f.price("cacheRead"),
                f.price("cacheWrite"),
            )
        }
        .also { if (!validPrices(it)) invalid(path, "invalid model prices") }
}

internal fun readAliases(value: JsonElement, path: String): List<ModelAlias> {
    val rows = readArray(value, path)
    if (rows.size > 200) invalid(path, "too many mappings")
    return rows
        .map {
            val f = Fields(readObject(it, path), path)
            ModelAlias(
                f.orNull("agent", ::readString),
                readModelId(f.required("model"), path),
                readModelId(f.required("countAs"), path),
            )
        }
        .also { if (!validAliases(it)) invalid(path, "invalid model mappings") }
}
