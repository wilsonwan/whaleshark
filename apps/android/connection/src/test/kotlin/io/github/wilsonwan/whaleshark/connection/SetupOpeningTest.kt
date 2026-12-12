package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SetupOpeningTest {
    @get:Rule val temporary = TemporaryFolder()
    private lateinit var phone: AttachFixture
    private val routes = List(4) { Address("box.ts.net", 22 + it) }
    private val key = HostKey("test", byteArrayOf(42))
    private val tried = mutableListOf<Address>()
    private val entry = MachineEntry("box", "Box", "me", routes)

    @Before
    fun start() {
        phone = AttachFixture(temporary)
        for (address in routes) phone.knownHosts.trust(entry.id, address, key)
    }

    @After fun stop() = phone.close()

    private fun machine(client: SshClient): MachineConnection {
        val tracking = SshClient { address, type, trusts ->
            tried.add(address)
            assertEquals(key.type, type)
            client.connect(address, type, trusts)
        }
        return MachineConnection(entry, phone.parts(client = tracking), phone.scope)
    }

    @Test
    fun theLastUnreachableRouteKeepsItsKindAndTailnetHint() = runTest {
        val machine = machine { address, _, _ ->
            SshConnectResult.Unreachable(
                if (address == routes.last()) UnreachableKind.TimeOut else UnreachableKind.Dns
            )
        }
        val result = machine.withSetup(false) {} as SetupResult.Failed
        assertEquals(routes, tried)
        assertEquals(
            AttachResult.Unreachable(routes.last(), UnreachableKind.TimeOut),
            result.failure,
        )
        assertEquals(
            "box.ts.net:25 did not answer in time. Tailscale looks off on this phone.",
            result.unreachableMessage,
        )
        assertNull(machine.currentAttach)
    }

    @Test
    fun signInStopsTheSearchAndTheFirstMismatchTakesPrecedence() = runTest {
        val other = HostKey("test", byteArrayOf(43))
        var mismatches = true
        val machine = machine { address, _, trusts ->
            if (mismatches && address != routes[2]) {
                assertFalse(trusts(other))
                SshConnectResult.HostKeyRefused
            } else {
                assertTrue(trusts(key))
                SshConnectResult.Connected(
                    object : SshConnection by FakeSshLink(ScriptedServer()) {
                        override suspend fun signIn(user: String, handler: SignInHandler) =
                            SignInResult.Rejected
                    }
                )
            }
        }
        val changed =
            NeedsPersonReason.HostKeyChanged(routes.first(), key.fingerprint, other.fingerprint)
        assertEquals(
            AttachResult.NeedsPerson(changed),
            (machine.withSetup(false) {} as SetupResult.Failed).failure,
        )
        assertEquals(routes.take(3), tried)
        tried.clear()
        mismatches = false
        assertEquals(
            AttachResult.NeedsPerson(NeedsPersonReason.AuthRejected),
            (machine.withSetup(false) {} as SetupResult.Failed).failure,
        )
        assertEquals(listOf(routes.first()), tried)
        phone.prompts.askedNothing()
    }

    @Test
    fun aRequiredTargetNeverFollowsAChangedPeerOrAnotherRoute() = runTest {
        val other = HostKey("test", byteArrayOf(43))
        var offered = key
        val machine = machine { _, _, trusts ->
            if (trusts(offered)) SshConnectResult.Connected(FakeSshLink(ScriptedServer()))
            else SshConnectResult.HostKeyRefused
        }
        val target = (machine.withSetup(false) { it.target } as SetupResult.Completed).value
        offered = other
        val changed =
            NeedsPersonReason.HostKeyChanged(routes.first(), key.fingerprint, other.fingerprint)
        assertEquals(SetupResult.TargetLost(changed), machine.withSetup(true, target) {})
        assertEquals(listOf(routes.first(), routes.first()), tried)
        phone.prompts.askedNothing()
    }

    @Test
    fun lateConnectCannotSignInOrStartACommand() = runTest {
        val started = CompletableDeferred<Unit>()
        val late = FakeSshLink(ScriptedServer())
        val machine = machine { address, _, trusts ->
            if (address == routes.first()) {
                started.complete(Unit)
                withContext(NonCancellable) { delay(15001.milliseconds) }
                assertTrue(trusts(key))
                SshConnectResult.Connected(late)
            } else SshConnectResult.Unreachable(UnreachableKind.TimeOut)
        }
        val result = async { machine.withSetup(false) { error("late") } }
        started.await()
        delay(14999.milliseconds)
        assertFalse(result.isCompleted)
        assertTrue(result.await() is SetupResult.Failed)
        assertEquals(1, late.closed)
        assertEquals(routes, tried)
    }

    @Test
    fun unverifiedConnectionsAndTransportExceptionsHaveBoundedFailures() = runTest {
        val unverified = FakeSshLink(ScriptedServer())
        val machine = machine { _, _, _ ->
            if (tried.size == 1) SshConnectResult.Connected(unverified)
            else throw IOException("peer controlled secret")
        }
        repeat(2) {
            val result = machine.withSetup(true) { error("unverified") } as SetupResult.Failed
            assertEquals(
                AttachResult.Failed("The SSH connection to box.ts.net:22 failed."),
                result.failure,
            )
        }
        assertFalse(phone.log.text().contains("secret"))
        assertEquals(1, unverified.closed)
        assertEquals(listOf(routes.first(), routes.first()), tried)
    }
}
