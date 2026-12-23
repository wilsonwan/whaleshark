package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ComputerDoorTest {
    @get:Rule val temporary = TemporaryFolder()
    private lateinit var phone: AttachFixture
    private val servers = mutableListOf<TestSshServer>()
    private val free = Address("127.0.0.1", 1)

    @Before
    fun start() {
        phone = AttachFixture(temporary)
    }

    @After
    fun stop() {
        phone.close()
        servers.forEach { it.awaitNoSessions() }
        servers.forEach { it.close() }
    }

    private fun server(letsIn: Boolean) =
        TestSshServer(
                auth =
                    ServerAuth(
                        publicKeys =
                            if (letsIn) listOf(phone.keys.getOrMake().blob) else emptyList()
                    )
            )
            .also { servers += it }

    private fun knock(vararg pins: Pair<Address, HostKey>) = runBlocking {
        withTimeout(WAIT_SECONDS.seconds) {
            ComputerDoor(SshlibClient(), phone.keys).knock("me", mapOf(*pins))
        }
    }

    @Test
    fun oneAddressThatTakesTheKeyIsEnough() {
        val server = server(letsIn = true)
        val other = server(letsIn = true)
        val result =
            knock(
                free to server.hostKey,
                other.address to server.hostKey,
                server.address to server.hostKey,
            )
        assertEquals(DoorResult.OPEN, result)
        assertEquals(setOf("me"), server.users)
    }

    @Test
    fun aComputerThatDoesNotTakeTheKeyIsClosed() {
        val server = server(letsIn = false)
        assertEquals(
            DoorResult.CLOSED,
            knock(server.address to server.hostKey, free to server.hostKey),
        )
    }

    @Test
    fun anotherHostKeyIsToldAndThePhonesKeyIsNotOffered() {
        val known = server(letsIn = true)
        val other = server(letsIn = true)
        assertEquals(DoorResult.OTHER_KEY, knock(other.address to known.hostKey))
        assertEquals(0, other.authCalls.get())
        assertEquals(DoorResult.UNREACHABLE, knock(free to known.hostKey))
    }

    @Test
    fun anUnreadableKeyIsTold() {
        phone.keys.getOrMake()
        val sealed = checkNotNull(temporary.root.walk().find { it.name == "phone-key.sealed" })
        sealed.writeText("x")
        assertEquals(
            DoorResult.KEY_UNREADABLE,
            knock(free to HostKey("ssh-ed25519", ByteArray(51))),
        )
    }
}
