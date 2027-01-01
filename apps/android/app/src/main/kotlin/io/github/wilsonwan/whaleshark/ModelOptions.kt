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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentModel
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

    data class Offered(val model: AgentModel) : ModelRow {
        override val key = "model:${model.id}"
    }
}

private fun modelRows(
    models: List<AgentModel>,
    choice: ModelChoice,
    opened: Set<String>,
    closed: Set<String>,
): List<ModelRow> {
    val running = choice.running(models)
    val sections = modelSections(models)
    return buildList {
        if (models.none { it.default }) add(ModelRow.AgentDefault)
        if (choice.model != null && running == null) add(ModelRow.Gone(choice.model))
        if (sections == null) models.mapTo(this) { ModelRow.Offered(it) }
        for ((provider, rows) in sections.orEmpty()) {
            val open =
                when (provider) {
                    null,
                    in opened -> true
                    in closed -> false
                    else -> models.size <= OPEN_ALL_LIMIT || running in rows
                }
            if (provider != null) add(ModelRow.Heading(provider, rows.size, open))
            if (open) rows.mapTo(this) { ModelRow.Offered(it) }
        }
    }
}

/** Null stands for the agent's own default. */
@Composable
internal fun ColumnScope.ModelOptions(
    models: List<AgentModel>,
    choice: ModelChoice,
    marked: Boolean,
    compared: List<String>? = null,
    star: @Composable (AgentModel) -> Unit,
    choose: (AgentModel?) -> Unit,
) {
    var opened by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var closed by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val running = choice.running(models)
    val rows =
        remember(models, choice, opened, closed) {
            modelRows(models, choice, opened.toSet(), closed.toSet())
        }
    val selected = rows.indexOfFirst { marked && it is ModelRow.Offered && it.model == running }
    LazyColumn(
        Modifier.weight(1f).selectableGroup().testTag("model-options"),
        rememberLazyListState(maxOf(0, selected - 2)),
        contentPadding = PaddingValues(bottom = 16.dp),
    ) {
        items(rows, key = { it.key }) { row ->
            when (row) {
                ModelRow.AgentDefault ->
                    if (compared == null)
                        SheetRow(
                            AGENT_DEFAULT,
                            "model-default",
                            chooses(marked && choice.model == null) { choose(null) },
                            selected = marked && choice.model == null,
                            plain = true,
                        )
                is ModelRow.Gone ->
                    SheetRow(
                        row.id.oneLine(),
                        "model-gone",
                        chooses(selected = true, enabled = false) {},
                        selected = true,
                        plain = true,
                    )
                is ModelRow.Heading ->
                    ProviderHeading(row) {
                        val provider = row.provider
                        opened = if (row.open) opened - provider else opened + provider
                        closed = if (row.open) closed + provider else closed - provider
                    }
                is ModelRow.Offered -> {
                    val model = row.model
                    val runs = compared?.contains(model.id) ?: (marked && model == running)
                    SheetRow(
                        model.name.oneLine(),
                        "model-id-${model.id}",
                        if (compared != null) toggles(runs) { choose(model) }
                        else chooses(runs) { choose(model) },
                        selected = runs,
                        plain = true,
                        mark = DEFAULT_MARK.takeIf { model.default },
                        detail =
                            listOfNotNull(
                                    model.ownDescription?.oneLine()?.takeIf { it.isNotEmpty() },
                                    model.notes(),
                                )
                                .joinToString(" · ")
                                .ifEmpty { null },
                        trailing = { star(model) },
                    )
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
            .heightIn(min = 60.dp)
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
            .rowRoom()
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        CompositionLocalProvider(LocalContentColor provides muted) {
            ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                Box(Modifier.weight(1f)) { Revealed(name) }
                Text("$count")
            }
        }
        RowEnd(if (open) LineIcons.chevronDown else LineIcons.chevronRight)
    }
}
