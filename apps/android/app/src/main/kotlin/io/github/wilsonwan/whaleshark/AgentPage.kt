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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AcpEntry
import io.github.wilsonwan.whaleshark.protocol.AddedModel
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.AgentPreference
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.CHANGED_QUICK_REPLIES
import io.github.wilsonwan.whaleshark.protocol.CUSTOM_ACP
import io.github.wilsonwan.whaleshark.protocol.FavoriteModel
import io.github.wilsonwan.whaleshark.protocol.QUICK_REPLIES
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.SettingsScope
import io.github.wilsonwan.whaleshark.protocol.SetupAction
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

private const val HIDDEN_ALPHA = 0.6f

private class AgentEdits(
    private val stores: List<AgentPreferenceStore>,
    val scope: SettingsScope?,
) {
    val kept
        get() = stores.isNotEmpty()

    fun of(id: String) = stores.firstOrNull()?.of(id) ?: AgentPreference()

    fun change(id: String, edit: (AgentPreference) -> AgentPreference?) {
        for (store in stores) store.change(id, scope, change = edit)
    }

    val saving
        get() = stores.any { it.saving }

    fun keeps(id: String, model: AddedModel) = stores.all { store ->
        store.of(id).added.any { it.id == model.id && it.name.orEmpty() == model.name }
    }

    fun save(
        id: String,
        onSaved: () -> Unit,
        onFailure: (String) -> Unit,
        onPartial: () -> Unit,
        edit: (AgentPreference) -> Adding,
    ) {
        fun message(store: AgentPreferenceStore, reason: String) =
            if (scope == null) reason else "${store.name} · $reason"

        val changes = stores.associateWith { store ->
            when (val result = edit(store.of(id))) {
                is Adding.Added -> result.preference
                is Adding.Refused -> return onFailure(message(store, result.reason))
            }
        }
        var remaining = changes.size
        for ((store, next) in changes) store.change(
            id,
            scope,
            onSaved = { if (--remaining == 0) onSaved() },
            onFailure = {
                if (changes.size > 1) onPartial()
                onFailure(message(store, it))
            },
        ) {
            next
        }
    }
}

private fun sharedStars(copies: List<AgentCopy>): Stars? {
    val all = copies.mapNotNull { it.sessions.stars.on(it.connection) }
    if (all.isEmpty()) return null
    return object : Stars {
        override val models = all.first().models
        override val failure
            get() = all.firstNotNullOfOrNull { it.failure }

        override fun toggle(favorite: FavoriteModel) {
            val before = starred(favorite.agent, favorite.model)
            for (stars in all) if (stars.starred(favorite.agent, favorite.model) == before)
                stars.toggle(favorite)
        }
    }
}

