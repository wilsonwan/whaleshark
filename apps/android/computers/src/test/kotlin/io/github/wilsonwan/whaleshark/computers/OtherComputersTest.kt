package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.Upload
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.saved.SettingsStorage
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A server that says it is [says]. */
private class FakeServer(scope: CoroutineScope, private val says: ListedComputer?) : MachineLink {
    override val state = MutableStateFlow<MachineState>(MachineState.Idle)
    override val directory = DirectoryStore(scope)
    override val events = MutableSharedFlow<Event>()
    val calls = mutableListOf<Pair<String, JsonObject>>()

    fun connect(vararg features: String = arrayOf(Computers.FEATURE)) {
        state.value = MachineState.Connected(AppInfo("server", "1"), features.toList(), emptyList())
    }

    override suspend fun upload(connection: MachineState.Connected, upload: Upload) =
        error("The list needs no upload")

    override suspend fun call(method: String, params: JsonObject): JsonObject {
        calls += method to params
        return when (method) {
            "computers.subscribe" -> description(checkNotNull(says))
            "access.subscribe" -> JsonObject(mapOf("requests" to JsonArray(emptyList())))
            else -> JsonObject(emptyMap())
        }
    }

    fun description(computer: ListedComputer) = JsonObject(mapOf("computer" to computer.json()))

    suspend fun tell(computer: ListedComputer) =
        events.emit(Event(Computers.CHANGED, description(computer)))
}

@OptIn(ExperimentalCoroutinesApi::class)
class OtherComputersTest {
    private val storage =
        object : SettingsStorage {
            override suspend fun load() = emptyMap<String, String>()

            override fun save(key: String, text: String?) = Unit
        }

    private val nobody =
        object : Entrance {
            override suspend fun device() = null

            override suspend fun join(computer: ListedComputer, letIn: Boolean) =
                JoinResult.NoAccess
        }

    private class Phone(val shared: SharedSettings, val others: OtherComputers) {
        val names
            get() = others.entries.value.map { it.name }

        val listed
            get() = shared.computers.entries.value.map { it.name }
    }

    private fun test(body: suspend TestScope.(Phone) -> Unit) =
        runTest(UnconfinedTestDispatcher()) {
            val shared = SharedSettings(storage, backgroundScope).apply { load() }
            body(Phone(shared, OtherComputers(shared.computers, nobody, backgroundScope) { 0 }))
        }

    private fun own(
        server: MachineLink,
        serverId: String?,
        id: String = "m1",
        reached: Address? = null,
    ) =
        OwnConnection(id, serverId, server) {
            reached?.let { it to HostKey("ssh-ed25519", ByteArray(51)) }
        }

    @Test
    fun aConnectedComputerGoesOnTheListAndIsNotAnOther() = test { phone ->
        val server = FakeServer(backgroundScope, kiln)
        phone.others.update(listOf(own(server, kiln.id)))
        assertEquals(emptyList<String>(), phone.listed)
        server.connect()
        assertEquals(listOf("Kiln"), phone.listed)
        assertEquals(emptyList<String>(), phone.names)
        server.tell(kiln.copy(name = "Oven"))
        assertEquals(listOf("Oven"), phone.listed)
        phone.others.update(emptyList())
        assertEquals(listOf("Oven"), phone.names)
    }

    @Test
    fun aComputerCountsOnlyUnderTheIdItsConnectionHas() = test { phone ->
        val server = FakeServer(backgroundScope, kiln).apply { connect() }
        phone.others.update(listOf(own(server, null)))
        assertEquals(emptyList<String>(), phone.listed)
        phone.others.update(listOf(own(server, press.id)))
        assertEquals(emptyList<String>(), phone.listed)
        phone.others.update(listOf(own(server, kiln.id)))
        assertEquals(listOf("Kiln"), phone.listed)
        server.tell(press)
        assertEquals(listOf("Kiln"), phone.listed)
    }

