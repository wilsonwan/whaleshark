package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppErrors
import io.github.wilsonwan.whaleshark.protocol.AppStep
import java.io.IOException
import kotlin.time.TimeSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Where SSH to a computer goes. On the one that is [throughHub] nobody is asked about a host key,
 * and a computer that was not reached is [AttachResult.Unreachable] however it failed. Once
 * [awaitHub] returns, the address has only [AttachLimits.connectBeforeHub] to answer.
 *
 * On the one that [isLearned] the server told the address. Only a host key that is known for an
 * address of the connection itself is accepted there, and nobody is asked anything.
 */
internal class Road(
    val client: SshClient,
    val throughHub: Boolean = false,
    val awaitHub: (suspend () -> Unit)? = null,
    val isLearned: Boolean = false,
)

/**
 * Reaches the server of a machine through its `attach` command over SSH. Attempts that may ask the
 * person run one at a time. Carriers it hands out run in [scope] and end when it is cancelled.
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
    private val direct = Road(client)
    @Volatile private var kept: KeptSignIn? = null

    internal fun road(isLearned: Boolean) =
        if (isLearned) Road(client, isLearned = true) else direct

    /** Ends the connection that the person signed in to, if one is still kept. */
    internal suspend fun forgetSignIn() {
        val last = kept ?: return
        kept = null
        withContext(NonCancellable) { last.end() }
    }

    private suspend fun keptFor(
        entry: MachineEntry,
        address: Address,
        required: HostKey?,
        road: Road,
    ): KeptSignIn? {
        if (road.isLearned) return null
        val last = kept?.takeIf { it.address == address && !road.throughHub } ?: return null
        val pin =
            try {
                withContext(Dispatchers.IO) { knownHosts.find(entry.id, address) }
            } catch (_: IOException) {
                null
            }
        if (last.isUsable && pin == last.key && required in listOf(null, pin)) return last
        forgetSignIn()
        return null
    }

    /** Calls [PersonPrompts] only with [person]. Cancelling closes what it opened. */
    suspend fun attachTo(entry: MachineEntry, address: Address, person: Boolean): AttachResult =
        attachVerified(entry, address, person).result

    internal suspend fun attachVerified(
        entry: MachineEntry,
        address: Address,
        person: Boolean,
        name: () -> String = { entry.name },
        road: Road = direct,
        connecting: Connecting? = null,
    ): Attachment =
        if (road.isLearned || !person && kept?.address != address)
            attachBeside(entry, address, name, road, connecting)
        else attachAlone(entry, address, person, name, road, connecting)

    /** Neither asks the person nor uses a [kept] sign-in, so several can run at once. */
    private suspend fun attachBeside(
        entry: MachineEntry,
        address: Address,
        name: () -> String,
        road: Road,
        connecting: Connecting?,
    ): Attachment =
        when (
            val login = signIn(entry, address, person = false, road = road, connecting = connecting)
        ) {
            is Login.Refused -> Attachment(login.failure)
            is Login.Ready -> {
                val attempt = Attempt(entry, address, person = false, road, connecting)
                val result = attempt.attach(login.connection, name)
                attempt.note(result.classification())
                Attachment(result, login.key, login.pinnedAt)
            }
        }

    private suspend fun attachAlone(
        entry: MachineEntry,
        address: Address,
        person: Boolean,
        name: () -> String,
        road: Road,
        connecting: Connecting?,
    ): Attachment = oneAtATime.withLock {
        suspend fun attachOver(connection: SshConnection, signedIn: KeptSignIn?): AttachResult {
            val attempt = Attempt(entry, address, person, road, connecting)
            val result = attempt.attach(connection, name)
            attempt.note(result.classification())
            when (result) {
                is AttachResult.Attached -> {
                    signedIn?.attached()
                    kept = null
                }
                is AttachResult.NotInstalled,
                AttachResult.NotRunning -> Unit
                else -> if (signedIn != null) forgetSignIn()
            }
            return result
        }
        keptFor(entry, address, null, road)?.let { last ->
            val again = attachOver(last.forAttach(), last)
            if (again !is AttachResult.Failed) return@withLock Attachment(again, last.key, address)
        }
        when (val login = signIn(entry, address, person, road = road, connecting = connecting)) {
            is Login.Refused -> Attachment(login.failure)
            is Login.Ready -> {
                val last = login.kept
                val result = attachOver(last?.forAttach() ?: login.connection, last)
                Attachment(result, login.key, login.pinnedAt)
            }
        }
    }

    internal suspend fun signIn(
        entry: MachineEntry,
        address: Address,
        person: Boolean,
        required: HostKey? = null,
        road: Road = direct,
        connecting: Connecting? = null,
    ): Login {
        keptFor(entry, address, required, road)?.let {
            return Login.Ready(it.forSetup(), it.key, address, it)
        }
        val attempt = Attempt(entry, address, person, road, connecting)
        attempt.note(if (person) "connecting for the person" else "connecting")
        val login =
            try {
                attempt.run(required)
            } catch (_: IOException) {
                Login.Refused(hostStoreFailure())
            }
        if (login is Login.Refused) attempt.note(login.failure.classification())
        return login
    }

    private inner class Attempt(
        private val entry: MachineEntry,
        private val address: Address,
        private val person: Boolean,
        private val road: Road,
        private val connecting: Connecting?,
    ) {
        private val lettingIn = LettingPhoneIn(road.client, keys, limits)

        fun note(what: String) {
            val way = if (road.throughHub) "through the hub, " else ""
            log.note(appVersion, entry, address, way + what)
        }

        suspend fun run(required: HostKey?): Login {
            connecting?.enter(AppStep.REACH)
            if (road.isLearned) return runLearned(required)
            val stored = withContext(Dispatchers.IO) { knownHosts.find(entry.id, address) }
            if (required != null && required != stored) {
                return Login.Refused(
                    AttachResult.NeedsPerson(pinMismatch(address, required, stored))
                )
            }
            val opened =
                when (val first = open(listOfNotNull(stored))) {
                    is Opened.UnknownHostKey -> {
                        if (!trusts(first.offered)) return Login.Refused(hostKeyUnknown())
                        note("the person trusted the host key")
                        val known =
                            withContext(Dispatchers.IO) {
                                knownHosts.trustIfUnknown(entry.id, address, first.offered)
                            }
                        if (known == first.offered) open(listOf(known))
                        else hostKeyChanged(known, first.offered)
                    }
                    else -> first
                }
            return signInTo(opened, mapOf())
        }

        private suspend fun runLearned(required: HostKey?): Login {
            val known =
                withContext(Dispatchers.IO) {
                    entry.addresses.mapNotNull { given ->
                        knownHosts.find(entry.id, given)?.let { it to given }
                    }
                }
            val pins = known.filter { (key) -> required in listOf(null, key) }
            if (pins.isEmpty()) return Login.Refused(hostKeyUnknown())
            return signInTo(open(pins.map { it.first }.distinct()), pins.reversed().toMap())
        }

        private suspend fun signInTo(opened: Opened, pinnedAt: Map<HostKey, Address>) =
            when (opened) {
                is Opened.UnknownHostKey -> Login.Refused(hostKeyUnknown())
                is Opened.Failed -> Login.Refused(opened.failure)
                is Opened.Connected -> authenticate(opened, pinnedAt[opened.key] ?: address)
            }

        private suspend fun authenticate(opened: Opened.Connected, pinnedAt: Address): Login {
            connecting?.enter(AppStep.SIGN_IN)
            var withKey: SshConnection? = null
            var stays: SshConnection? = null
            try {
                val signIn = SignIn(entry, address, person, keys, prompts, limits)
                val failure = signIn.run(opened.connection)
                if (failure != null) return Login.Refused(failure)
                note("signed in")
                if (signIn.tookSecret)
                    opened.connection.abortOnCancellation { withKey = offerToLetIn(opened) }
                val ready = withKey ?: opened.connection
                stays = ready
                if (!signIn.askedPerson || withKey != null || road.throughHub)
                    return Login.Ready(ready, opened.key, pinnedAt)
                forgetSignIn()
                val signedIn = KeptSignIn(ready, address, opened.key).also { kept = it }
                return Login.Ready(signedIn.forSetup(), opened.key, pinnedAt, signedIn)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return Login.Refused(failure("Signing in to ${entry.name} failed."))
            } finally {
                for (connection in listOfNotNull(opened.connection, withKey)) if (
                    connection !== stays
                )
                    withContext(NonCancellable) { connection.close() }
            }
        }

        /** A connection that the phone's key opened, when the person let the phone in. */
        private suspend fun offerToLetIn(opened: Opened.Connected): SshConnection? {
            val question = LetInQuestion(entry.name, entry.user)
            val wanted = withTimeoutOrNull(limits.signInAnswer) { prompts.letIn(question) }
            if (wanted != true) return null
            return when (
                val outcome = lettingIn.over(opened.connection, entry, address, opened.key)
            ) {
                is LetInOutcome.In -> {
                    note("let this phone in")
                    outcome.connection
                }
                is LetInOutcome.Not -> {
                    note("could not let this phone in")
                    prompts.notice(
                        SignInNotice(entry.name, serverText(outcome.message), link = null)
                    )
                    null
                }
            }
        }

        private suspend fun trusts(offered: HostKey): Boolean {
            if (!person || road.throughHub) return false
            val question =
                HostKeyQuestion(entry.id, entry.name, address, offered.type, offered.fingerprint)
            return withTimeoutOrNull(limits.hostKeyAnswer) { prompts.trustHostKey(question) } ==
                true
        }

        private fun hostKeyUnknown() =
            AttachResult.NeedsPerson(NeedsPersonReason.HostKeyUnknown(address))

        private suspend fun open(pins: List<HostKey>): Opened {
            val type = pins.map { it.type }.distinct().singleOrNull()
            var exchanged: HostKey? = null
            var result: SshConnectResult? = null
            val settled =
                try {
                    withTimeoutOrNull(
                        if (road.isLearned) limits.connectLearned else limits.connect
                    ) {
                        beforeHub {
                            road.client
                                .connect(address, type) { offered ->
                                    exchanged = offered
                                    offered in pins
                                }
                                .also { result = it }
                        }
                    }
                } catch (e: CancellationException) {
                    closeLate(result)
                    throw e
                } catch (_: Exception) {
                    return broken()
                }
            if (settled == null) closeLate(result)
            return when (settled) {
                null -> Opened.Failed(AttachResult.Unreachable(address, UnreachableKind.TimeOut))
                is SshConnectResult.Connected -> {
                    val key = exchanged
                    if (key == null || key !in pins) {
                        withContext(NonCancellable) { settled.connection.close() }
                        broken()
                    } else Opened.Connected(settled.connection, key)
                }
                SshConnectResult.HostKeyRefused -> refusedHostKey(pins.firstOrNull(), exchanged)
                is SshConnectResult.Unreachable ->
                    Opened.Failed(AttachResult.Unreachable(address, settled.kind))
                SshConnectResult.NoHostKeyOfType ->
                    failed(
                        "${entry.name} no longer offers the kind of host key this phone knows " +
                            "($type)."
                    )
                SshConnectResult.NoCommonAlgorithm ->
                    failed("$address offers no SSH algorithm this app supports.")
                SshConnectResult.Failed -> broken()
            }
        }

        /** Null when [connect] took so long that the hub is tried instead. */
        private suspend fun beforeHub(connect: suspend () -> SshConnectResult): SshConnectResult? {
            val awaitHub = road.awaitHub ?: return connect()
            return coroutineScope {
                val connecting = async { connect() }
                val hub = launch {
                    delay(limits.connectBeforeHub)
                    awaitHub()
                }
                select<SshConnectResult?> {
                        connecting.onAwait { it }
                        hub.onJoin { null }
                    }
                    .also { coroutineContext.cancelChildren() }
            }
        }

        private fun broken() =
            if (road.throughHub)
                Opened.Failed(AttachResult.Unreachable(address, UnreachableKind.Unreachable))
            else failed("The SSH connection to $address failed.")

        private suspend fun closeLate(result: SshConnectResult?) {
            if (result is SshConnectResult.Connected)
                withContext(NonCancellable) { result.connection.close() }
        }

        private fun refusedHostKey(stored: HostKey?, refused: HostKey?): Opened =
            when {
                refused == null -> failed("$address sent a host key this app cannot use.")
                stored == null -> Opened.UnknownHostKey(refused)
                else -> hostKeyChanged(stored, refused)
            }

        private fun hostKeyChanged(stored: HostKey, offered: HostKey) =
            Opened.Failed(AttachResult.NeedsPerson(pinMismatch(address, stored, offered)))

        private fun failed(message: String) =
            Opened.Failed(AttachResult.Failed(cutMessage(message)))

        suspend fun attach(connection: SshConnection, name: () -> String): AttachResult {
            var carrier: AttachCarrier? = null
            var attached = false
            connecting?.enter(AppStep.ATTACH)
            try {
                val asked = time.markNow()
                val line =
                    try {
                        withTimeoutOrNull(limits.statusLine) {
                            val command = connection.run(ATTACH_COMMAND)
                            if (command == null) {
                                StatusLine.CommandRefused
                            } else {
                                AttachCarrier(scope, connection, command, name, limits) {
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
                if (line == null) connecting?.fail(AppErrors.TIMEOUT)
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
                                "The computer printed more than 64 KiB before the server answered. " +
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
                        AttachResult.Failed(
                            cutMessage(
                                line.lastError
                                    ?: "${entry.name} ended the command without answering."
                            ),
                            programExited = line.exitStatus?.let { it in 1..254 } == true,
                        )
                    }
            }

        private fun failure(message: String) = AttachResult.Failed(cutMessage(message))
    }

    private sealed interface Opened {
        class Connected(val connection: SshConnection, val key: HostKey) : Opened

        class UnknownHostKey(val offered: HostKey) : Opened

        class Failed(val failure: AttachResult.Failure) : Opened
    }
}

/** [key] is trusted because it is known for the address [pinnedAt] of the connection. */
internal class Attachment(
    val result: AttachResult,
    val key: HostKey? = null,
    val pinnedAt: Address? = null,
)

internal sealed interface Login {
    /**
     * With [kept], closing [connection] leaves it open for the next step. [key] is trusted because
     * it is known for the address [pinnedAt] of the connection.
     */
    class Ready(
        val connection: SshConnection,
        val key: HostKey,
        val pinnedAt: Address,
        val kept: KeptSignIn? = null,
    ) : Login

    class Refused(val failure: AttachResult.Failure) : Login
}

internal fun hostStoreFailure() =
    AttachResult.Failed("This phone's stored host keys cannot be read or written.")

internal fun pinMismatch(address: Address, expected: HostKey, actual: HostKey?) =
    if (actual == null) NeedsPersonReason.HostKeyUnknown(address)
    else NeedsPersonReason.HostKeyChanged(address, expected.fingerprint, actual.fingerprint)

/** A server without the `attach` command fails its start with this status. */
private const val OLD_SERVER_EXIT_STATUS = 2

internal fun AttachResult.classification(): String =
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
        NeedsPersonReason.KeyNotKnown -> "phone key not known"
        NeedsPersonReason.KeyUnreadable -> "phone key unreadable"
    }
