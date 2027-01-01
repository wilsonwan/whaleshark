package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.CHANGED_SETTINGS
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.SettingsScope
import io.github.wilsonwan.whaleshark.protocol.USAGE_PRICING
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsagePriced
import io.github.wilsonwan.whaleshark.protocol.UsageRow
import io.github.wilsonwan.whaleshark.protocol.priceEntryName
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.launch

@Composable
internal fun SpeedFigures(figures: UsageFigures) {
    val speed = figures.speed ?: return
    val standard = speed.standardCostMicros
    val fast = speed.fastCostMicros
    val total = standard + fast
    val colors = LocalWhalesharkColors.current
    Column(Modifier.fillMaxWidth().testTag("usage-speed"), Arrangement.spacedBy(6.dp)) {
        Text(
            if (speed.partial) "Cost by speed · Partial" else "Cost by speed",
            style = MaterialTheme.typography.titleSmall,
        )
        val unknown =
            speed.extraCostMicros == null &&
                fast.signum() == 0 &&
                figures.unpricedTokens.signum() > 0
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text("Standard " + dollars(standard))
            Text(if (unknown) "Fast unpriced" else "Fast " + dollars(fast))
        }
        Row(
            Modifier.fillMaxWidth()
                .height(6.dp)
                .clip(RoundedCornerShape(3.dp))
                .background(fillColor())
        ) {
            if (standard.signum() > 0)
                Spacer(
                    Modifier.fillMaxHeight()
                        .weight(
                            (standard.toDouble() / total.toDouble()).toFloat().coerceAtLeast(0.001f)
                        )
                        .background(colors[ColorTokens.usageInput])
                )
            if (fast.signum() > 0)
                Spacer(
                    Modifier.fillMaxHeight()
                        .weight(
                            (fast.toDouble() / total.toDouble()).toFloat().coerceAtLeast(0.001f)
                        )
                        .background(colors[ColorTokens.usageOutput])
                )
        }
        Text("Extra for fast mode " + (speed.extraCostMicros?.let(::dollars) ?: "Unknown"))
        Caption("The extra is already included in the total.")
    }
}

@Composable
internal fun ModelDetail(row: UsageRow.Model, close: () -> Unit, edit: () -> Unit) {
    val figures = row.figures
    Sheet(row.model ?: "Default", close) {
        Column(Modifier.padding(20.dp), Arrangement.spacedBy(8.dp)) {
            Text(usageAgentName(row.agent) + " · " + amount(figures, false))
            if (row.customPrice) Text("Personal price")
            Text(compact(figures.tokens) + " tokens")
            Text(
                "Cache hit rate " +
                    (figures.cacheHitRate?.let { "%.1f%%".format(it * 100) } ?: "unknown")
            )
            SpeedFigures(figures)
            if (row.model != null)
                Chip(
                    if (figures.priced == UsagePriced.UNPRICED) "Set price" else "Edit price",
                    "usage-edit-price",
                    onClick = edit,
                )
        }
    }
}

@Composable
internal fun ModelPricesPage(
    sources: List<UsageSource>,
    selected: UsageRow.Model?,
    known: List<String>,
    close: () -> Unit,
) {
    var chosen by remember { mutableStateOf<String?>(null) }
    val source = sources.find { it.id == chosen } ?: sources.firstOrNull()
    BackHandler(onBack = close)
    Page("Model prices", close, Modifier.testTag("model-prices")) {
        if (source == null) Text("Connect a computer to edit prices.")
        else
            key(source.sessions) {
                PriceList(source, sources, selected, known) { chosen = it }
            }
    }
}

