package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive

internal data class MovePreparation(
    val target: RowTarget,
    val remote: MachineSessions,
    val connection: Connected,
    val here: String,
    val selection: MoveSelection,
    val wanted: MoveChoice,
    val children: List<MoveChild>,
    val ticket: MoveTicket? = null,
    val address: String? = null,
    val manual: Boolean = false,
) {
    private val source = target.machine
    private val original = target.row.session
    private val id = target.row.id
    private val proposal = original.moveProposal

    private fun current(): EntityData.Session? {
        val directory = source.link.directory.snapshot.value
        if (
            source.connection !== target.connection ||
                remote.connection !== connection ||
                directory.cursor?.epoch != target.epoch
        )
            return null
        return directory.session(id)?.data as? EntityData.Session
    }

    private fun approved(row: EntityData.Session): Boolean {
        val offer = row.moveProposal
        return proposal == null ||
            (offer?.id == proposal.id &&
                offer.state == "accepted" &&
                offer.computer == selection.computer)
    }

    private suspend fun folder(status: (String) -> Unit): SessionResult<String> {
        val url = address ?: return SessionResult.Success(selection.folder)
        status("Cloning $url on ${remote.name}…")
        val running =
            remote.clones.known?.find {
                it.state is CloneState.Running && addressKey(it.url) == addressKey(url)
            }
        val job =
            running?.id
                ?: when (
                    val answer =
                        remote.actions.clones(connection, bringProject(BringWay.Address(url)))
                ) {
                    is SessionResult.Failure ->
                        return SessionResult.Failure("Couldn’t add the folder. ${answer.message}")
                    is SessionResult.Success ->
                        when (val result = answer.value) {
                            is Brought.There -> return SessionResult.Success(result.project)
                            is Brought.Cloning -> result.clone
                        }
                }
        while (current()?.let(::approved) == true) {
            when (val step = remote.clones.known?.find { it.id == job }?.state) {
                is CloneState.Done -> return SessionResult.Success(step.project)
                is CloneState.Failed ->
                    return SessionResult.Failure("Cloning failed. ${step.message}")
                CloneState.Cancelled -> return SessionResult.Failure("Cloning was cancelled.")
                is CloneState.Running ->
                    status(
                        "Cloning on ${remote.name} · ${step.phase.wire} ${step.percent?.let { "$it%" }.orEmpty()}"
                    )
                null ->
                    if (remote.clones.lost(job))
                        return SessionResult.Failure(
                            "The clone is no longer listed. Check the destination folder and try again."
                        )
            }
            delay(250)
        }
        return SessionResult.Failure("Review the move again.")
    }

    suspend fun run(status: (String) -> Unit): SessionResult.Failure? {
        val changed =
            SessionResult.Failure("The session or connection changed. Review the move again.")
        val settingsChanged =
            SessionResult.Failure("Destination settings changed. Review the move again.")
        if (current() != original) return changed
        if (proposal?.state == "offered") {
            val decision =
                source.moving.ask(
                    target.connection,
                    SessionMoves.decide(id, proposal.id, "accept", selection.computer),
                )
            if (decision is SessionResult.Failure) return decision
        }
        var row = current() ?: return changed
        while (
            row.running ||
                (proposal != null && row.moveProposal == proposal && proposal.state == "offered")
        ) {
            if (row.moveProposal?.id != proposal?.id) return changed
            status("Waiting for the answer to finish…")
            delay(200)
            row = current() ?: return changed
        }
        if (!approved(row)) return changed
        val project =
            when (val result = folder(status)) {
                is SessionResult.Success -> result.value
                is SessionResult.Failure -> return result
            }
        currentCoroutineContext().ensureActive()
        status("Checking the session and destination…")
        val preview =
            when (val result = source.moving.ask(target.connection, SessionMoves.inspect(id))) {
                is SessionResult.Failure -> return result
                is SessionResult.Success ->
                    when (val value = result.value) {
                        is MovePreview -> value
                        is MoveRefused -> return SessionResult.Failure(value.message)
                    }
            }
        if (
            preview.bytes > MAX_SESSION_MOVE_BYTES ||
                (selection.code &&
                    (preview.repository == null || preview.repository?.problem != null))
        )
            return changed
        val settings = SESSION_MOVE_SETTINGS in connection.features
        val latest = current() ?: return changed
        if (
            !approved(latest) ||
                latest.running ||
                latest.agent != original.agent ||
                latest.project != original.project ||
                latest
                    .copy(fast = latest.fast || preview.fast)
                    .wantedForMove(selection.agent, settings) != wanted
        )
            return changed
        val call =
            SessionMoves.expect(
                here,
                id,
                project,
                wanted,
                selection.code,
                preview.bytes,
                if (settings) preview.children else emptyList(),
                resume = proposal != null,
            )
        val offer =
            when (val result = remote.moving.ask(connection, call)) {
                is SessionResult.Failure -> return result
                is SessionResult.Success ->
                    when (val value = result.value) {
                        is MoveTicket -> value
                        is MoveRefused -> return SessionResult.Failure(value.message)
                    }
            }
        currentCoroutineContext().ensureActive()
        if (
            offer.chosen != (ticket?.chosen ?: wanted) ||
                offer.children != (ticket?.children ?: children) ||
                offer.chosen.mode > wanted.mode ||
                offer.chosen.agent != wanted.agent
        )
            return settingsChanged
        if (
            current() != latest ||
                System.currentTimeMillis() + connection.clockAhead >= offer.expires
        )
            return changed
        source.moving.start(
            target.connection,
            id,
            selection.copy(folder = project),
            offer,
            manual,
            proposal?.id,
        )
        return null
    }
}
