package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.FavoriteModel
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Stands for the starred models where an agent can be chosen. */
internal const val STARRED = "*"

/** Opens the page of an agent of a connection, or null where there is no such page. */
internal val LocalOpenAgent =
    staticCompositionLocalOf<((machine: String, agent: String) -> Unit)?> { null }

/**
 * Opens what can be read of the plan limits: Usage, or the page of an agent of a connection for a
 * person who hides Usage. Null where there is neither.
 */
internal val LocalOpenLimits =
    staticCompositionLocalOf<((machine: String, agent: String) -> Unit)?> { null }

private val besideColumn =
    RowRoom(margin = PaddingValues(end = 8.dp), text = PaddingValues(start = 8.dp, end = 4.dp))

internal val Agent.reason
    get() = message?.oneLine()?.takeIf { it.isNotBlank() } ?: state.name

/** Every model of every agent. What is [listed] only chooses which of them show. */
@Composable
internal fun ColumnScope.AllModelsPage(
    choices: AgentChoices,
    search: TextFieldState,
    listed: String?,
    favoured: List<ModelRef>,
    browse: (String) -> Unit,
    pick: (ModelRef) -> Unit,
    leave: () -> Unit,
) {
    val query = search.text.toString().take(ProtocolLimits.MAX_MODEL_NAME_LENGTH)
    val stars = choices.stars
    SheetSearch(search, "Search models", "model-search")
    stars?.failure?.let {
        Box(Modifier.padding(horizontal = sheetMargin + rowPadding, vertical = 8.dp)) {
            MessageLine(it)
        }
    }
    if (query.isNotBlank()) {
        FoundModels(choices, query, favoured, pick)
        return
    }
    val shown =
        listed.takeIf { id ->
            if (id == STARRED) stars != null else choices.offered.any { it.id == id }
        } ?: choices.agent?.id
    val agent = choices.offered.find { it.id == shown }
    Row(Modifier.weight(1f)) {
        AgentColumn(choices, shown, browse)
        CompositionLocalProvider(LocalRowRoom provides besideColumn) {
            Column(Modifier.weight(1f).fillMaxHeight()) {
                when {
                    shown == STARRED && stars != null -> StarredModels(choices, stars, pick)
                    agent == null -> Quiet(LineIcons.bot, "No agent can run")
                    else -> key(agent.id) { AgentModels(choices, agent, pick, leave) }
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.AgentModels(
    choices: AgentChoices,
    agent: Agent,
    pick: (ModelRef) -> Unit,
    leave: () -> Unit,
) {
    val connection = choices.connection
    val mine = agent.id == choices.agent?.id
    val choice = if (mine) choices.choice else ModelChoice()
    val models = choices.modelsOf(agent.id, choice.model)
    val ready = agent.state == AgentState.READY
    when {
        !ready && models == null -> BlockedAgent(choices, agent, leave)
        !agent.models ->
            SheetRow(
                AGENT_DEFAULT,
                "model-default",
                chooses(mine && choices.chosen, choices.comparison?.rows == null) {
                    pick(ModelRef(agent.id, null))
                },
                selected = mine && choices.chosen,
                plain = true,
                detail = "${agent.displayName.oneLine()} uses its own default model.",
            )
        connection == null -> Quiet(LineIcons.circleAlert, "Not connected.")
        models != null ->
            ModelOptions(
                models,
                choice,
                marked = mine && choices.chosen,
                compared =
                    choices.comparison
                        ?.rows
                        ?.filter { it.agent == agent.id }
                        ?.mapNotNull { it.model },
                star = { ModelStar(choices, agent.id, it) },
            ) {
                pick(ModelRef(agent.id, it?.id))
            }
        else ->
            when (val read = choices.lists.current(connection, agent.id)) {
                is SessionResult.Failure -> {
                    Quiet(LineIcons.circleAlert, read.displayMessage())
                    RetryModels(choices, connection, agent)
                }
                else -> Quiet(LineIcons.clock, "Loading models…")
            }
    }
}

@Composable
private fun ColumnScope.RetryModels(choices: AgentChoices, connection: Connected, agent: Agent) =
    Action(
        "Try again",
        "retry-models-${agent.id}",
        Modifier.align(Alignment.CenterHorizontally),
        icon = LineIcons.refreshCw,
    ) {
        choices.lists.retry(connection, agent.id)
    }

@Composable
private fun ColumnScope.BlockedAgent(choices: AgentChoices, agent: Agent, leave: () -> Unit) {
    val open = LocalOpenAgent.current
    Column(
        Modifier.weight(1f)
            .align(Alignment.CenterHorizontally)
            .verticalScroll(rememberScrollState())
            .padding(32.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterHorizontally,
    ) {
        AgentIcon(agent.id, size = 36.dp)
        Text(
            revealHidden("${agent.displayName.oneLine()}\n${agent.reason}"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            inlineContent = marks,
        )
        if (open != null)
            Action("Open Agents", "open-agent") {
                leave()
                open(choices.lists.machineId, agent.id)
            }
    }
}

@Composable
private fun ModelStar(choices: AgentChoices, agent: String, model: AgentModel) {
    val stars = choices.stars ?: return
    StarToggle(stars.starred(agent, model.id), model.name) {
        stars.toggle(FavoriteModel(agent, model.id, model.name, model.provider))
    }
}

@Composable
private fun ColumnScope.StarredModels(
    choices: AgentChoices,
    stars: Stars,
    pick: (ModelRef) -> Unit,
) {
    val current = choices.current(Running(choices))
    val listed = choices.offered.map { it.id }.toSet()
    fun listed(star: FavoriteModel) = choices.modelsOf(star.agent, star.model)
    val shown =
        stars.models.filter { star ->
            star.agent in listed && listed(star)?.any { it.id == star.model } != false
        }
    ResultList("starred-models") {
        if (shown.isEmpty())
            item {
                ResultLine(
                    if (stars.models.isEmpty())
                        "No starred models yet. Tap the star by a model to keep it here."
                    else "No matching models"
                )
            }
        items(shown, { "${it.agent}/${it.model}" }) { star ->
            val ref = ModelRef(star.agent, star.model)
            val model = listed(star)?.find { it.id == star.model }
            val name = model?.name ?: star.name
            SheetRow(
                name.oneLine(),
                "starred-${star.agent}-${star.model}",
                choices.comparison?.rows?.let {
                    toggles(ref in it, ref.model != null) { pick(ref) }
                } ?: chooses(ref == current) { pick(ref) },
                selected = choices.comparison?.rows?.contains(ref) ?: (ref == current),
                plain = true,
                detail =
                    listOfNotNull(
                            choices.source(star.agent, model?.provider ?: star.provider),
                            model?.notes(),
                        )
                        .joinToString(" · "),
                icon = { AgentIcon(star.agent, size = 24.dp) },
                trailing = { StarToggle(true, name) { stars.toggle(star) } },
            )
        }
    }
}

private fun AgentChoices.source(agent: String, provider: String?) =
    listOfNotNull(agentName(agent), provider?.oneLine()).joinToString(" · ")

@Composable
private fun ColumnScope.FoundModels(
    choices: AgentChoices,
    query: String,
    favoured: List<ModelRef>,
    pick: (ModelRef) -> Unit,
) {
    val current = choices.current(Running(choices))
    val searched = choices.offered.filter { it.state == AgentState.READY && it.models }
    val models = searched.flatMap { agent ->
        val keep = current?.takeIf { it.agent == agent.id }?.model
        choices.modelsOf(agent.id, keep).orEmpty().map { FoundModel(agent.id, it) }
    }
    val found = remember(models, query, favoured) { searchEveryAgent(models, query, favoured) }
    val connection = choices.connection
    val reads = searched.associateWith { agent ->
        connection?.let { choices.lists.current(it, agent.id) }
    }
    key(query) {
        ResultList("found-models") {
            items(found, { "${it.agent}/${it.model.id}" }) { (agent, model) ->
                val ref = ModelRef(agent, model.id)
                SheetRow(
                    model.name.oneLine(),
                    "found-$agent-${model.id}",
                    choices.comparison?.rows?.let {
                        toggles(ref in it, ref.model != null) { pick(ref) }
                    } ?: chooses(ref == current) { pick(ref) },
                    selected = choices.comparison?.rows?.contains(ref) ?: (ref == current),
                    plain = true,
                    detail =
                        listOfNotNull(choices.source(agent, model.provider), model.notes())
                            .joinToString(" · "),
                    icon = { AgentIcon(agent, size = 24.dp) },
                    trailing = { ModelStar(choices, agent, model) },
                )
            }
            when {
                connection == null -> item { ResultLine("Not connected.") }
                reads.values.any { it == null } -> item { ResultLine("Loading models…") }
                found.isEmpty() -> item { ResultLine("No matching models") }
            }
            for ((agent, read) in reads) if (read is SessionResult.Failure && connection != null)
                item {
                    Column(Modifier.padding(horizontal = sheetMargin + rowPadding)) {
                        FailureLine(
                            "${agent.displayName.oneLine()}: ${read.displayMessage()}",
                            "retry-models-${agent.id}",
                        ) {
                            choices.lists.retry(connection, agent.id)
                        }
                    }
                }
        }
    }
}

@Composable
private fun ColumnScope.ResultList(
    tag: String,
    content: LazyListScope.() -> Unit,
) =
    LazyColumn(
        Modifier.weight(1f).fillMaxHeight().selectableGroup().testTag(tag),
        contentPadding = PaddingValues(bottom = 16.dp),
        content = content,
    )

@Composable
private fun ResultLine(text: String) =
    Text(
        text,
        Modifier.rowRoom().padding(vertical = 16.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
