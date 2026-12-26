package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.AgentPreference
import io.github.wilsonwan.whaleshark.protocol.FavoriteModel
import io.github.wilsonwan.whaleshark.protocol.QUICK_REPLIES
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

private const val HIDDEN_ALPHA = 0.6f

/** One agent of a connection: whether it is on, and how its models show in pickers. */
@Composable
internal fun AgentPage(
    sessions: MachineSessions,
    agent: Agent,
    connection: Connected,
    back: () -> Unit,
) {
    BackHandler(onBack = back)
    val lists = sessions.models
    DisposableEffect(lists, agent.id) { onDispose(lists.hold(agent.id)) }
    val store = sessions.agentPreferences
    val kept = store.current != null
    val preference = store.of(agent.id)
    val read = lists.current(connection, agent.id)
    val stars = sessions.stars.on(connection)
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    val lastRead = remember(connection, agent.id) { LastModels() }
    val listed = (read as? SessionResult.Success)?.value
    if (listed != null) lastRead.models = listed
    val models =
        (listed ?: lastRead.models.takeIf { read == null })?.let {
            withAdded(it, preference.takeIf { kept })
        }
    val offersCheck = read is SessionResult.Failure || sessions.setups.offersCheck(agent)
    Page(
        agent.displayName.marked(),
        back,
        Modifier.testTag("agent-page"),
        actions =
            listOfNotNull(
                HeaderAction(LineIcons.refreshCw, "Check again", "agent-page-check") {
                        checkAgain(sessions, agent, connection)
                    }
                    .takeUnless { offersCheck }
            ),
    ) {
        LazyColumn(Modifier.weight(1f).testTag("agent-page-list")) {
            item {
                Column(
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                    Arrangement.spacedBy(8.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { AgentStatus(agent, sessions.setups) }
                        AgentAction(sessions, agent, connection)
                    }
                    AgentNote(sessions.setups, agent)
                    OtherAgentActions(sessions.setups, agent, connection)
                }
            }
            if (kept)
                item {
                    SwitchRow(
                        "Turned on",
                        "agent-on",
                        !preference.off,
                        "A turned-off agent is left out of every picker, and nothing new starts with it.",
                    ) { on ->
                        store.change(agent.id) { it.copy(off = !on) }
                    }
                }
            else
                item {
                    Caption(
                        "This connection's server keeps no agent settings. Update it to turn " +
                            "agents off, hide or add models and choose the model to start with.",
                        Modifier.padding(horizontal = 20.dp, vertical = 8.dp)
                            .testTag("agent-older"),
                    )
                }
            if (kept) item { SharedModels(sessions) }
            store.failure?.let {
                item { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
            }
            if (agent.sideChat && agent.steer && QUICK_REPLIES in connection.features)
                item { QuickReplySetting(sessions, agent.id) }
            when {
                !agent.models ->
                    item {
                        Caption(
                            "${agent.displayName.marked()} uses its own default model.",
                            Modifier.padding(20.dp),
                        )
                    }
                read == null ->
                    item {
                        Text(
                            "Loading models…",
                            Modifier.padding(20.dp).testTag("agent-models-loading"),
                        )
                    }
                read is SessionResult.Failure ->
                    item {
                        Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
                            Text("This agent did not list its models.")
                            MessageLine(read.displayMessage())
                            Action("Check again", "agent-models-retry") {
                                lists.retry(connection, agent.id)
                            }
                        }
                    }
                models != null -> {
                    if (lists.outdated(connection, agent.id))
                        item {
                            Caption(
                                "The models could not be read again, so newer ones may be missing.",
                                Modifier.padding(horizontal = 20.dp, vertical = 8.dp)
                                    .testTag("agent-models-outdated"),
                            )
                        }
                    modelItems(agent, models, preference, kept, stars, store) { sheet = it }
                }
            }
        }
    }
    if (models != null && kept)
        when (sheet) {
            START_SHEET ->
                StartWithSheet(models, preference, { sheet = null }) { id ->
                    store.change(agent.id) { it.copy(startWith = id) }
                }
            null -> Unit
            else ->
                AddModelSheet(
                    models,
                    preference,
                    sheet?.takeUnless { it == ADD_SHEET },
                    store,
                    agent.id,
                ) {
                    sheet = null
                }
        }
}

internal fun quickRepliesEnabled(agent: String, settings: Map<String, Boolean>) =
    settings[agent] ?: (agent == "claudecode" || agent == "opencode")

