package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlin.time.TimeSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Reaches the server of a machine through its `attach` command over SSH, one attempt to one address
 * at a time. Carriers it hands out run in [scope] and end when it is cancelled.
 */
class Attacher(
    private val scope: CoroutineScope,
    private val client: SshClient,
    private val keys: PhoneKeys,
    private val knownHosts: KnownHosts,
    private val prompts: PersonPrompts,
    private val log: ConnectionLog,
    private val appVersion: String,
    private val limits: AttachLimits = AttachLimits(),
    private val time: TimeSource = TimeSource.Monotonic,
) {
    private val oneAtATime = Mutex()

    /** Calls [PersonPrompts] only with [person]. Cancelling closes what it opened. */
    suspend fun attachTo(entry: MachineEntry, address: Address, person: Boolean): AttachResult =
        oneAtATime.withLock {
            val attempt = Attempt(entry, address, person)
            attempt.note(if (person) "connecting for the person" else "connecting")
            val result =
                try {
                    attempt.run()
                } catch (_: IOException) {
                    AttachResult.Failed("This phone's stored host keys cannot be read or written.")
                }
            attempt.note(result.classification())
            result
        }

    private inner class Attempt(
        private val entry: MachineEntry,
        private val address: Address,
        private val person: Boolean,
    ) {
        fun note(what: String) {
            log.note(appVersion, entry, address, what)
        }

        suspend fun run(): AttachResult {
            val stored = withContext(Dispatchers.IO) { knownHosts.find(entry.id, address) }
            val opened =
                when (val first = open(stored)) {
                    is Opened.UnknownHostKey -> {
                        if (!trusts(first.offered)) return hostKeyUnknown()
                        note("the person trusted the host key")
                        val known =
                            withContext(Dispatchers.IO) {
                                knownHosts.trustIfUnknown(entry.id, address, first.offered)
                            }
                        if (known == first.offered) open(known)
                        else hostKeyChanged(known, first.offered)
                    }
                    else -> first
                }
            return when (opened) {
                is Opened.UnknownHostKey -> hostKeyUnknown()
                is Opened.Failed -> opened.failure
                is Opened.Connected -> useConnection(opened.connection)
            }
        }

        private suspend fun trusts(offered: HostKey): Boolean {
            if (!person) return false
            val question = HostKeyQuestion(entry.name, address, offered.type, offered.fingerprint)
            return withTimeoutOrNull(limits.hostKeyAnswer) { prompts.trustHostKey(question) } ==
                true
        }

        private fun hostKeyUnknown() =
            AttachResult.NeedsPerson(NeedsPersonReason.HostKeyUnknown(address))

        private suspend fun open(stored: HostKey?): Opened {
            var refused: HostKey? = null
            var result: SshConnectResult? = null
            try {
                withTimeoutOrNull(limits.connect) {
                    result =
                        client.connect(address, stored?.type) { offered ->
                            (offered == stored).also { trusted -> if (!trusted) refused = offered }
                        }
                }
            } catch (e: CancellationException) {
                withContext(NonCancellable) {
                    (result as? SshConnectResult.Connected)?.connection?.close()
                }
                throw e
            }
            return when (val settled = result) {
                null -> Opened.Failed(AttachResult.Unreachable(address, UnreachableKind.TimeOut))
                is SshConnectResult.Connected -> Opened.Connected(settled.connection)
                SshConnectResult.HostKeyRefused -> refusedHostKey(stored, refused)
                is SshConnectResult.Unreachable ->
                    Opened.Failed(AttachResult.Unreachable(address, settled.kind))
                SshConnectResult.NoHostKeyOfType ->
                    failed(
                        "${entry.name} no longer offers the kind of host key this phone knows " +
                            "(${stored?.type})."
                    )
                SshConnectResult.NoCommonAlgorithm ->
                    failed("$address offers no SSH algorithm this app supports.")
                SshConnectResult.Failed -> failed("The SSH connection to $address failed.")
            }
        }

        private fun refusedHostKey(stored: HostKey?, refused: HostKey?): Opened =
            when {
                refused == null -> failed("$address sent a host key this app cannot use.")
                stored == null -> Opened.UnknownHostKey(refused)
                else -> hostKeyChanged(stored, refused)
            }

        private fun hostKeyChanged(stored: HostKey, offered: HostKey) =
            Opened.Failed(
                AttachResult.NeedsPerson(
                    NeedsPersonReason.HostKeyChanged(
                        address,
                        stored.fingerprint,
                        offered.fingerprint,
                    )
                )
            )

        private fun failed(message: String) =
            Opened.Failed(AttachResult.Failed(cutMessage(message)))

        private suspend fun useConnection(connection: SshConnection): AttachResult {
            var carrier: AttachCarrier? = null
            var attached = false
            try {
                SignIn(entry, address, person, keys, prompts, limits).run(connection)?.let {
                    return it
                }
                note("signed in")
                val asked = time.markNow()
                val line =
                    try {
                        withTimeoutOrNull(limits.statusLine) {
                            val command = connection.run(ATTACH_COMMAND)
                            if (command == null) {
                                StatusLine.CommandRefused
                            } else {
                                AttachCarrier(scope, connection, command, entry.name, limits) {
                                        note(it)
                                    }
                                    .also { carrier = it }
                                    .readStatusLine()
                            }
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        return failure("The connection to ${entry.name} was lost.")
                    }
                val started = carrier
                if (started != null && line is StatusLine.Read && line.status == AttachStatus.Ok) {
                    started.start(line.rest)
                    attached = true
                    return AttachResult.Attached(
                        started,
                        timeLeft = limits.statusLine - asked.elapsedNow(),
                    )
                }
                return statusFailure(line)
            } finally {
                if (!attached) {
                    val started = carrier
                    withContext(NonCancellable) {
                        if (started == null) {
                            connection.close()
                        } else {
                            started.close()
                            started.awaitEnd()
                        }
                    }
                }
            }
        }

        private fun statusFailure(line: StatusLine?): AttachResult.Failure =
            when (line) {
                null -> AttachResult.Failed(limits.unansweredMessage(entry.name))
                StatusLine.CommandRefused ->
                    failure("${entry.name} refused to run the server's command.")
                is StatusLine.Read ->
                    when (val status = line.status) {
                        AttachStatus.NotInstalled ->
                            AttachResult.NotInstalled(NotInstalledReason.Missing)
                        AttachStatus.NotRunning -> AttachResult.NotRunning
                        is AttachStatus.Unusable ->
                            failure(
                                "The server on ${entry.name} cannot open its socket" +
                                    "${status.code?.let { " ($it)" }.orEmpty()}."
                            )
                        AttachStatus.Ok,
                        AttachStatus.Unknown ->
                            failure(
                                "${entry.name} answered with a status this app does not know. " +
                                    "Update this app."
                            )
                    }
                is StatusLine.Broken ->
                    when (line.failure) {
                        StatusLineFailure.TooMuchBeforeLine ->
                            failure(
                                "The machine printed more than 64 KiB before the server answered. " +
                                    "Check the login scripts on ${entry.name}."
                            )
                        StatusLineFailure.LineTooLong ->
                            failure(
                                "${entry.name} answered with a status line longer than " +
                                    "$MAX_STATUS_LINE_BYTES bytes."
                            )
                    }
                is StatusLine.Ended ->
                    if (line.exitStatus == OLD_SERVER_EXIT_STATUS) {
                        AttachResult.NotInstalled(NotInstalledReason.Old)
                    } else {
                        failure(
                            line.lastError ?: "${entry.name} ended the command without answering."
                        )
                    }
            }

        private fun failure(message: String) = AttachResult.Failed(cutMessage(message))
    }

    private sealed interface Opened {
        class Connected(val connection: SshConnection) : Opened

        class UnknownHostKey(val offered: HostKey) : Opened

        class Failed(val failure: AttachResult.Failure) : Opened
    }
}

/** A server without the `attach` command fails its start with this status. */
private const val OLD_SERVER_EXIT_STATUS = 2

private fun AttachResult.classification(): String =
    when (this) {
        is AttachResult.Attached -> "attached"
        is AttachResult.NeedsPerson -> "needs the person: ${reason.classification()}"
        is AttachResult.NotInstalled -> "not installed: $reason"
        AttachResult.NotRunning -> "not running"
        is AttachResult.Unreachable -> "unreachable: $kind"
        is AttachResult.Failed -> "failed"
    }

private fun NeedsPersonReason.classification() =
    when (this) {
        is NeedsPersonReason.HostKeyUnknown -> "unknown host key"
        is NeedsPersonReason.HostKeyChanged -> "changed host key"
        NeedsPersonReason.SignInNeeded -> "sign-in needed"
        NeedsPersonReason.AuthRejected -> "sign-in rejected"
        NeedsPersonReason.KeyUnreadable -> "phone key unreadable"
    }