@Composable
internal fun AgentPage(
    sessions: MachineSessions,
    agent: Agent,
    connection: Connected,
    copies: List<AgentCopy> = emptyList(),
    computers: List<AgentComputer> = emptyList(),
    computer: String? = null,
    back: () -> Unit,
) {
    var editing by rememberSaveable(agent.id) { mutableStateOf<String?>(null) }
    val several = copies.isNotEmpty()
    val shown = if (several) copies.shownAgent() else agent
    val own = copies.find { it.computer.machine.entry.id == editing && it.computer.own }
    val ownState = rememberSaveableStateHolder()
    if (own != null) {
        ownState.SaveableStateProvider(own.computer.machine.entry.id) {
            AgentPage(own.sessions, own.agent, own.connection, computer = own.name) {
                editing = null
            }
        }
        return
    }
    val listState = rememberLazyListState()
    var updating by retain(agent.id) { mutableStateOf<Pair<Connected, AcpEntry>?>(null) }
    updating?.let { (source, entry) ->
        val target = computers.find { it.connection === source }
        if (target != null) {
            Install(entry, target.sessions, source, target.name, back = { updating = null })
            return
        }
    }
    BackHandler(onBack = back)
    val lists = sessions.models
    DisposableEffect(lists, agent.id) { onDispose(lists.hold(agent.id)) }
    val stores =
        if (several) copies.filterNot { it.computer.own }.map { it.sessions.agentPreferences }
        else listOf(sessions.agentPreferences)
    val store =
        AgentEdits(
            stores.filter { it.current != null },
            when {
                several -> SettingsScope.EVERYWHERE
                computer != null -> SettingsScope.HERE
                else -> null
            },
        )
    val kept = store.kept
    val removed = if (several) copies.isRemoved() else sessions.agentPreferences.removed(agent.id)
    val power =
        if (several)
            copies
                .filterNot { it.computer.own || it.removed && !removed }
                .map { it.computer.preferences }
        else listOf(sessions.agentPreferences)
    val preference = store.of(agent.id)
    val read = lists.current(connection, agent.id)
    val stars = if (several) sharedStars(copies) else sessions.stars.on(connection)
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    val sheetState = rememberSaveableStateHolder()
    val lastRead = remember(connection, agent.id) { LastModels() }
    val listed = (read as? SessionResult.Success)?.value
    if (listed != null) lastRead.models = listed
    val models =
        (listed ?: lastRead.models.takeIf { read == null })?.let {
            withAdded(it, preference.takeIf { kept })
        }
    val offersCheck = read is SessionResult.Failure || sessions.setups.offersCheck(agent)
    Page(
        shown.displayName.marked() + computer?.let { " on $it" }.orEmpty(),
        back,
        Modifier.testTag("agent-page"),
        actions =
            listOfNotNull(
                HeaderAction(LineIcons.refreshCw, "Check again", "agent-page-check") {
                        if (several)
                            copies.forEach { checkAgain(it.sessions, it.agent, it.connection) }
                        else checkAgain(sessions, agent, connection)
                    }
                    .takeUnless {
                        !several && offersCheck ||
                            computer == null &&
                                agent.acp != null &&
                                CUSTOM_ACP in connection.features
                    }
            ),
        detail =
            shown.usualName?.let { usual ->
                {
                    Text(
                        usual.marked(),
                        Modifier.testTag("agent-usual-name"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            },
    ) {
        LazyColumn(Modifier.weight(1f).testTag("agent-page-list"), state = listState) {
            if (!several && computer == null)
                item {
                    Column(
                        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                        Arrangement.spacedBy(8.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f)) { AgentStatus(agent, sessions.setups) }
                            AgentAction(sessions, agent, connection)
                        }
                        AgentNote(sessions.setups, agent, onPage = true)
                        OtherAgentActions(sessions.setups, agent, connection)
                        AcpActions(agent, sessions, connection, sessions.name.marked()) {
                            updating = connection to it
                        }
                        RemoveAgent(agent, sessions, done = back)
                    }
                }
            if (removed)
                item {
                    Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                        if (several) {
                            val from = copies.filter { it.removed }
                            RemovedNotice(
                                agent.id,
                                from.map { it.computer.preferences },
                                computers = from.map { it.name },
                            )
                        } else RemovedNotice(agent.id, power, computer)
                    }
                }
            else if (kept && power.isNotEmpty())
                item {
                    val on = power.count { !it.current.off(agent.id) }
                    SwitchRow(
                        "Turned on" + computer?.let { " on $it" }.orEmpty(),
                        "agent-on",
                        on == power.size,
                        if (several)
                            "On for $on of ${power.size}".takeIf { on in 1 until power.size }
                        else
                            "A turned-off agent is left out of every picker, and nothing new starts with it.",
                    ) { wanted ->
                        for (each in power) each.turn(
                            agent.id,
                            if (wanted) AgentPower.ON else AgentPower.OFF,
                            store.scope,
                        )
                    }
                }
            else if (!several && !kept)
                item {
                    Caption(
                        "This connection's server keeps no agent settings. Update it to turn " +
                            "agents off, hide or add models and choose the model to start with.",
                        Modifier.padding(horizontal = 20.dp, vertical = 8.dp)
                            .testTag("agent-older"),
                    )
                }
            if (computer == null) item(key = "look") { AgentLookRows(shown, computers) }
            if (kept && !several && computer == null) item { SharedModels(sessions) }
            if (!several)
                sessions.agentPreferences.failure?.let {
                    item { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
                }
            if (!several && computer == null)
                item {
                    Column {
                        QuickReplySetting(sessions, agent, connection)
                        OutsideSetting(sessions, agent, connection)
                    }
                }
            when {
                !agent.models && several -> Unit
                !agent.models ->
                    item {
                        Caption(
                            "${agent.displayName.marked()} uses its own default model.",
                            Modifier.padding(20.dp),
                        )
                    }
                models == null && read == null ->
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
                            MessageLine(
                                if (several) "${sessions.name} · ${read.displayMessage()}"
                                else read.displayMessage()
                            )
                            Action(
                                if (several) "Check again on ${sessions.name}" else "Check again",
                                "agent-models-retry",
                            ) {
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
                    modelItems(agent, models, preference, kept, stars, store) {
                        sheetState.removeState(it)
                        sheet = it
                    }
                }
            }
            if (!several)
                item("advanced-${sessions.machineId}-${agent.id}") {
                    AgentAdvanced(sessions, connection, agent)
                }
            if (several) {
                item {
                    var expanded by rememberSaveable { mutableStateOf(false) }
                    Column(Modifier.padding(horizontal = 20.dp)) {
                        DetailsToggle("How this works", "agent-sharing", expanded) {
                            expanded = !expanded
                        }
                        if (expanded)
                            Caption(
                                "Settings apply to computers that share them. Sign in separately on each computer."
                            )
                    }
                    InstallAcross(copies)
                }
                for (c in computers) item(key = "computer:${c.machine.entry.id}") {
                    val copy = copies.find { it.computer === c }
                    if (copy == null)
                        Caption(
                            "${c.name} · " +
                                when (val result = c.result) {
                                    null -> "Loading…"
                                    is SessionResult.Failure -> result.message
                                    else -> "Not listed"
                                },
                            Modifier.padding(20.dp),
                        )
                    else
                        ComputerAgent(copy, { updating = copy.connection to it }, back) {
                            ownState.removeState(c.machine.entry.id)
                            editing = c.machine.entry.id
                        }
                }
            }
        }
    }
    val active = sheet
    if (models != null && kept && active != null) {
        sheetState.SaveableStateProvider(active) {
            if (active == START_SHEET)
                StartWithSheet(models, preference, { sheet = null }) { id ->
                    store.change(agent.id) { it.copy(startWith = id) }
                }
            else
                AddModelSheet(
                    models,
                    preference,
                    active.takeUnless { it == ADD_SHEET },
                    store,
                    agent.id,
                ) {
                    sheet = null
                }
        }
    }
}

internal fun quickRepliesEnabled(agent: String, settings: Map<String, Boolean>) =
    settings[agent] ?: (agent == "claudecode" || agent == "opencode")

@Composable
private fun QuickReplySetting(
    sessions: MachineSessions,
    agent: Agent,
    connection: Connected,
    computer: String? = null,
) {
    if (!agent.sideChat || !agent.steer || QUICK_REPLIES !in connection.features) return
    val directory by sessions.link.directory.snapshot.collectAsState()
    val replies = directory.settings()?.quickReplies ?: return
    val settings = sessions.serverSettings
    var changedHere by remember(settings, agent) { mutableStateOf(false) }
    SwitchRow(
        "Quick replies while it works" + computer?.let { " on $it" }.orEmpty(),
        "quick-replies",
        quickRepliesEnabled(agent.id, replies),
        "Codex and Pi read the whole conversation again for each quick reply, which can cost much more.",
        enabled = !settings.saving,
    ) { enabled ->
        changedHere = true
        settings.save(
            SettingsChange(
                quickReplies = replies + (agent.id to enabled),
                changed =
                    mapOf("quickReplies" to listOf(agent.id)).takeIf {
                        CHANGED_QUICK_REPLIES in connection.features
                    },
            )
        ) {
            changedHere = false
        }
    }
    if (changedHere && computer == null)
        settings.failure?.let { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
}

/** Whether usage outside Whaleshark is read for this agent, on the computer of [sessions]. */
@Composable
private fun OutsideSetting(
    sessions: MachineSessions,
    agent: Agent,
    connection: Connected,
    computer: String? = null,
) {
    ReadOutside(sessions, connection)
    val answers = sessions.outsideAnswers() ?: return
    val listed = sessions.outside.listed?.find { it.agent == agent.id } ?: return
    val settings = sessions.serverSettings
    var changedHere by remember(settings, agent) { mutableStateOf(false) }
    SwitchRow(
        "Usage outside Whaleshark" + computer?.let { " on $it" }.orEmpty(),
        "usage-sources",
        answers[agent.id] == true,
        listed.explained(),
        enabled = !settings.saving,
    ) { allowed ->
        changedHere = true
        sessions.outside.answer(mapOf(agent.id to allowed)) { changedHere = false }
    }
    if (changedHere && computer == null)
        settings.failure?.let { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
}

@Composable
private fun ComputerAgent(
    copy: AgentCopy,
    update: (AcpEntry) -> Unit,
    left: () -> Unit,
    edit: () -> Unit,
) {
    val sessions = copy.sessions
    val name = copy.name
    val agent = copy.agent
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        HorizontalDivider()
        Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
            Text(name, style = MaterialTheme.typography.titleMedium)
            AgentStatus(agent, sessions.setups)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AgentAction(sessions, agent, copy.connection, name)
                OtherAgentActions(sessions.setups, agent, copy.connection, name)
            }
            AgentNote(sessions.setups, agent, name, onPage = true)
            AcpActions(agent, sessions, copy.connection, name, update)
            if (copy.removed) RemovedNotice(agent.id, listOf(sessions.agentPreferences), name)
            RemoveAgent(agent, sessions, name, left)
            sessions.agentPreferences.failure?.let { MessageLine("$name · $it") }
            sessions.serverSettings.failure?.let { MessageLine("$name · $it") }
            sessions.stars.on(copy.connection)?.failure?.let { MessageLine("$name · $it") }
            if (sessions.agentPreferences.current == null) Caption("$name keeps no agent settings.")
            else if (copy.computer.own) {
                val preference = sessions.agentPreferences.of(agent.id)
                if (!copy.removed) Caption(if (preference.off) "Turned off" else "Turned on")
                preference.startWith?.let { Caption("Starts with ${it.marked()}") }
                Action(
                    "Edit settings on $name",
                    "edit-models-${copy.computer.machine.entry.id}",
                    onClick = edit,
                )
            }
        }
        QuickReplySetting(sessions, agent, copy.connection, name)
        OutsideSetting(sessions, agent, copy.connection, name)
        if (sessions.agentPreferences.current != null) SharedModels(sessions, name)
        AgentAdvanced(sessions, copy.connection, agent)
    }
}

