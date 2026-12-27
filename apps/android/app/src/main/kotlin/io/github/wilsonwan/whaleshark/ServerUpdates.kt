package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.BackgroundKind
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.setup.ServerUpdate
import io.github.wilsonwan.whaleshark.setup.UpdateStage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

private const val MOST_NAMES = 3

/** The update of the server of one computer, the same wherever the app shows it. */
internal interface ServerUpdates {
    val stage: StateFlow<UpdateStage>

    /** The one press. With [now] it does not wait until nothing runs there. */
    fun update(now: Boolean = false)

    fun updateNow(
        interrupt: Set<String> = emptySet(),
        updateId: String? = (stage.value as? UpdateStage.Waiting)?.updateId,
    )

    fun cancel(updateId: String? = (stage.value as? UpdateStage.Waiting)?.updateId)

    /** Whether something runs there that an update stops, or null when nobody can tell. */
    suspend fun busy(): Boolean?
}

internal object NoServerUpdates : ServerUpdates {
    override val stage = MutableStateFlow(UpdateStage.None)

    override fun update(now: Boolean) = Unit

    override fun updateNow(interrupt: Set<String>, updateId: String?) = Unit

    override fun cancel(updateId: String?) = Unit

    override suspend fun busy(): Boolean? = null
}

internal class MachineServerUpdates(
    private val update: ServerUpdate,
    private val scope: CoroutineScope,
) : ServerUpdates {
    override val stage = update.stage

    override fun update(now: Boolean) {
        scope.launch { update.update(now) }
    }

    override fun updateNow(interrupt: Set<String>, updateId: String?) {
        scope.launch { update.updateNow(interrupt, updateId) }
    }

    override fun cancel(updateId: String?) {
        scope.launch { update.cancel(updateId) }
    }

    override suspend fun busy() = update.busy()
}

internal val LocalServers = compositionLocalOf<List<Machine>> { emptyList() }

private val Machine.updates
    get() = server?.updates ?: NoServerUpdates

@Composable internal fun Machine.updateStage() = key(this) { updates.stage.collectAsState().value }

@Composable
internal fun Machine.updateWords(stage: UpdateStage = updateStage()) =
    when (stage) {
        UpdateStage.None -> null
        is UpdateStage.Older -> "The server is older"
        is UpdateStage.Waiting -> {
            val working = directory().working().values
            if (stage.automatic && !stage.busy && working.isEmpty()) "Waits for a quiet moment"
            else waitingWords(working)
        }
        is UpdateStage.Updating ->
            when (stage.phase) {
                UpdateStage.Phase.PREPARING -> "Getting ready…"
                UpdateStage.Phase.INSTALLING -> "Installing…"
                UpdateStage.Phase.RESTARTING -> "Starting again…"
            }
        is UpdateStage.Failed -> "The update did not work"
    }

internal fun waitingWords(working: Collection<EntityData.Session>): String {
    val needYou = working.filter { it.state == SessionState.NEEDS_YOU }
    val agents = working.count { it.state == SessionState.WORKING }
    return when {
        needYou.size == 1 -> "“${needYou.single().title.oneLine()}” needs you"
        needYou.size > 1 -> "${needYou.size} sessions need you"
        agents == 1 -> "Waits for 1 agent to finish"
        agents > 1 -> "Waits for $agents agents to finish"
        working.isEmpty() -> "Waits for work to finish"
        working.size == 1 -> "Waits for ${working.single().inBackground()}"
        else -> "Waits for background work in ${working.size} sessions"
    }
}

/** What runs in the background of a session, such as `2 subagents in “Paint the shed”`. */
private fun EntityData.Session.inBackground(): String {
    val count = runningBackground.size
    val what =
        when (runningBackground.map { it.kind }.distinct().singleOrNull()) {
            BackgroundKind.SUBAGENT -> if (count == 1) "a subagent" else "$count subagents"
            BackgroundKind.COMMAND -> if (count == 1) "a command" else "$count commands"
            else -> if (count == 1) "background work" else "$count background tasks"
        }
    return "$what in “${title.oneLine()}”"
}