@Composable
private fun QuickReplySetting(sessions: MachineSessions, agent: String) {
    val directory by sessions.link.directory.snapshot.collectAsState()
    val replies = directory.settings()?.quickReplies ?: return
    val settings = sessions.serverSettings
    var changedHere by remember(settings, agent) { mutableStateOf(false) }
    SwitchRow(
        "Quick replies while it works",
        "quick-replies",
        quickRepliesEnabled(agent, replies),
        "Codex and Pi read the whole conversation again for each quick reply, which can cost much more.",
        enabled = !settings.saving,
    ) { enabled ->
        changedHere = true
        settings.save(SettingsChange(quickReplies = replies + (agent to enabled))) {
            changedHere = false
        }
    }
    if (changedHere)
        settings.failure?.let { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
}

private fun models(read: SessionResult<List<AgentModel>>?) = (read as? SessionResult.Success)?.value

private const val START_SHEET = "\u0000start"
private const val ADD_SHEET = "\u0000add"

private fun LazyListScope.modelItems(
    agent: Agent,
    models: List<AgentModel>,
    preference: AgentPreference,
    kept: Boolean,
    stars: Stars?,
    store: AgentPreferenceStore,
    open: (String) -> Unit,
) {
    val ordered = if (kept) orderedModels(models, preference.order) else models
    val allShown = preference.hidden.isEmpty() && preference.only == null
    val favourites =
        stars?.models.orEmpty().count { star ->
            star.agent == agent.id && models.any { it.id == star.model }
        }
    if (kept)
        item {
            NavRow(
                "Model to start with",
                "agent-start-with",
                startingModel(ordered, preference)?.name?.oneLine(),
            ) {
                open(START_SHEET)
            }
        }
    item {
        Group(
            "Models",
            modelsSummary(
                models.size,
                models.count { preference.shows(it.id) },
                favourites,
            ),
        )
    }
    if (kept)
        item {
            FlowRow(
                Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                Action("Show all", "agent-show-all", enabled = !allShown) {
                    store.change(agent.id) { it.shownAll() }
                }
                Action(
                    "Hide all",
                    "agent-hide-all",
                    enabled = models.any { preference.shows(it.id) },
                ) {
                    store.change(agent.id) { it.shown(models.map { m -> m.id }, false) }
                }
                Action("Add a model", "agent-add", icon = LineIcons.plus) { open(ADD_SHEET) }
            }
        }
    val groups = ordered.groupBy { it.group }
    for ((group, rows) in groups) {
        if (group != null && groups.size > 1)
            item(key = "group:$group") {
                Text(
                    group,
                    Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 4.dp)
                        .semantics { heading() },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.titleSmall,
                )
            }
        items(rows, key = { "model:${it.id}" }) { model ->
            ModelSettingRow(
                model,
                shown = preference.shows(model.id),
                starred = stars?.starred(agent.id, model.id),
                kept = kept,
                canMove = { step -> preference.moved(models, model.id, step) != null },
                show = { on -> store.change(agent.id) { it.shown(listOf(model.id), on) } },
                star = {
                    stars?.toggle(FavoriteModel(agent.id, model.id, model.name, model.provider))
                },
                move = { step -> store.change(agent.id) { it.moved(models, model.id, step) } },
                edit = { open(model.id) }.takeIf { model.added && kept },
            )
        }
    }
}

