package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ModelAlias
import io.github.wilsonwan.whaleshark.protocol.PriceRow
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.UsageRow
import io.github.wilsonwan.whaleshark.protocol.priceEntryName
import io.github.wilsonwan.whaleshark.protocol.validAliases
import io.github.wilsonwan.whaleshark.protocol.validModelId
import io.github.wilsonwan.whaleshark.protocol.validPrice
import io.github.wilsonwan.whaleshark.protocol.validUsageAgent
import java.math.BigDecimal

private val decimal = Regex("[0-9]{1,5}(?:[.][0-9]{1,6})?")

private fun String.rate() = takeIf(decimal::matches)?.toBigDecimalOrNull()?.takeIf(::validPrice)

internal data class PriceDraft(
    val agent: String? = null,
    val model: String = "",
    val countAs: String = "",
    val rates: List<String> = List(4) { "" },
) {
    val key
        get() = priceEntryName(agent, model)

    fun price(): PriceRow? {
        val input = rates[0].rate() ?: return null
        val output = rates[1].rate() ?: return null
        fun cache(value: String) = if (value.isEmpty()) input else value.rate()
        return PriceRow(
            agent,
            model,
            input,
            output,
            cache(rates[2]) ?: return null,
            cache(rates[3]) ?: return null,
        )
    }
}

private fun BigDecimal.fieldText() = stripTrailingZeros().toPlainString()

internal fun EntityData.Settings.priceDrafts(): List<PriceDraft> {
    val rows =
        priceOverrides.orEmpty().associateTo(linkedMapOf()) {
            val rates = listOf(it.input, it.output, it.cacheRead, it.cacheWrite)
            priceEntryName(it.agent, it.model) to
                PriceDraft(
                    it.agent,
                    it.model,
                    rates = rates.map { rate -> rate.fieldText() },
                )
        }
    for (alias in modelAliases.orEmpty()) {
        val key = priceEntryName(alias.agent, alias.model)
        val source = rows[key] ?: PriceDraft(alias.agent, alias.model)
        rows[key] = source.copy(countAs = alias.countAs)
    }
    return rows.values.toList()
}

private fun List<PriceDraft>.aliases() = filter {
    it.countAs.isNotEmpty()
}
    .map { ModelAlias(it.agent, it.model, it.countAs) }

private fun <T> changed(before: List<T>, after: List<T>, key: (T) -> String): List<String> {
    val old = before.associateBy(key)
    val next = after.associateBy(key)
    return (old.keys + next.keys).filter { old[it] != next[it] }
}

internal class CheckedPrices(val rows: List<PriceDraft>) {
    private val aliases = rows.aliases()
    private val prices = rows.mapNotNull { it.price() }
    private val duplicates = rows.groupingBy { it.key }.eachCount()
    private val mapped = validAliases(aliases)

    fun modelError(row: PriceDraft) =
        when {
            !validModelId(row.model) ->
                "Use 1–100 printable characters without spaces, quotes or backslashes."
            duplicates[row.key] != 1 -> "This agent and model already have a row."
            prices.size > 200 -> "Keep up to 200 prices."
            else -> null
        }

    fun aliasError(row: PriceDraft) =
        when {
            row.countAs.isEmpty() -> null
            !validModelId(row.countAs) -> "Enter a valid model identifier."
            aliases.size > 200 -> "Keep up to 200 mappings."
            !mapped -> "Check for duplicate names or a loop."
            else -> null
        }

    fun rateError(index: Int, value: String) =
        if ((index >= 2 && value.isEmpty()) || value.rate() != null) null
        else "Enter 0 to 10,000 with at most six decimal places."

    val valid =
        mapped &&
            rows.all {
                (it.agent == null || validUsageAgent(it.agent)) &&
                    modelError(it) == null &&
                    (it.countAs.isNotEmpty() || it.price() != null)
            }

    fun change(before: List<PriceDraft>, mappings: Boolean, entries: Boolean): SettingsChange {
        val previous = before.associateBy { it.key }
        val retained = rows.mapNotNull { row ->
            row.price() ?: previous[row.key]?.price()?.takeIf { row.countAs.isNotEmpty() }
        }
        val rates =
            changed(before.mapNotNull { it.price() }, retained) {
                priceEntryName(it.agent, it.model)
            }
        val names = changed(before.aliases(), aliases) { priceEntryName(it.agent, it.model) }
        return SettingsChange(
            priceOverrides = retained,
            modelAliases = aliases.takeIf { mappings && names.isNotEmpty() },
            changed = buildMap {
                    put("priceOverrides", rates)
                    if (mappings && names.isNotEmpty()) put("modelAliases", names)
                }
                    .takeIf { entries },
        )
    }
}

internal class PriceEdits {
    private var before by mutableStateOf(emptyList<PriceDraft>())
    var rows by mutableStateOf(emptyList<PriceDraft>())
        private set

    var saved by mutableStateOf(false)
        private set

    var undo by mutableStateOf<Pair<Int, PriceDraft>?>(null)
        private set

    var prefill by mutableStateOf<PriceDraft?>(null)
        private set

    val draft
        get() = rows.filterNot { it === prefill }

    val dirty
        get() = draft != before

    fun sync(latest: List<PriceDraft>) {
        if (before == latest) return
        val original = before.associateBy { it.key }
        val incoming = latest.associateBy { it.key }
        if (prefill?.key?.let(incoming::containsKey) == true) clearSelection()
        val current = rows.map { it.key }.toSet()
        rows =
            rows.mapNotNull { row ->
                val old = original[row.key]
                val next = incoming[row.key]
                when {
                    row == old -> next
                    old == null || next == null -> row
                    else ->
                        row.copy(
                            countAs = if (row.countAs == old.countAs) next.countAs else row.countAs,
                            rates = if (row.rates == old.rates) next.rates else row.rates,
                        )
                }
            } + latest.filter { it.key !in original && it.key !in current }
        before = latest
        undo = null
    }

    fun select(row: UsageRow.Model) {
        clearSelection()
        val model = row.model ?: return
        val selected = PriceDraft(row.agent, model)
        if (rows.any { it.key == selected.key }) return
        val general = rows.find { it.key == priceEntryName(null, model) }
        val preview = selected.copy(rates = general?.rates ?: selected.rates)
        prefill = preview
        rows = listOf(preview) + rows
        undo = undo?.let { (index, removed) -> index + 1 to removed }
    }

    fun clearSelection() {
        val preview = prefill ?: return
        if (undo?.second === preview) undo = null
        if (rows.firstOrNull() === preview) {
            rows = rows.drop(1)
            undo = undo?.let { (index, removed) -> index - 1 to removed }
        }
        prefill = null
    }

    fun edit(next: List<PriceDraft>) {
        saved = false
        rows = next
    }

    fun discard() {
        undo = null
        edit(before)
    }

    fun reset(index: Int) {
        val row = rows[index]
        undo = index to row
        edit(
            rows.toMutableList().apply {
                if (row.countAs.isNotEmpty() && row.rates.any(String::isNotEmpty))
                    set(index, row.copy(countAs = ""))
                else removeAt(index)
            }
        )
    }

    fun restore() {
        val (index, row) = undo ?: return
        edit(
            rows.toMutableList().apply {
                if (row.countAs.isNotEmpty() && row.rates.any(String::isNotEmpty)) set(index, row)
                else add(index, row)
            }
        )
        undo = null
    }

    fun change(mappings: Boolean, entries: Boolean) =
        CheckedPrices(draft).change(before, mappings, entries)

    fun accepted() {
        clearSelection()
        before = rows
        undo = null
        saved = true
    }
}
