package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.theme.LineIcons

private sealed interface ModelRow {
    val key: String

    data object AgentDefault : ModelRow {
        override val key = "default"
    }

    data class Gone(val id: String) : ModelRow {
        override val key = "gone"
    }

    data class Heading(val provider: String, val count: Int, val open: Boolean) : ModelRow {
        override val key = "provider:$provider"
    }

    data class Offered(val model: AgentModel, val sectioned: Boolean, val found: Boolean) :
        ModelRow {
        override val key = "model:${model.id}"
    }
}

private fun modelRows(
    models: List<AgentModel>,
    choice: ModelChoice,
    query: String,
    opened: Set<String>,
    closed: Set<String>,
): List<ModelRow> {
    if (query.isNotBlank())
        return searchModels(models, query).map { ModelRow.Offered(it, false, found = true) }
    val running = choice.running(models)
    val sections = modelSections(models)
    return buildList {
        if (models.none { it.default }) add(ModelRow.AgentDefault)
        if (choice.model != null && running == null) add(ModelRow.Gone(choice.model))
        if (sections == null) models.mapTo(this) { ModelRow.Offered(it, false, found = false) }
        for ((provider, rows) in sections.orEmpty()) {
            val open =
                when (provider) {
                    null,
                    in opened -> true
                    in closed -> false
                    else -> models.size <= OPEN_ALL_LIMIT || running in rows
                }
            if (provider != null) add(ModelRow.Heading(provider, rows.size, open))
            if (open) rows.mapTo(this) { ModelRow.Offered(it, provider != null, found = false) }
        }
    }
}

private val sectionInset = 28.dp

/** Null stands for the agent's own default. */
@Composable
internal fun ColumnScope.ModelOptions(
    models: List<AgentModel>,
    choice: ModelChoice,
    choose: (AgentModel?) -> Unit,
) {
    val many = models.size > OPEN_ALL_LIMIT
    var query by rememberSaveable { mutableStateOf("") }
    var opened by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var closed by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val running = choice.running(models)
    val rows =
        remember(models, choice, query, opened, closed) {
            modelRows(models, choice, query, opened.toSet(), closed.toSet())
        }
    val severalProviders = remember(models) { modelSections(models) != null }
    if (many)
        OutlinedTextField(
            query,
            { query = it.take(ProtocolLimits.MAX_MODEL_NAME_LENGTH) },
            Modifier.fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(top = 12.dp)
                .testTag("model-search")
                .semantics { contentDescription = "Search models" },
            placeholder = { Text("Search models") },
            leadingIcon = { Icon(LineIcons.search, contentDescription = null) },
            singleLine = true,
        )
    key(query) {
        val selected = rows.indexOfFirst { it is ModelRow.Offered && it.model == running }
        val state = rememberLazyListState(if (query.isEmpty()) maxOf(0, selected - 2) else 0)
        LazyColumn(
            Modifier.weight(1f, fill = many).selectableGroup().testTag("model-options"),
            state,
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            if (rows.isEmpty()) item { Text("No matching models", Modifier.padding(24.dp, 16.dp)) }
            items(rows, key = { it.key }) { row ->
                when (row) {
                    ModelRow.AgentDefault ->
                        Option(AGENT_DEFAULT, "model-default", selected = choice.model == null) {
                            choose(null)
                        }
                    is ModelRow.Gone ->
                        Option(row.id, "model-gone", selected = true, enabled = false)
                    is ModelRow.Heading ->
                        ProviderHeading(row) {
                            val provider = row.provider
                            opened = if (row.open) opened - provider else opened + provider
                            closed = if (row.open) closed + provider else closed - provider
                        }
                    is ModelRow.Offered -> {
                        val model = row.model
                        val provider = model.provider.takeIf { row.found && severalProviders }
                        Option(
                            model.name.oneLine(),
                            "model-id-${model.id}",
                            selected = model == running,
                            mark = DEFAULT_MARK.takeIf { model.default },
                            detail =
                                listOfNotNull(provider, model.ownDescription)
                                    .joinToString(" · ") { it.oneLine() }
                                    .takeIf { it.isNotEmpty() },
                            inset = if (row.sectioned) sectionInset else 0.dp,
                        ) {
                            choose(model)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ProviderHeading(heading: ModelRow.Heading, toggle: () -> Unit) {
    val (provider, count, open) = heading
    val name = provider.oneLine()
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClickLabel = if (open) "Close" else "Open", onClick = toggle)
            .testTag("provider-$provider")
            .clearAndSetSemantics {
                heading()
                contentDescription =
                    "${revealHidden(name).text}, $count ${if (count == 1) "model" else "models"}"
                stateDescription = if (open) "Open" else "Closed"
                onClick(if (open) "Close" else "Open") {
                    toggle()
                    true
                }
            }
            .padding(horizontal = 24.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        Icon(
            LineIcons.chevronRight,
            contentDescription = null,
            Modifier.size(20.dp).rotate(if (open) 90f else 0f),
            tint = muted,
        )
        ProvideTextStyle(MaterialTheme.typography.titleSmall) {
            Box(Modifier.weight(1f, fill = false)) { Revealed(name) }
            Text("$count", color = muted)
        }
    }
}
