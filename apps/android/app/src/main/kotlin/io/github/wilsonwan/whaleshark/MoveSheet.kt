package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.hub.LinkedPicture
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.delay

internal const val MOVE_LABEL = "Move to another computer…"

internal fun List<Machine>.otherMachines(source: MachineSessions): List<Machine> {
    val here = find { it.entry.id == source.machineId }?.serverId
    return filter { it.entry.id != source.machineId && (here == null || it.serverId != here) }
        .distinctBy { it.computer }
}

private data class MoveDestination(
    val machine: Machine,
    val connection: Connected?,
    val folders: List<Project>,
    val manual: Boolean,
    val clone: String?,
    val obstacle: String?,
    val link: Boolean,
)

@Composable
private fun destination(
    machine: Machine,
    source: String,
    folder: EntityData.Project,
    links: LinkedPicture,
    compareHistory: Boolean,
    proposed: Boolean,
): MoveDestination {
    val connection = machine.state() as? Connected
    val id = machine.serverId
    val directory = machine.directory()
    val projects = directory.projects().filterNot { it.data.withoutFolder }
    val matches = projects.filter { folder.matchesMove(it.data) }
    val manual =
        matches.isEmpty() &&
            compareHistory &&
            connection != null &&
            SESSION_MOVE_HISTORY in connection.features
    val folders = if (manual) projects else matches
    val clone =
        folder.address?.takeIf {
            matches.isEmpty() &&
                addressKey(it) != null &&
                connection != null &&
                SHARED_PROJECTS in connection.features
        }
    val issue = id?.let { links.moveObstacle(source, it) }
    val obstacle =
        when {
            connection == null -> "Not connected"
            id == null || machine.sessions?.moving?.supports(connection) != true ->
                "Update the server"
            issue != null -> issue
            directory.cursor == null -> "Reading folders…"
            proposed && SESSION_MOVE_PROPOSALS !in connection.features ->
                "Update the server to continue automatically"
            folders.isEmpty() && clone == null -> "Folder not found"
            else -> null
        }
    return MoveDestination(
        machine,
        connection,
        folders,
        manual,
        clone,
        obstacle,
        issue != null &&
            obstacle == issue &&
            source !in links.old &&
            id !in links.old &&
            source !in links.looking &&
            id !in links.looking,
    )
}

@Composable
internal fun MoveSheet(row: SessionRow, target: RowTarget?, dismiss: () -> Unit) {
    val machines = LocalServers.current
    if (target == null) {
        Text("Connect to this computer to move the session.")
        return
    }
    val source = target.machine
    val session = row.session
    if (session.move.blocksWriting || session.archivedAt != null) {
        Text(session.move?.statusWords() ?: "The session is archived.")
        return
    }
    val connection = target.connection
    if (!source.moving.supports(connection)) {
        Text("Update the server to move this session.")
        return
    }
    val proposal = session.moveProposal
    val opening = rememberSaveable { proposal?.id.orEmpty() }
    if (opening != proposal?.id.orEmpty()) {
        Text("The move proposal changed. Close this review.")
        return
    }
    val settings = LocalOpenSettings.current
    if (machines.otherMachines(source).isEmpty()) {
        Text("Add another computer before moving this session.")
        Action("Computer settings", "move-settings") {
            dismiss()
            settings("hub-computers")
        }
        Action("Move", "confirm-move", enabled = false) {}
        return
    }
    val here = machines.find { it.sessions === source }
    val id = here?.serverId
    val folder = source.shownDirectory().project(session.project)
    if (id == null || folder == null) {
        Text("Connect to this computer to move the session.")
        return
    }
    val picture = LocalHub.current?.linked?.picture?.collectAsState()?.value ?: LinkedPicture()
    var retry by remember { mutableIntStateOf(0) }
    val holder = rememberSaveableStateHolder()
    val inspection by
        key(
            source,
            connection,
            row.id,
            session.project,
            session.agent,
            session.mode,
            session.model,
            session.thinkingLevel,
            session.fast,
            session.ultracode,
            session.worktree,
            proposal?.id,
            session.running,
            session.request != null,
            session.hold != null,
            session.hasRunningSubagents,
            retry,
        ) {
            produceState<SessionResult<MoveInspection>?>(null) {
                value = source.moving.ask(connection, SessionMoves.inspect(row.id))
            }
        }
    val result = inspection
    val preview = (result as? SessionResult.Success)?.value
    val compareHistory =
        preview is MovePreview &&
            preview.repository != null &&
            SESSION_MOVE_HISTORY in connection.features
    val others =
        machines.otherMachines(source).map {
            key(it.entry.id) {
                destination(it, id, folder, picture, compareHistory, proposal != null)
            }
        }
    val doors = LocalProjectDoors.current
    val previous = source.moving.previous(row.id)
    var picked by rememberSaveable { mutableStateOf(proposal?.computer ?: previous?.computer) }
    val available = others.filter { it.obstacle == null }
    val selected =
        if (picked != null) available.find { it.machine.computer == picked }
        else
            available.find { it.machine.computer == session.move?.computer?.computer }
                ?: available.firstOrNull()
    if (picked == null && selected != null) SideEffect { picked = selected.machine.computer }
    SheetGroup(Modifier.selectableGroup()) {
        for (place in others) {
            val machine = place.machine
            val chosen = place == selected
            SheetRow(
                machine.name,
                "move-to-${machine.entry.id}",
                chooses(
                    chosen,
                    place.obstacle == null &&
                        (proposal?.state != "accepted" || proposal.computer == machine.computer),
                ) {
                    picked = machine.computer
                },
                selected = chosen,
                detail =
                    if (place.obstacle == "Folder not found")
                        "Cloning unavailable. Add the folder manually."
                    else place.obstacle,
            )
            if (place.link)
                Action("Link them", "move-link-${machine.entry.id}") {
                    dismiss()
                    settings("hub-computers")
                }
            else if (place.obstacle == "Folder not found" || place.clone != null)
                Action("Add the folder there", "move-add-${machine.entry.id}") {
                    dismiss()
                    doors?.addFolder?.invoke(machine.entry.id)
                }
        }
    }
    when {
        result == null -> Text("Checking the session…")
        result is SessionResult.Failure -> MoveProblem(result.displayMessage()) { retry++ }
        preview is MoveRefused -> MoveProblem(preview.message) { retry++ }
        preview is MovePreview && selected != null ->
            holder.SaveableStateProvider(selected.machine.computer) {
                MoveOptions(row, target, id, selected, preview, dismiss) { retry++ }
            }
    }
}

