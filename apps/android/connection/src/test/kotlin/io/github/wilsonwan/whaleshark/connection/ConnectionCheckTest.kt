package io.github.wilsonwan.whaleshark.connection

import java.net.ServerSocket
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ConnectionCheckTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val servers = mutableListOf<TestSshServer>()

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
    }

    @After
    fun stop() {
        phone.close()
        servers.forEach { it.close() }
    }

    private fun server(
        auth: ServerAuth = ServerAuth(none = true),
        behaviour: CommandBehaviour = scripted(),
        pinned: Boolean = true,
    ) =
        TestSshServer(auth = auth, behaviour = behaviour).also {
            servers.add(it)
            if (pinned) phone.pin(it)
        }

    private fun check(address: Address, probe: AddressProbe = SocketProbe) = runBlocking {
        phone.attacher().check(phone.entry(address), address, probe)
    }

    @Test
    fun aWorkingServerPassesEveryStepAndIsLeftClosed() {
        val server = server()
        val result = check(server.address)
        assertNull(result.failed)
        assertEquals(CheckStep.entries.size, result.passed)
        server.awaitNoSessions()
        phone.awaitNothingRunning()
    }

    @Test
    fun aNameThatIsNotFoundStopsAtTheFirstStep() {
        val probe =
            object : AddressProbe {
                override suspend fun find(host: String) = UnreachableKind.Dns

                override suspend fun reach(address: Address) = error("Not reached")
            }
        val result = check(Address("workbench.invalid", 22), probe)
        assertEquals(CheckStep.Find, result.failed)
        assertEquals(0, result.passed)
    }

    @Test
    fun aPortWithNothingListeningIsRefusedAtReach() {
        val port = ServerSocket(0).use { it.localPort }
        val result = check(Address("127.0.0.1", port))
        assertEquals(CheckStep.Reach, result.failed)
        assertEquals(
            UnreachableKind.Refused,
            (result.failure as AttachResult.Unreachable).kind,
        )
    }

    @Test
    fun aHostKeyThePersonDoesNotTrustStopsAtIdentity() {
        val server = server(pinned = false)
        phone.prompts.onHostKey = { false }
        val result = check(server.address)
        assertEquals(CheckStep.Identity, result.failed)
        assertEquals(1, phone.prompts.hostKeyQuestions.size)
    }

    @Test
    fun aRefusedSignInStopsAtSignIn() {
        val server = server(ServerAuth())
        val result = check(server.address)
        assertEquals(CheckStep.SignIn, result.failed)
        server.awaitNoSessions()
    }

    @Test
    fun aComputerWithoutWhalesharkStopsAtInstall() {
        val server = server(behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-installed"))
        val result = check(server.address)
        assertEquals(CheckStep.Install, result.failed)
    }

    @Test
    fun aServerThatIsNotRunningStopsAtTheLastStep() {
        val server = server(behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-running"))
        val result = check(server.address)
        assertEquals(CheckStep.Server, result.failed)
        assertTrue(result.failure is AttachResult.NotRunning)
    }

    @Test
    fun theLogHoldsOnlyClassifications() {
        val server = server(behaviour = scripted(stderr = "secret output".toByteArray()))
        check(server.address)
        val text = phone.log.text()
        assertTrue(text.contains("signed in"))
        assertFalse(text.contains("secret"))
    }
}