@Composable
private fun PriceList(
    source: UsageSource,
    sources: List<UsageSource>,
    selected: UsageRow.Model?,
    known: List<String>,
    choose: (String) -> Unit,
) {
    val machine = source.sessions
    val writer = machine.serverSettings
    val edits = machine.priceEdits
    val settings = machine.link.directory.snapshot.collectAsState().value.settings()
    val features = machine.connection?.features.orEmpty()
    val mappings = USAGE_PRICING in features
    val enabled = machine.connection != null && !writer.saving && settings != null
    val latest = remember(settings) { settings?.priceDrafts().orEmpty() }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    LaunchedEffect(latest, settings != null) {
        if (settings != null) edits.sync(latest)
    }
    DisposableEffect(edits, selected) { onDispose { edits.clearSelection() } }
    LaunchedEffect(selected, settings != null) {
        if (selected != null && settings != null) {
            edits.select(selected)
            val index =
                edits.rows.indexOfFirst {
                    it.key == priceEntryName(selected.agent, selected.model.orEmpty())
                }
            if (index >= 0) list.scrollToItem(index + 1)
        }
    }
    val rows = edits.rows
    val checked = remember(rows, edits.prefill) { CheckedPrices(edits.draft) }
    val names =
        (known + rows.flatMap { listOf(it.model, it.countAs) })
            .filter { it.isNotEmpty() }
            .distinct()
    val agents = usageAgents + machine.agents.cached.map { it.id } + rows.mapNotNull { it.agent }
    val only = settings?.onlyHere
    val shared = buildSet {
        add(FollowedSetting.PRICE_OVERRIDES)
        if (mappings) add(FollowedSetting.MODEL_ALIASES)
    }
    val local = only == null || shared.any { it in only }
    LazyColumn(
        Modifier.fillMaxWidth().testTag("price-list").imePadding(),
        state = list,
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(source.name.marked(), style = MaterialTheme.typography.titleMedium)
                if (sources.size > 1)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (computer in sources) Chip(
                            computer.name.marked(),
                            "price-machine-" + computer.id,
                            selected = computer == source,
                        ) {
                            choose(computer.id)
                        }
                    }
                if (settings == null) Text("Connect to a server with settings to edit prices.")
                else if (only == null) Text("Changes apply only on this computer.")
                else if (local) OnlyHere("prices", enabled) { writer.follow(shared) }
                else {
                    Text("Changes apply everywhere.")
                    Chip("Keep for this computer only", "prices-here", enabled = enabled) {
                        writer.save(
                            SettingsChange(
                                priceOverrides = settings.priceOverrides.orEmpty(),
                                modelAliases = settings.modelAliases.orEmpty().takeIf { mappings },
                                scope = SettingsScope.HERE,
                            )
                        )
                    }
                }
                if (!mappings)
                    Text("Update this server to combine model names. You can still edit prices.")
                Caption(
                    "US dollars per million tokens. Blank cache prices use the input price. Enter 0 for free."
                )
                Caption(
                    "Saved changes affect past and future reports. Reported costs stay the same."
                )
            }
        }
        itemsIndexed(rows) { index, row ->
            PriceFields(
                index,
                row,
                agents,
                names,
                checked.takeUnless { row === edits.prefill },
                enabled,
                mappings,
                { edits.reset(index) },
            ) { next ->
                edits.edit(rows.toMutableList().apply { set(index, next) })
            }
        }
        item {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip(
                    "Add",
                    "price-add",
                    enabled = enabled && rows.size < (if (mappings) 400 else 200),
                ) {
                    edits.edit(rows + PriceDraft())
                    scope.launch { list.animateScrollToItem(rows.size + 1) }
                }
                if (edits.undo != null)
                    Chip("Undo reset", "price-undo", enabled = enabled) { edits.restore() }
                if (edits.dirty)
                    Chip("Discard draft", "price-discard", enabled = enabled) { edits.discard() }
                Chip(
                    if (writer.saving) "Saving…" else "Save",
                    "price-save",
                    filled = true,
                    enabled =
                        enabled &&
                            checked.valid &&
                            edits.dirty &&
                            (mappings || rows.none { it.countAs.isNotEmpty() }),
                ) {
                    val change = edits.change(mappings, CHANGED_SETTINGS in features || mappings)
                    writer.save(
                        if (local && only != null) change.copy(scope = SettingsScope.HERE)
                        else change
                    ) {
                        edits.accepted()
                    }
                }
            }
            val failure = writer.failure
            if (failure != null)
                Text("Save failed. $failure", color = MaterialTheme.colorScheme.error)
            else if (edits.saved && !writer.saving) Text("Saved.")
        }
    }
}

@Composable
private fun PriceFields(
    index: Int,
    row: PriceDraft,
    agents: Set<String>,
    names: List<String>,
    checked: CheckedPrices?,
    enabled: Boolean,
    mappings: Boolean,
    reset: () -> Unit,
    edit: (PriceDraft) -> Unit,
) {
    var picking by remember { mutableStateOf(false) }
    val tag = "price-$index"
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        HorizontalDivider()
        Box {
            Chip(row.agent?.let(::usageAgentName) ?: "Any agent", "$tag-agent", enabled = enabled) {
                picking = true
            }
            DropdownMenu(picking, { picking = false }) {
                for (id in listOf(null) + agents) {
                    DropdownMenuItem(
                        text = { Text(id?.let(::usageAgentName) ?: "Any agent") },
                        onClick = {
                            edit(row.copy(agent = id))
                            picking = false
                        },
                    )
                }
            }
        }
        PriceField("Model", "$tag-model", row.model, checked?.modelError(row), enabled) {
            edit(row.copy(model = it))
        }
        if (mappings) {
            PriceField("Count as", "$tag-target", row.countAs, checked?.aliasError(row), enabled) {
                edit(row.copy(countAs = it))
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (name in
                    names
                        .filter { !it.equals(row.model, true) && it.contains(row.countAs, true) }
                        .take(4)) Chip(name, "$tag-suggest-$name", enabled = enabled) {
                    edit(row.copy(countAs = name))
                }
            }
        }
        if (row.countAs.isNotEmpty())
            Text(
                row.model +
                    " counts towards " +
                    row.countAs +
                    ". Clear Count as to use its own price."
            )
        else
            listOf("Input", "Output", "Cache read", "Cache write").forEachIndexed { i, label ->
                val value = row.rates[i]
                PriceField(label, "$tag-rate-$i", value, checked?.rateError(i, value), enabled) {
                    edit(row.copy(rates = row.rates.toMutableList().apply { set(i, it) }))
                }
            }
        Chip("Reset", "$tag-reset", enabled = enabled, onClick = reset)
    }
}

@Composable
private fun PriceField(
    label: String,
    tag: String,
    value: String,
    error: String?,
    enabled: Boolean,
    change: (String) -> Unit,
) {
    OutlinedTextField(
        value,
        change,
        Modifier.fillMaxWidth().testTag(tag),
        enabled = enabled,
        singleLine = true,
        label = { Text(label) },
        isError = error != null,
        supportingText = error?.let { { Text(it) } },
    )
}