@Composable
private fun InstallAcross(copies: List<AgentCopy>) {
    val missing = copies.filter {
        it.agent.state == AgentState.MISSING &&
            it.agent.setup?.install?.command != null &&
            it.setups.canBegin(it.connection, it.agent, SetupAction.INSTALL)
    }
    var selected by remember { mutableStateOf<Map<String, Connected>?>(null) }
    if (missing.isNotEmpty())
        Action("Install", "install-across", Modifier.padding(horizontal = 16.dp)) {
            selected = missing.associate { it.computer.machine.entry.id to it.connection }
        }
    val chosen = selected ?: return
    Sheet("Install ${copies.first().agent.displayName.marked()} on", { selected = null }) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            for (copy in missing) {
                val id = copy.computer.machine.entry.id
                val checked = chosen[id] === copy.connection
                Row(
                    Modifier.fillMaxWidth()
                        .toggleable(checked, role = Role.Checkbox) {
                            selected = if (it) chosen + (id to copy.connection) else chosen - id
                        }
                        .testTag("install-on-${copy.computer.machine.entry.id}")
                        .padding(12.dp),
                    Arrangement.spacedBy(12.dp),
                    Alignment.CenterVertically,
                ) {
                    Checkbox(checked, null)
                    Text(copy.name)
                }
            }
        }
        val targets = missing.filter { chosen[it.computer.machine.entry.id] === it.connection }
        Action("Install selected", "install-selected", enabled = targets.isNotEmpty()) {
            selected = null
            for (copy in targets) copy.setups.install(copy.connection, copy.agent)
        }
    }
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
    store: AgentEdits,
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
                edit =
                    { open(model.id) }.takeIf {
                        kept && preference.added.any { it.id == model.id }
                    },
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
                        Modifier.clickable(
                            onClickLabel = if (model.added) "Rename or remove" else "Remove",
                            onClick = edit,
                        )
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
            model.notes()?.let {
                Text(
                    it,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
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
    store: AgentEdits,
    agent: String,
    close: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val existing = preference.added.find { it.id == editing }
    val canName = existing == null || models.any { it.id == existing.id && it.added }
    var id by rememberSaveable { mutableStateOf(editing.orEmpty()) }
    var name by rememberSaveable { mutableStateOf(existing?.name.orEmpty()) }
    var refusal by remember { mutableStateOf<String?>(null) }
    var refusalId by rememberSaveable { mutableStateOf<String?>(null) }
    var submitted by rememberSaveable { mutableStateOf(false) }
    if (submitted && !store.saving && store.keeps(agent, AddedModel(id.trim(), name.trim())))
        LaunchedEffect(Unit) { close() }
    fun save(edit: (AgentPreference) -> Adding) {
        refusal = null
        store.save(
            agent,
            onSaved = { scope.launch { close() } },
            onFailure = { refusal = it },
            onPartial = { refusalId = id.trim() },
            edit = edit,
        )
        submitted = store.saving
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
                        submitted = false
                    },
                    Modifier.fillMaxWidth().testTag("add-model-id"),
                    label = { Text("Model id") },
                    enabled = !store.saving,
                    singleLine = true,
                )
            } else Text(existing.id, style = MaterialTheme.typography.bodyMedium)
            if (canName)
                OutlinedTextField(
                    name,
                    {
                        name = it
                        refusal = null
                        submitted = false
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
                if (canName)
                    Action(
                        if (existing == null) "Add" else "Save",
                        "added-save",
                        enabled = !store.saving,
                        look = Look.FILLED,
                    ) {
                        save { current ->
                            if (existing != null) Adding.Added(current.renamed(existing.id, name))
                            else if (
                                refusalId == id.trim() && current.added.any { it.id == refusalId }
                            )
                                Adding.Added(current.renamed(id.trim(), name))
                            else current.adding(models, id, name)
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
