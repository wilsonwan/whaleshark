package io.github.wilsonwan.whaleshark

import android.os.Build
import io.github.wilsonwan.whaleshark.computers.Entrance
import io.github.wilsonwan.whaleshark.computers.JoinResult
import io.github.wilsonwan.whaleshark.computers.OtherComputers
import io.github.wilsonwan.whaleshark.computers.OwnConnection
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.DoorResult
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.KeyUnreadableException
import io.github.wilsonwan.whaleshark.connection.MAX_ADDRESSES
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOpening
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val preferred = listOf("ssh-ed25519", "ecdsa-", "ssh-rsa")

internal fun ListedComputer.keys(): List<HostKey> =
    hostKeys
        .mapNotNull { readHostKey(it.type, it.encoded) }
        .sortedBy { key -> preferred.indexOfFirst { key.type.startsWith(it) } }

internal fun ListedComputer.reachedAt(): List<Address> = addresses.map {
    Address(it.address, it.port)
}

internal fun ListedComputer.fingerprints() = keys().map { it.fingerprint }.toSet()

internal fun ListedComputer.identity(
    server: String? = null,
    expected: Set<String> = emptySet(),
) = Identity(name, MachineIcon.known(icon), server, expected)

internal fun ListedComputer.form(addresses: Collection<Address>) =
    Form(name.takeIf(::validName).orEmpty(), user, addresses.map(::Endpoint))

/** Gets this phone in at a computer of the list, with the phone's own key. */
internal class PhoneEntrance(private val shell: Shell) : Entrance {
    override suspend fun device(): Entrance.Device? =
        withContext(Dispatchers.IO) {
            try {
                val key = shell.keys.getOrMake()
                Entrance.Device(AccessOpening.deviceName(Build.MODEL), Access.key(key.publicKey))
            } catch (_: KeyUnreadableException) {
                null
            }
        }

    override suspend fun join(computer: ListedComputer, letIn: Boolean): JoinResult {
        shell.connectionTo(computer.id)?.let {
            shell.connect(it)
            return JoinResult.Joined(it)
        }
        val keys = computer.keys()
        val known =
            if (letIn) keys
            else {
                val before = withContext(Dispatchers.IO) { shell.knownKeys(computer) }
                keys.filter { it in before }
            }
        val key = known.firstOrNull() ?: return JoinResult.NoAccess
        val (blocked, open) = computer.reachedAt().partition { shell.needsPermission(listOf(it)) }
        val pins = (open + blocked).take(MAX_ADDRESSES).associateWith { key }
        if (letIn) withContext(Dispatchers.IO) { shell.keepKeys(computer, pins) }
        val direct = shell.knock(computer.user, pins - blocked.toSet())
        val result =
            if (
                direct == DoorResult.UNREACHABLE &&
                    open.isNotEmpty() &&
                    shell.hubLeadsTo(computer.id)
            )
                shell.knockThroughHub(computer, pins.entries.first().toPair())
            else direct
        return when (result) {
            DoorResult.OPEN -> shell.takeIn(computer, pins)
            DoorResult.CLOSED,
            DoorResult.KEY_UNREADABLE -> JoinResult.NoAccess
            DoorResult.OTHER_KEY -> JoinResult.OtherKey
            DoorResult.UNREACHABLE ->
                JoinResult.Unreachable(
                    LAN_REFUSED.takeIf { open.isEmpty() && blocked.isNotEmpty() }
                )
        }
    }
}

/** Tells the list which connections this phone has, and which of them the person just made. */
internal fun OtherComputers.follow(scope: CoroutineScope, machines: StateFlow<List<Machine>?>) {
    var before: Set<String>? = null
    scope.launch {
        machines.filterNotNull().collect { all ->
            update(
                all.map { machine ->
                    OwnConnection(machine.entry.id, machine.serverId, machine.sessions?.link) {
                        machine.connection
                            ?.currentAttach
                            ?.takeUnless {
                                (it.state as? MachineState.Connected)?.throughHub == true
                            }
                            ?.target
                            ?.let { it.address to it.key }
                    }
                }
            )
            val now = all.map { it.entry.id }.toSet()
            before?.let { (now - it).forEach(::connectedByHand) }
            before = now
        }
    }
}