    @Test
    fun oneServerReachedInTwoWaysCountsAtBoth() = test {
        val links = FollowedLinks(backgroundScope)
        val both = listOf("m1", "m2").associateWith { FakeServer(backgroundScope, kiln) }
        links.update(both, both.mapValues { kiln.id })
        both.values.forEach { it.connect() }
        assertEquals(listOf(kiln, kiln), links.all().map { it.computer })
        assertEquals(false, links.hasOld())
    }

    @Test
    fun anOldServerIsOnlyKnownToBeOld() = test {
        val links = FollowedLinks(backgroundScope)
        val server = FakeServer(backgroundScope, null)
        links.update(mapOf("m1" to server), emptyMap())
        server.connect("phones")
        assertTrue(links.hasOld())
        assertEquals(emptyList<ComputerLink>(), links.all())
        assertEquals(emptyList<Any>(), server.calls)
        server.state.value = MachineState.Idle
        assertEquals(false, links.hasOld())
    }

    @Test
    fun theRequestsOfOthersAreHeardAndEndWithTheConnection() = test {
        val links = FollowedLinks(backgroundScope)
        val server = FakeServer(backgroundScope, kiln).apply { connect() }
        links.update(mapOf("m1" to server), mapOf("m1" to kiln.id))
        val heard = mutableListOf<Access.Heard>()
        links.onAsked { _, one -> heard += one }
        val value = Access.random()
        server.events.emit(Event(Access.OFFERED, json("request" to requestId, "value" to value)))
        assertEquals(listOf<Access.Heard>(Access.Heard.Offered(requestId, value)), heard)
        val before = links.all().single()
        server.state.value = MachineState.Idle
        assertEquals(null, before.computer)
        assertEquals(null, before.request(Access.subscribe()))
        assertEquals(emptyList<ComputerLink>(), links.all())
    }

    @Test
    fun aForgottenComputerIsBackOnlyWhenThePersonConnectsToIt() = test { phone ->
        val server = FakeServer(backgroundScope, kiln).apply { connect() }
        phone.others.update(listOf(own(server, kiln.id)))
        phone.others.forget(kiln.id)
        server.tell(kiln.copy(name = "Oven"))
        assertEquals(emptyList<String>(), phone.listed)
        val again = FakeServer(backgroundScope, kiln).apply { connect() }
        phone.others.connectedByHand("m2")
        phone.others.update(listOf(own(again, kiln.id, "m2")))
        assertEquals(listOf("Kiln"), phone.listed)
    }

    @Test
    fun hidingLastsUntilThePhoneIsConnectedThere() = test { phone ->
        phone.shared.computers.saw(kiln)
        phone.shared.computers.saw(lathe)
        phone.others.hide(kiln.id)
        assertEquals(listOf("Lathe"), phone.names)
        val server = FakeServer(backgroundScope, kiln).apply { connect() }
        phone.others.update(listOf(own(server, kiln.id)))
        phone.others.update(emptyList())
        assertEquals(listOf("Kiln", "Lathe"), phone.names)
    }

    @Test
    fun anAddressTheComputerDoesNotKnowOfItselfIsToldOnce() = test { phone ->
        val server = FakeServer(backgroundScope, kiln).apply { connect() }
        fun told() = server.calls.filter { it.first == "computers.reached" }
        phone.others.update(listOf(own(server, kiln.id, reached = Address("192.0.2.2", 22))))
        assertEquals(0, told().size)
        phone.others.update(listOf(own(server, kiln.id, reached = Address("home.example", 2222))))
        server.tell(kiln.copy(name = "Oven"))
        assertEquals(1, told().size)
    }

    @Test
    fun aPhoneThatSharesNothingNeitherShowsTheListNorAddsToIt() = test { phone ->
        phone.shared.computers.saw(kiln)
        phone.shared.shareWithOthers(false)
        assertEquals(emptyList<String>(), phone.names)
        phone.shared.computers.saw(lathe)
        phone.shared.shareWithOthers(true)
        assertEquals(listOf("Kiln"), phone.names)
    }
}
