package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.flow.first

@Composable
internal fun MoveStatus(
    moving: SessionMoving,
    id: String,
    move: SessionMove?,
    connection: Connected?,
    room: Dp,
    retry: () -> Unit,
) {
    if (
        move is SessionMove.Failed && moving.visible(id, move) == null && moving.failure(id) == null
    )
        return
    val busy = moving.busy(id)
    val failure = moving.failure(id)
    val enabled = connection != null && !busy && moving.supports(connection)
    val words =
        when {
            moving.starting(id) && !move.blocksWriting -> "Starting the move…"
            move is SessionMove.Done -> return
            move.blocksWriting -> move?.statusWords()
            failure?.replyLost == true -> "No reply. Reconnect to check whether the move started."
            failure != null -> "${failure.displayMessage()} The session is still here."
            else -> move?.statusWords()
        } ?: return
    Column(
        Modifier.fillMaxWidth()
            .heightIn(max = room / 2)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        Text(words, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        if (failure != null && move.blocksWriting) Text(failure.displayMessage())
        when (move) {
            is SessionMove.Progress ->
                Action("Stop", "move-stop", enabled = enabled) {
                    if (connection != null) moving.submit(connection, id, SessionMoves.stop(id))
                }
            is SessionMove.Unknown ->
                Action("Use it here again", "move-reclaim", enabled = enabled) {
                    if (connection != null) moving.submit(connection, id, SessionMoves.reclaim(id))
                }
            else ->
                if (!busy)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Action("Try again", "move-retry", enabled = enabled, onClick = retry)
                        IconAction(LineIcons.x, "Dismiss", "move-dismiss") {
                            moving.dismiss(id, move)
                        }
                    }
        }
    }
}

@Composable
internal fun MoveLine(item: ItemContent.SessionMove) {
    val other = item.computer
    val machine = knownComputer(SubagentPlace(other.computer, other.name, item.session))
    val doors = LocalProjectDoors.current
    var pressed by remember { mutableStateOf(false) }
    Column {
        Action(item.moveWords(), "move-line") {
            if (machine?.connected == true && doors != null)
                doors.session(machine.connection, item.session)
            else pressed = true
        }
        if (pressed && machine?.connected != true)
            Text(
                "${other.name.oneLine()} is not connected.",
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
    }
}

@Composable
internal fun FollowMove(
    source: MachineSessions,
    id: String,
    sources: List<HomeSource>,
    visible: Boolean,
    open: (String, String) -> Unit,
) {
    val directory = sources.find { it.sessions === source }?.directory ?: return
    val row = directory.session(id)?.data as? EntityData.Session
    val done = row?.completedMove
    var follow by rememberSaveable { mutableStateOf(row != null && done == null) }
    if (row == null) return
    val destination = done?.let { move ->
        sources.find { it.computer == move.computer.computer && it.connected != null }
    }
    LaunchedEffect(done, destination?.id, visible) {
        if (done == null) follow = true
        else if (follow && visible && destination != null) {
            follow = false
            open(destination.id, done.session)
        }
    }
}

@Composable
internal fun MovedDrafts(sources: List<HomeSource>) {
    for (source in sources) key(source.id) { MoveDraftsFrom(source, sources) }
}

@Composable
private fun MoveDraftsFrom(source: HomeSource, sources: List<HomeSource>) {
    val machine = source.sessions ?: return
    val before = rememberLeftOff { machine.moving.savedChoices() } as List<*>?
    if (before != null) LaunchedEffect(machine) { machine.moving.restoreChoices(before) }
    val drafts = machine.drafts
    val waiting =
        (drafts.waitingSessions(source.id) + machine.comments.waitingSessions(source.id)).distinct()
    if (waiting.isEmpty()) return
    val directory = source.directory
    val connection = source.connected
    val missing = waiting.filter { directory.session(it) == null }
    if (
        connection != null &&
            machine.moving.supports(connection) &&
            directory.cursor != null &&
            missing.isNotEmpty()
    )
        LaunchedEffect(connection, directory.reset, missing) {
            val result =
                machine.actions.get(connection, missing.take(ProtocolLimits.MAX_GET_SESSIONS))
            if (machine.connection === connection && result is SessionResult.Success) {
                val reply = result.value
                machine.link.directory.mergeSessions(
                    reply.epoch,
                    directory.reset,
                    reply.sessions.filter { it.id in missing },
                )
            }
        }
    for (id in waiting) {
        val row = directory.session(id)?.data as? EntityData.Session ?: continue
        val done = row.completedMove ?: continue
        val other = sources.find { it.computer == done.computer.computer } ?: continue
        val from = DraftKey(source.id, id)
        val to = DraftKey(other.id, done.session)
        LaunchedEffect(from, to, connection, other.connected) {
            snapshotFlow { drafts[from] }
                .collect {
                    snapshotFlow { drafts.canMoveText(from, to) }.first { it }
                    val remote = other.sessions
                    val there = other.connected
                    if (
                        remote != null &&
                            connection != null &&
                            there != null &&
                            SESSION_MOVE_PROPOSALS in connection.features &&
                            SESSION_MOVE_PROPOSALS in there.features
                    ) {
                        val comments = machine.comments.on(source.id, id)
                        val extra = comments.map {
                            Excerpt(
                                ExcerptKind.CITED,
                                it.path + ", " + it.place.name,
                                it.place.code,
                                comment = it.text,
                            )
                        }
                        val copies =
                            transferDraftFiles(machine, connection, remote, there, from, to)
                        drafts.moveText(from, to, copies, extra)
                        if (
                            comments.isNotEmpty() &&
                                drafts[to].excerpts.containsAll(extra) &&
                                machine.comments.on(source.id, id) == comments
                        )
                            machine.comments.keep(source.id, id, emptyList())
                        val left = drafts[from].chips
                        if (left.isNotEmpty())
                            drafts.notes[to] =
                                "Open the original session for " +
                                    left.joinToString { it.name } +
                                    "."
                    } else drafts.moveText(from, to)
                }
        }
    }
}

@Composable
internal fun MoveProposalCard(
    machine: MachineSessions,
    row: SessionRow,
    connection: Connected?,
    review: () -> Unit,
) {
    val moving = machine.moving
    val id = row.id
    val proposal = row.session.moveProposal
    val progress = moving.preparing[id]
    val destination = LocalServers.current.find { it.serverId == proposal?.computer }
    val accepted = proposal?.state == "accepted"
    val enabled = connection != null && !moving.busy(id)
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (proposal != null) {
            Text(
                "Move from " +
                    machine.name +
                    " to " +
                    (if (proposal.computer == null) "another computer"
                    else destination?.name ?: proposal.computer)
            )
            Text(proposal.reason)
        }
        if (progress != null) Text(progress)
        else if (accepted)
            Text(
                if (row.session.running) "Approved · Waiting for the answer to finish…"
                else "Move approved"
            )
        Row {
            if (progress == null)
                Action(
                    if (accepted) "Resume" else "Review",
                    "move-review",
                    enabled = enabled,
                    onClick = review,
                )
            Action(
                if (accepted || progress != null) "Cancel" else "Decline",
                "move-decline",
                enabled = enabled || progress != null,
            ) {
                moving.cancel(id)
                if (proposal != null && connection != null)
                    moving.submit(
                        connection,
                        id,
                        SessionMoves.decide(id, proposal.id, if (accepted) "cancel" else "decline"),
                    )
            }
        }
    }
}
