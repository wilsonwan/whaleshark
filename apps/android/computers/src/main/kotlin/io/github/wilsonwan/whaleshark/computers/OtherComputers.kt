package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.ListedKey
import io.github.wilsonwan.whaleshark.saved.ComputerList
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** A connection that the app has. */
class OwnConnection(
    val id: String,
    /** Null while the app does not know which server is behind it. */
    val serverId: String?,
    val server: MachineLink?,
    /** Where it reaches the computer now, and the host key it was shown there. */
    val reached: () -> Pair<Address, HostKey>?,
)

/** The person's computers that this device does not have, and what it takes to get to them. */
class OtherComputers(
    private val list: ComputerList,
    private val entrance: Entrance,
    private val scope: CoroutineScope,
    private val now: () -> Long,
) {
    private val links = FollowedLinks(scope)
    val answering = Answering(links, scope, { list.app }, now)
    private var own = emptyList<OwnConnection>()
    private val anew = mutableSetOf<String>()
    private val told = mutableMapOf<ComputerLink, Address>()
    private var hub = emptyMap<String, ListedComputer>()
    private val others = MutableStateFlow(emptyList<ListedComputer>())
    private val attempt = MutableStateFlow<Connecting?>(null)

    /** Those of the list that no connection of this app leads to, by name. */
    val entries: StateFlow<List<ListedComputer>> = others.asStateFlow()

    /** What the person connects to now. */
    val connecting: StateFlow<Connecting?> = attempt.asStateFlow()

    init {
        links.onChange(::look)
        scope.launch { list.entries.collect { look() } }
    }

    fun update(connections: List<OwnConnection>) {
        own = connections
        anew.retainAll(connections.map { it.id }.toSet())
        links.update(
            connections.mapNotNull { one -> one.server?.let { one.id to it } }.toMap(),
            connections.mapNotNull { one -> one.serverId?.let { one.id to it } }.toMap(),
        )
        look()
    }

    fun fromHub(computers: List<ListedComputer>) {
        val next = computers.associateBy { it.id }
        if (hub == next) return
        hub = next
        look()
    }

    private fun look() {
        val open = links.all()
        told.keys.retainAll(open.toSet())
        for (link in open) {
            val computer = link.computer ?: continue
            list.saw(computer, anew.remove(link.connection))
            list.show(computer.id)
            tellWayIn(link, computer)
        }
        val held = own.mapNotNull { it.serverId }.toSet()
        others.value = list.entries.value.filter { it.id !in held }.map { hub[it.id] ?: it }
    }

    /** Lets the computer list an address that it does not know of itself. */
    private fun tellWayIn(link: ComputerLink, computer: ListedComputer) {
        val (address, key) = own.find { it.id == link.connection }?.reached?.invoke() ?: return
        if (told[link] == address) return
        told[link] = address
        if (computer.addresses.any { it.address == address.host && it.port == address.port }) return
        val encoded = Base64.getEncoder().encodeToString(key.blob)
        val call =
            Computers.reached(address.host, address.port, listOf(ListedKey(key.type, encoded)))
        scope.launch { link.request(call) }
    }

    /** The person connected there by hand, so its computer belongs on the list again. */
    fun connectedByHand(connection: String) {
        anew += connection
    }

    fun hide(id: String) = list.hide(id)

    fun forget(id: String) = list.forget(id)

    /** Starts to connect, in place of an earlier attempt. */
    fun connect(computers: List<ListedComputer>) {
        stop()
        attempt.value =
            Connecting(computers, links, entrance, scope, now) { connection, computer ->
                anew += connection
                list.show(computer.id)
            }
    }

    /** Ends the attempt, and takes back what it asked for. */
    fun stop() {
        attempt.value?.close()
        attempt.value = null
    }
}