private fun DirectorySnapshot.working() = buildMap {
    for (entity in entities.values) {
        val session = entity.data as? EntityData.Session ?: continue
        if (session.archivedAt == null && session.losesWorkOnRestart) put(entity.id, session)
    }
}

private fun UpdateStage.keepsAppOpen() =
    this is UpdateStage.Waiting && keepOpen || this is UpdateStage.Updating && keepOpen

@Composable
internal fun UpdateButton(machine: Machine, look: Look = Look.TONAL) {
    val stage = machine.updateStage()
    val asks =
        when (stage) {
            is UpdateStage.Older -> stage.asks
            is UpdateStage.Failed -> stage.asks
            is UpdateStage.Waiting -> if (stage.canRetry) false else return
            else -> return
        }
    val text = if (stage is UpdateStage.Older) "Update" else "Try again"
    var asking by remember(machine.updates) { mutableStateOf(false) }
    Action(
        text,
        "server-update-${machine.entry.id}",
        Modifier.semantics { contentDescription = machine.name },
        look = look,
    ) {
        if (asks) asking = true else machine.updates.update()
    }
    if (asking)
        AskToStop(
            "The app cannot tell whether something runs on ${machine.name}. " +
                "Updating stops what runs there.",
            { asking = false },
        ) {
            machine.updates.update(now = true)
        }
}

@Composable
internal fun UpdateDetails(machine: Machine) {
    val stage = machine.updateStage()
    if (stage.keepsAppOpen()) {
        KeepAwake()
        Text("Keep the app open.", style = MaterialTheme.typography.bodyMedium)
    }
    if (stage is UpdateStage.Waiting)
        key(stage.updateId) {
            stage.problem?.let {
                Text(
                    it,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = MaterialTheme.colorScheme.error,
                )
            }
            WaitingUpdate(machine, stage.updateId)
        }
}

@Composable
private fun WaitingUpdate(machine: Machine, updateId: String?) {
    val updates = machine.updates
    val scope = rememberCoroutineScope()
    var asking by remember(updates) { mutableStateOf<Map<String, EntityData.Session>?>(null) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action("Update now", "server-now-${machine.entry.id}") {
            scope.launch {
                if (updates.busy() == false) updates.updateNow(updateId = updateId)
                else asking = machine.working()
            }
        }
        Action("Cancel", "server-cancel-${machine.entry.id}") { updates.cancel(updateId) }
    }
    asking?.let { working ->
        AskToStop(whatStops(machine.name, working.values.toList()), { asking = null }) {
            updates.updateNow(working.keys, updateId)
        }
    }
}

/** The sessions there that an update stops. */
private fun Machine.working(): Map<String, EntityData.Session> {
    val link = sessions?.link ?: return emptyMap()
    return link.directory.snapshot.value.working()
}

internal fun whatStops(computer: String, working: List<EntityData.Session>): String {
    if (working.isEmpty())
        return "This stops what runs on $computer now, such as a command in a terminal."
    val only = working.singleOrNull()
    if (only != null && only.state != SessionState.WORKING && only.state != SessionState.NEEDS_YOU)
        return "This stops ${only.inBackground()} on $computer."
    val named = working.take(MOST_NAMES).map { "“${it.title.oneLine()}”" }
    val more = (working.size - named.size).takeIf { it > 0 }?.let { "$it more" }
    val all = named + listOfNotNull(more)
    val list =
        if (all.size == 1) all.single()
        else all.dropLast(1).joinToString(", ") + " and " + all.last()
    return "This stops the work in $list on $computer."
}