@Composable
private fun ModelSettingRow(
    model: AgentModel,
    shown: Boolean,
    starred: Boolean?,
    kept: Boolean,
    canMove: (Int) -> Boolean,
    show: (Boolean) -> Unit,
    star: () -> Unit,
    move: (Int) -> Unit,
    edit: (() -> Unit)?,
) {
    val name = model.name.oneLine()
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .testTag("agent-model-${model.id}")
            .padding(start = 4.dp, end = 8.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        if (kept) DragHandle(name, canMove, move)
        Column(
            Modifier.weight(1f)
                .alpha(if (shown) 1f else HIDDEN_ALPHA)
                .then(
                    if (edit != null)
                        Modifier.clickable(onClickLabel = "Rename or remove", onClick = edit)
                    else Modifier
                )
                .padding(vertical = 8.dp, horizontal = if (kept) 0.dp else 16.dp)
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    revealHidden(name),
                    Modifier.weight(1f, fill = false).alignByBaseline(),
                    inlineContent = marks,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (model.added)
                    Text(
                        "Added",
                        Modifier.alignByBaseline(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelMedium,
                    )
            }
            if (model.id != model.name)
                Text(
                    model.id,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
        }
        if (starred != null) StarToggle(starred, name, star)
        if (kept)
            Box(
                Modifier.size(touchTarget)
                    .testTag("agent-show-${model.id}")
                    .toggleable(shown, role = Role.Checkbox, onValueChange = show)
                    .semantics { contentDescription = "Show $name in the picker" },
                contentAlignment = Alignment.Center,
            ) {
                Checkbox(shown, onCheckedChange = null)
            }
    }
}

/** Drags a model up or down one place for each row height it is pulled. */
@Composable
private fun DragHandle(name: String, canMove: (Int) -> Boolean, move: (Int) -> Unit) {
    val step = with(LocalDensity.current) { 56.dp.toPx() }
    var pulled by remember { mutableFloatStateOf(0f) }
    val current by rememberUpdatedState(move)
    val allowed by rememberUpdatedState(canMove)
    val drag = rememberDraggableState { delta ->
        pulled += delta
        val direction = if (pulled >= step) 1 else if (pulled <= -step) -1 else 0
        if (direction != 0) {
            pulled -= direction * step
            if (allowed(direction)) current(direction) else pulled = 0f
        }
    }
    Box(
        Modifier.size(touchTarget)
            .draggable(drag, Orientation.Vertical, onDragStopped = { pulled = 0f })
            .clearAndSetSemantics {
                contentDescription = "Move $name"
                customActions =
                    listOfNotNull(
                        CustomAccessibilityAction("Move up") {
                                move(-1)
                                true
                            }
                            .takeIf { canMove(-1) },
                        CustomAccessibilityAction("Move down") {
                                move(1)
                                true
                            }
                            .takeIf { canMove(1) },
                    )
            },
        contentAlignment = Alignment.Center,
    ) {
        var menu by remember { mutableStateOf(false) }
        Icon(
            LineIcons.gripVertical,
            contentDescription = null,
            Modifier.size(20.dp).clickable { menu = true },
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        RoundMenu(menu, { menu = false }) {
            DropdownMenuItem(
                text = { Text("Move up") },
                onClick = {
                    menu = false
                    move(-1)
                },
                enabled = canMove(-1),
            )
            DropdownMenuItem(
                text = { Text("Move down") },
                onClick = {
                    menu = false
                    move(1)
                },
                enabled = canMove(1),
            )
        }
    }
}

@Composable
private fun StartWithSheet(
    models: List<AgentModel>,
    preference: AgentPreference,
    close: () -> Unit,
    choose: (String?) -> Unit,
) {
    val ordered = orderedModels(models, preference.order)
    val chosen = startingModel(ordered, preference)
    val own = startingModel(ordered, null)
    Sheet("Model to start with", close, tall = true) {
        Caption(
            "The model picked when you switch to this agent or start a session with it.",
            Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).selectableGroup()) {
            for (model in ordered) Option(
                model.name.oneLine(),
                "start-with-${model.id}",
                selected = model == chosen,
                mark = model.group,
            ) {
                choose(model.id.takeIf { model != own })
                close()
            }
        }
    }
}

/** Adds a model by id, or renames or removes the added model [editing]. */
@Composable
private fun AddModelSheet(
    models: List<AgentModel>,
    preference: AgentPreference,
    editing: String?,
    store: AgentPreferenceStore,
    agent: String,
    close: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val existing = preference.added.find { it.id == editing }
    var id by rememberSaveable { mutableStateOf(editing.orEmpty()) }
    var name by rememberSaveable { mutableStateOf(existing?.name.orEmpty()) }
    var refusal by remember { mutableStateOf<String?>(null) }
    fun save(next: AgentPreference) {
        refusal = null
        store.change(
            agent,
            onSaved = { scope.launch { close() } },
            onFailure = { refusal = it },
        ) {
            next
        }
    }
    Sheet(if (existing == null) "Add a model" else "Added model", close) {
        Column(
            Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            if (existing == null) {
                Caption("Add a model the agent does not list, by the id the agent knows it by.")
                OutlinedTextField(
                    id,
                    {
                        id = it
                        refusal = null
                    },
                    Modifier.fillMaxWidth().testTag("add-model-id"),
                    label = { Text("Model id") },
                    enabled = !store.saving,
                    singleLine = true,
                )
            } else Text(existing.id, style = MaterialTheme.typography.bodyMedium)
            OutlinedTextField(
                name,
                {
                    name = it
                    refusal = null
                },
                Modifier.fillMaxWidth().testTag("add-model-name"),
                label = { Text("Name (optional)") },
                enabled = !store.saving,
                singleLine = true,
            )
            refusal?.let { MessageLine(it) }
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp, Alignment.End)) {
                if (existing != null)
                    Action("Remove", "added-remove", enabled = !store.saving, look = Look.DANGER) {
                        store.change(agent) { it.removed(existing.id) }
                        close()
                    }
                Action(
                    if (existing == null) "Add" else "Save",
                    "added-save",
                    enabled = !store.saving,
                    look = Look.FILLED,
                ) {
                    if (existing != null) {
                        save(preference.renamed(existing.id, name))
                    } else
                        when (val result = preference.adding(models, id, name)) {
                            is Adding.Added -> save(result.preference)
                            is Adding.Refused -> refusal = result.reason
                        }
                }
            }
        }
    }
}

/** The models last read, kept so that an open sheet stays while they are read again. */
private class LastModels {
    var models: List<AgentModel>? = null
}
