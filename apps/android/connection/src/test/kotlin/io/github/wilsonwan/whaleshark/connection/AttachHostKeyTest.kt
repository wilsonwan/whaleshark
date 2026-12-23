package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyChanged
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyUnknown
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class AttachHostKeyTest(private val path: OpeningPath) {
    companion object {
        @JvmStatic @Parameterized.Parameters(name = "{0}") fun paths() = OpeningPath.entries
    }

    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val server = TestSshServer()

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
    }

    @After
    fun stop() {
        phone.close()
        server.close()
    }

    private fun stored(address: Address = server.address) =
        phone.knownHosts.find("machine-1", address)

    private fun assertNothingSentAfterTheKey(server: TestSshServer) {
        server.awaitNoSessions()
        assertEquals(0, server.authCalls.get())
        assertEquals(0, server.keysEstablished.get())
        assertEquals(emptyList<String>(), server.channelRequests)
    }

    @Test
    fun thePersonIsAskedOnceAndTheTrustedKeyIsStored() =
        runBlocking<Unit> {
            phone.prompts.onHostKey = {
                server.awaitNoSessions()
                true
            }
            repeat(2) { assertNull(path.open(phone, server.address, person = true)) }
            val question =
                HostKeyQuestion(
                    "machine-1",
                    "Workbench",
                    server.address,
                    server.hostKey.type,
                    server.hostKey.fingerprint,
                )
            assertEquals(listOf(question), phone.prompts.hostKeyQuestions)
            assertEquals(server.hostKey, stored())
        }

    @Test
    fun aPersonWhoCancelsStoresNothing() =
        runBlocking<Unit> {
            phone.prompts.onHostKey = { false }
            assertEquals(
                AttachResult.NeedsPerson(HostKeyUnknown(server.address)),
                path.open(phone, server.address, person = true),
            )
            assertNull(stored())
            assertNothingSentAfterTheKey(server)
        }

    @Test
    fun anUnansweredQuestionEndsTheAttempt() =
        runBlocking<Unit> {
            phone.prompts.onHostKey = { awaitCancellation() }
            assertEquals(
                AttachResult.NeedsPerson(HostKeyUnknown(server.address)),
                path.open(
                    phone,
                    server.address,
                    person = true,
                    AttachLimits(hostKeyAnswer = 50.milliseconds),
                ),
            )
            assertNull(stored())
        }

    @Test
    fun aBackgroundAttemptNeverAsksAboutAnUnknownKey() =
        runBlocking<Unit> {
            assertEquals(
                AttachResult.NeedsPerson(HostKeyUnknown(server.address)),
                path.open(phone, server.address),
            )
            phone.prompts.askedNothing()
            assertNull(stored())
            assertNothingSentAfterTheKey(server)
        }

    @Test
    fun aPinnedKeyConnectsWithNoQuestionInBothKindsOfAttempt() =
        runBlocking<Unit> {
            phone.pin(server)
            for (person in listOf(false, true)) {
                assertNull(path.open(phone, server.address, person))
            }
            phone.prompts.askedNothing()
        }

    @Test
    fun aChangedKeyIsRefusedBeforeAnySignInInBothKindsOfAttempt() =
        runBlocking<Unit> {
            val old = hostKeyOf(ed25519Pair())
            phone.knownHosts.trust("machine-1", server.address, old)
            for (person in listOf(false, true)) {
                assertEquals(
                    AttachResult.NeedsPerson(
                        HostKeyChanged(server.address, old.fingerprint, server.hostKey.fingerprint)
                    ),
                    path.open(phone, server.address, person),
                )
            }
            assertEquals(old, stored())
            phone.prompts.askedNothing()
            assertEquals(2, server.sessionsOpened.get())
            assertNothingSentAfterTheKey(server)
        }

    @Test
    fun afterForgettingTheNextPersonAttemptAsksAgain() =
        runBlocking<Unit> {
            phone.knownHosts.trust("machine-1", server.address, hostKeyOf(ed25519Pair()))
            phone.knownHosts.forget("machine-1", server.address)
            phone.prompts.onHostKey = { true }
            assertNull(path.open(phone, server.address, person = true))
            assertEquals(1, phone.prompts.hostKeyQuestions.size)
            assertEquals(server.hostKey, stored())
        }

    @Test
    fun aPinSavedWhileThePersonDecidesIsKept() =
        runBlocking<Unit> {
            val saved = hostKeyOf(ed25519Pair())
            phone.prompts.onHostKey = {
                phone.knownHosts.trust("machine-1", server.address, saved)
                true
            }
            assertEquals(
                AttachResult.NeedsPerson(
                    HostKeyChanged(server.address, saved.fingerprint, server.hostKey.fingerprint)
                ),
                path.open(phone, server.address, person = true),
            )
            assertEquals(saved, stored())
            assertNothingSentAfterTheKey(server)
        }

    @Test
    fun theOfferedKeySavedWhileThePersonDecidesConnects() =
        runBlocking<Unit> {
            phone.prompts.onHostKey = {
                phone.pin(server)
                true
            }
            assertNull(path.open(phone, server.address, person = true))
            assertEquals(server.hostKey, stored())
        }

    private suspend fun trustThenMeet(other: TestSshServer, result: (Address) -> AttachResult) {
        LoopbackRelay(server.address).use { relay ->
            phone.prompts.onHostKey = {
                relay.target = other.address
                true
            }
            assertEquals(result(relay.address), path.open(phone, relay.address, person = true))
            assertEquals(1, phone.prompts.hostKeyQuestions.size)
            assertNothingSentAfterTheKey(other)
        }
    }

    @Test
    fun anotherKeyOnTheConnectionAfterTrustingIsRefused() =
        runBlocking<Unit> {
            TestSshServer().use { other ->
                trustThenMeet(other) { address ->
                    AttachResult.NeedsPerson(
                        HostKeyChanged(
                            address,
                            server.hostKey.fingerprint,
                            other.hostKey.fingerprint,
                        )
                    )
                }
            }
        }

    private fun noLongerOffers(type: String) =
        AttachResult.Failed(
            "Workbench no longer offers the kind of host key this phone knows ($type)."
        )

    @Test
    fun theConnectionAfterTrustingAsksOnlyForTheTrustedType() =
        runBlocking<Unit> {
            TestSshServer(hostKeys = listOf(ecdsaPair())).use { other ->
                trustThenMeet(other) { noLongerOffers("ssh-ed25519") }
            }
        }

    @Test
    fun aKnownKeyIsUsedWhenTheServerPrefersAnotherOfItsKeys() =
        runBlocking<Unit> {
            val preferred = ed25519Pair()
            val auth = ServerAuth(publicKeys = listOf(phone.keys.getOrMake().blob))
            for (known in listOf(ecdsaPair(), rsaPair())) {
                TestSshServer(hostKeys = listOf(preferred, known), auth = auth).use { both ->
                    phone.knownHosts.trust("machine-1", both.address, hostKeyOf(known))
                    for (person in listOf(false, true)) {
                        assertNull(path.open(phone, both.address, person))
                    }
                    phone.prompts.askedNothing()
                }
            }
        }

    @Test
    fun aServerWithoutTheKnownKeyTypeFailsBeforeAnySignIn() =
        runBlocking<Unit> {
            for (known in listOf(ecdsaPair(), rsaPair())) {
                phone.knownHosts.trust("machine-1", server.address, hostKeyOf(known))
                for (person in listOf(false, true)) {
                    assertEquals(
                        noLongerOffers(hostKeyOf(known).type),
                        path.open(phone, server.address, person),
                    )
                }
                assertEquals(hostKeyOf(known), stored())
            }
            phone.prompts.askedNothing()
            assertNothingSentAfterTheKey(server)
        }

    @Test
    fun aLogLineNamesTheAppTheConnectionAndTheAddress() =
        runBlocking<Unit> {
            path.open(phone, server.address)
            assertTrue(phone.log.lines().isNotEmpty())
            for (line in phone.log.lines()) {
                assertTrue(
                    line,
                    line.startsWith("whaleshark-android 9.8.7 Workbench ${server.address}: "),
                )
            }
        }
}