@Composable
private fun MoveDetails(title: String, details: String) {
    Column(Modifier.padding(horizontal = rowPadding)) {
        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall)
        Text(
            details,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
private fun MoveProblem(message: String, retry: () -> Unit) {
    FailureLine("$message The session is still here.", "move-retry", retry)
}

@Composable
private fun MoveOptions(
    row: SessionRow,
    target: RowTarget,
    here: String,
    place: MoveDestination,
    preview: MovePreview,
    dismiss: () -> Unit,
    retry: () -> Unit,
) {
    val machine = place.machine
    val there = machine.serverId ?: return
    val remote = machine.sessions ?: return
    val connection = place.connection ?: return
    val previous = target.machine.moving.previous(row.id)?.takeIf { it.computer == there }
    var folder by
        rememberSaveable(place.manual) {
            val onlyMatch = if (place.manual) null else place.folders.singleOrNull()?.id
            mutableStateOf(
                previous?.folder?.takeIf { id -> place.folders.any { it.id == id } } ?: onlyMatch
            )
        }
    val project = place.folders.find { it.id == folder }
    var chooseClone by rememberSaveable { mutableStateOf(place.folders.isEmpty()) }
    val clone = place.clone?.takeIf { project == null && chooseClone }
    if (place.clone != null) {
        SheetRow(
            "Clone " + place.clone + " on " + machine.name,
            "move-clone",
            chooses(clone != null) {
                folder = null
                chooseClone = true
            },
            selected = clone != null,
        )
    }
    if (place.manual && place.folders.isNotEmpty()) Text("We’ll compare Git histories first.")
    if (place.folders.isNotEmpty() && (place.manual || place.folders.size > 1 || project == null)) {
        Text("Choose the folder on ${machine.name}")
        SheetGroup(Modifier.selectableGroup()) {
            for (item in place.folders) SheetRow(
                item.data.path,
                "move-folder-${item.id}",
                chooses(item == project) {
                    folder = item.id
                    chooseClone = false
                },
                selected = item == project,
            )
        }
    }
    if (project == null && clone == null) return
    val proposal = row.session.moveProposal
    val repo = preview.repository
    var include by rememberSaveable { mutableStateOf(previous?.code ?: true) }
    val code = include && repo != null && repo.problem == null
    val estimate = preview.total(code)
    MoveDetails(if (code) "Conversation and code" else "Conversation", preview.summary(code))
    repo?.problem?.let { Text(it) }
    if (repo != null && repo.problem == null)
        SheetGroup {
            SheetRow(
                "Take the code",
                "move-code",
                toggles(code) { include = it },
                trailing = { Switch(code, null) },
            )
        }
    if (repo != null && !code) Text("Code stays here.")
    val draft = target.machine.drafts[DraftKey(target.machine.machineId, row.id)]
    val unsent =
        listOfNotNull(
                "Waiting messages move on hold.".takeIf { (row.session.queue?.count ?: 0) > 0 },
                draft.moveSummary(
                    SESSION_MOVE_PROPOSALS in connection.features &&
                        SESSION_MOVE_PROPOSALS in target.connection.features
                ),
            )
            .joinToString(" ")
    if (unsent.isNotEmpty()) Text(unsent)
    MoveDetails("Staying here", preview.leftBehind(proposal != null))
    if (preview.bytes > MAX_SESSION_MOVE_BYTES) {
        Text("The conversation is too large to move. The limit is 1 GB.")
        return
    }
    if (estimate > MAX_SESSION_MOVE_BYTES)
        Text("The estimate is over 1 GB. The computers will check the actual size before sending.")
    val bytes = preview.bytes
    val agents =
        remote.agents.listed(connection)?.let {
            offeredAgents(it, remote.folderPreferences(project?.data), null)
        }
    val ready = agents.orEmpty().filter { it.state == AgentState.READY }
    var chosen by rememberSaveable { mutableStateOf(previous?.agent) }
    var refused by remember { mutableStateOf<String?>(null) }
    val current = ready.find {
        it.id == row.session.agent && refused == null && (chosen == null || chosen == it.id)
    }
    val agent = current ?: ready.find { it.id == chosen && it.id != refused }
    if (current == null) {
        if (ready.isEmpty()) {
            val blocked =
                agents?.find { it.state == AgentState.SIGNED_OUT }
                    ?: agents?.find { it.id == row.session.agent }
                    ?: agents?.firstOrNull()
            val open = LocalOpenAgent.current
            val failure = remote.agents.current(connection) as? SessionResult.Failure
            when {
                failure != null -> MessageLine(failure.message)
                agents == null -> Text("Checking agents…")
                blocked == null -> Text("Set up an agent on ${machine.name}.")
                else -> {
                    val name = blocked.displayName.marked()
                    val status = blocked.state.status().words.lowercase()
                    Text(
                        when (blocked.state) {
                            AgentState.OUTDATED -> "$name $status"
                            AgentState.UNKNOWN -> blocked.message?.oneLine() ?: "$name · Unknown"
                            else -> "$name is $status"
                        }
                    )
                    if (open != null)
                        Action("Open Agents", "move-open-agent") {
                            dismiss()
                            open(machine.entry.id, blocked.id)
                        }
                }
            }
            Action("Try again", "move-agents") { remote.agents.refresh(connection) }
            return
        }
        Text("Choose a ready agent")
        if (refused != null) MoveProblem("That agent isn’t ready.", retry)
        SheetGroup(Modifier.selectableGroup()) {
            for (item in ready) SheetRow(
                item.displayName,
                "move-agent-${item.id}",
                chooses(item == agent, item.id != refused) { chosen = item.id },
                selected = item == agent,
            )
        }
    }
    if (agent == null) return
    val settings = SESSION_MOVE_SETTINGS in connection.features
    val fast = preview.fast || row.session.fast
    val wanted = row.session.copy(fast = fast).wantedForMove(agent.id, settings)
    if (wanted == null) {
        Text("Choose a permission mode here before moving.")
        return
    }
    val children = if (settings) preview.children else emptyList()
    val moving = target.machine.moving
    if (clone != null) {
        MoveDetails(
            "On " + machine.name,
            listOf(
                    agent.displayName,
                    wanted.model ?: "Default model",
                    wanted.thinkingLevel ?: "Default thinking",
                    wanted.mode.wire.modeName(),
                    "You’ll review any changes after cloning.",
                )
                .joinToString("\n"),
        )
        Action(
            "Clone and move",
            "confirm-move",
            enabled = !moving.busy(row.id) && row.id !in moving.preparing,
            look = Look.FILLED,
        ) {
            moving.prepare(
                MovePreparation(
                    target,
                    remote,
                    connection,
                    here,
                    MoveSelection(there, "", agent.id, code),
                    wanted,
                    children,
                    address = clone,
                )
            )
            dismiss()
        }
        return
    }
    if (project == null) return
    key(connection, here, row.id, project.id, wanted, code, bytes, preview.children, proposal?.id) {
        val offer by
            produceState<SessionResult<MoveOffer>?>(null) {
                val call =
                    SessionMoves.expect(
                        here,
                        row.id,
                        project.id,
                        wanted,
                        code,
                        bytes,
                        children,
                        resume = proposal != null,
                    )
                while (true) {
                    val result = remote.moving.ask(connection, call)
                    value = result
                    val ticket = (result as? SessionResult.Success)?.value as? MoveTicket ?: break
                    val remaining =
                        ticket.expires - System.currentTimeMillis() - connection.clockAhead
                    delay(remaining.coerceAtLeast(30_000L))
                }
            }
        val answer = offer
        val reply = (answer as? SessionResult.Success)?.value
        when {
            answer == null -> Text("Checking ${machine.name}…")
            answer is SessionResult.Failure -> MoveProblem(answer.displayMessage(), retry)
            reply is MoveRefused -> {
                MoveProblem(reply.message, retry)
                val settings = LocalOpenSettings.current
                val doors = LocalProjectDoors.current
                when (reply.reason) {
                    MoveReason.LINK ->
                        Action("Link them", "move-link") {
                            dismiss()
                            settings("hub-computers")
                        }
                    MoveReason.PROJECT ->
                        Action("Add the folder there", "move-add") {
                            dismiss()
                            doors?.addFolder?.invoke(machine.entry.id)
                        }
                    MoveReason.AGENT ->
                        LaunchedEffect(reply) {
                            refused = agent.id
                            chosen = null
                            remote.agents.update(connection)
                        }
                    MoveReason.SPACE ->
                        Text(
                            if (code) "Free space on ${machine.name} or leave the code here."
                            else "Free space on ${machine.name}."
                        )
                    else -> Unit
                }
            }
            reply is MoveTicket -> {
                val actual = reply.chosen
                val accepted = reply.children.associate { it.id to it.choice }
                val childFast =
                    preview.children.any { it.choice.fast && accepted[it.id]?.fast != true }
                val childUltra =
                    preview.children.any {
                        it.choice.ultracode && accepted[it.id]?.ultracode != true
                    }
                if (actual.mode > wanted.mode || actual.agent != wanted.agent) {
                    MoveProblem("The agent or permissions changed.", retry)
                } else {
                    MoveDetails(
                        "On ${machine.name}",
                        listOfNotNull(
                                agent.displayName,
                                actual.model ?: "Default model",
                                actual.thinkingLevel ?: "Default thinking",
                                actual.mode.wire.modeName(),
                                if (SESSION_MOVE_SETTINGS !in target.connection.features)
                                    "Fast mode and Ultracode may turn off, including in child sessions. This computer can’t check them."
                                else null,
                                if (fast && !actual.fast) "Fast mode will be off." else null,
                                if (row.session.ultracode && !actual.ultracode)
                                    "Ultracode will be off."
                                else null,
                                if (childFast) "Some child sessions will lose Fast mode." else null,
                                if (childUltra) "Some child sessions will lose Ultracode."
                                else null,
                            )
                            .joinToString("\n"),
                    )
                    Action(
                        "Move",
                        "confirm-move",
                        Modifier.fillMaxWidth(),
                        enabled = !moving.busy(row.id) && row.id !in moving.preparing,
                        look = Look.FILLED,
                    ) {
                        val directory = target.machine.link.directory.snapshot.value
                        if (
                            remote.connection === connection &&
                                target.machine.connection === target.connection &&
                                directory.cursor?.epoch == target.epoch &&
                                directory.session(row.id)?.data == row.session &&
                                System.currentTimeMillis() + connection.clockAhead < reply.expires
                        ) {
                            if (proposal != null)
                                moving.prepare(
                                    MovePreparation(
                                        target,
                                        remote,
                                        connection,
                                        here,
                                        MoveSelection(there, project.id, agent.id, code),
                                        wanted,
                                        children,
                                        reply,
                                        manual = place.manual,
                                    )
                                )
                            else
                                moving.start(
                                    target.connection,
                                    row.id,
                                    MoveSelection(there, project.id, agent.id, code),
                                    reply,
                                    place.manual,
                                )
                            dismiss()
                        } else retry()
                    }
                }
            }
        }
    }
}