@Composable
private fun AskToStop(text: String, close: () -> Unit, update: () -> Unit) =
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Update now?") },
        text = { Text(text, Modifier.testTag("server-update-question")) },
        confirmButton = {
            Action("Update now", "server-update-anyway", look = Look.FILLED) {
                close()
                update()
            }
        },
        dismissButton = { Action("Cancel", "server-update-keep", onClick = close) },
    )

@Composable
internal fun UpdateSection(
    machine: Machine,
    modifier: Modifier = Modifier,
    align: Alignment.Horizontal = Alignment.Start,
    look: Look = Look.TONAL,
    words: String? = machine.updateWords(),
) {
    val stage = machine.updateStage()
    if (stage == UpdateStage.None) return
    Column(
        modifier.testTag("server-update-section"),
        Arrangement.spacedBy(4.dp),
        align,
    ) {
        if (words != null)
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (stage is UpdateStage.Updating)
                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                Text(
                    words,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    textAlign =
                        if (align == Alignment.CenterHorizontally) TextAlign.Center else null,
                )
            }
        UpdateDetails(machine)
        if (stage is UpdateStage.Failed)
            Text(stage.problem, color = MaterialTheme.colorScheme.error)
        UpdateButton(machine, look)
    }
}

/**
 * Stands where a page can only say that the server is too old for it: the update itself, or nothing
 * while this app has no newer server. [updated] is called once the new server answers.
 */
@Composable
internal fun UpdateHere(
    find: (Machine) -> Boolean,
    modifier: Modifier = Modifier,
    align: Alignment.Horizontal = Alignment.Start,
    updated: () -> Unit = {},
) {
    val machine = LocalServers.current.find(find) ?: return
    val stage = machine.updateStage()
    var older by remember(machine.updates) { mutableStateOf(false) }
    LaunchedEffect(stage == UpdateStage.None) {
        if (stage != UpdateStage.None) older = true else if (older) updated()
    }
    UpdateSection(
        machine,
        modifier,
        align,
        words = machine.updateWords().takeUnless { stage is UpdateStage.Older },
    )
}

@Composable
internal fun UpdateHere(
    sessions: MachineSessions,
    modifier: Modifier = Modifier,
    align: Alignment.Horizontal = Alignment.Start,
    updated: () -> Unit = {},
) = UpdateHere({ it.sessions === sessions }, modifier, align, updated)

@Composable
internal fun NeedsNewerServer(
    icon: ImageVector,
    text: String,
    modifier: Modifier = Modifier,
    find: (Machine) -> Boolean,
) =
    Column(
        modifier.fillMaxWidth(),
        Arrangement.Center,
        Alignment.CenterHorizontally,
    ) {
        Quiet(icon, text)
        UpdateHere(find, Modifier.padding(horizontal = 32.dp), Alignment.CenterHorizontally)
    }

@Composable
internal fun UpdateAll(machines: List<Machine>, inReport: Boolean = false) {
    val older = machines.filter { machine ->
        key(machine.entry.id) { machine.updateStage() }
            .let {
                it is UpdateStage.Older && !it.asks ||
                    !inReport && it is UpdateStage.Failed && !it.asks
            }
    }
    if (inReport)
        for (machine in machines) {
            if (older.size >= 2 && machine in older) continue
            key(machine.entry.id) { UpdateHere({ it.entry.id == machine.entry.id }) }
        }
    if (older.size < 2) {
        if (!inReport && machines.size >= 2) Spacer(Modifier.height(touchTarget + 20.dp))
        return
    }
    val label =
        if (inReport && older.size != machines.size) "Update ${older.size} servers"
        else "Update all"
    if (inReport) {
        UpdateTogether(older, label)
        return
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            "${older.size} older servers",
            Modifier.weight(1f),
            style = MaterialTheme.typography.bodyMedium,
        )
        UpdateTogether(older, label)
    }
}

@Composable
private fun UpdateTogether(older: List<Machine>, label: String) {
    Action(label, "server-update-all", look = Look.FILLED) {
        older.forEach { it.updates.update() }
    }
}
