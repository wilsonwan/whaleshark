package io.github.wilsonwan.whaleshark.connection

import java.io.File
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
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
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

private const val PASSWORD = "hunter-22"

@RunWith(Parameterized::class)
class LettingPhoneInTest(private val path: OpeningPath) {
    companion object {
        @JvmStatic @Parameterized.Parameters(name = "{0}") fun paths() = OpeningPath.entries
    }

    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private lateinit var home: File
    private val servers = mutableListOf<TestSshServer>()
    private var commands = 0

    private val file
        get() = home.resolve(".ssh/authorized_keys")

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
        home = temporary.newFolder("home")
        phone.prompts.onQuestion = { PASSWORD }
        phone.prompts.onLetIn = { true }
    }

    @After
    fun stop() {
        phone.close()
        servers.forEach { it.close() }
    }

    private fun inFile(blob: ByteArray) =
        file.exists() && file.readText().contains(Base64.getEncoder().encodeToString(blob))

    private fun server(auth: ServerAuth = ServerAuth(password = PASSWORD, takesKey = ::inFile)) =
        TestSshServer(
                auth = auth,
                setup = { command ->
                    commands++
                    realCommand(home, line = "sh -s")(command)
                },
            )
            .also {
                servers.add(it)
                phone.pin(it)
            }

    private suspend fun open(server: TestSshServer, person: Boolean) =
        path.open(phone, server.address, person)

    @Test
    fun afterAPasswordThePhoneIsLetInAndNeedsNoPersonAgain() =
        runBlocking<Unit> {
            val server = server()
            assertNull(open(server, person = true))
            assertEquals(listOf(LetInQuestion("Workbench", "me")), phone.prompts.letInQuestions)
            val key = phone.keys.getOrMake().publicKey
            assertEquals("${phoneLine(phoneLineId(key), key)}\n", file.readText())

            assertNull(open(server, person = false))
            assertNull(open(server, person = true))
            assertEquals(1, phone.prompts.questions.size)
            assertEquals(1, phone.prompts.letInQuestions.size)
            assertEquals(emptyList<SignInNotice>(), phone.prompts.notices)
            assertFalse(phone.log.text().contains(PASSWORD))
            server.awaitNoSessions()
        }

    @Test
    fun theConnectionGoesOnWithThePhonesKeySoTheServerKnowsThePhone() =
        runBlocking<Unit> {
            val server = server()
            server.behaviour =
                scripted(
                    peer = { command ->
                        server.remoteCommands.put(command)
                        echoInput(command)
                    }
                )
            val carrier = phone.carrier(server.address, person = true)
            assertTrue(server.nextRemoteCommand().signedInWithKey)
            assertEquals(2, server.sessionsOpened.get())
            carrier.close()
            server.awaitNoSessions()
        }

    @Test
    fun stoppingWhileTheQuestionIsOpenLeavesNoConnectionBehind() =
        runBlocking<Unit> {
            val server = server()
            val asked = CompletableDeferred<Unit>()
            phone.prompts.onLetIn = {
                asked.complete(Unit)
                awaitCancellation()
            }
            val opening = launch { open(server, person = true) }
            asked.await()
            opening.cancelAndJoin()
            server.awaitNoSessions()
            assertFalse(file.exists())
        }

    @Test
    fun withoutAYesNothingIsWrittenAndTheConnectionGoesOn() =
        runBlocking<Unit> {
            val server = server()
            phone.prompts.onLetIn = { false }
            assertNull(open(server, person = true))
            assertEquals(1, phone.prompts.letInQuestions.size)
            assertEquals(0, commands)
            assertFalse(file.exists())
        }

    @Test
    fun aKeyTheServerDoesNotTakeIsTakenOutOfTheFileAgain() =
        runBlocking<Unit> {
            val server = server(ServerAuth(password = PASSWORD))
            home.resolve(".ssh").mkdir()
            file.writeText("ssh-rsa AAAA me\n")
            phone.prompts.onNotice = {}
            assertNull(open(server, person = true))
            assertEquals("ssh-rsa AAAA me\n", file.readText())
            val notice = phone.prompts.notices.single()
            assertTrue(notice.text, notice.text.contains("did not take this phone's key"))
        }

    @Test
    fun aFileThatShouldNotBeWrittenIsSaidPlainlyWithTheWayByHand() =
        runBlocking<Unit> {
            val server = server()
            home.resolve(".ssh").writeText("")
            phone.prompts.onNotice = {}
            assertNull(open(server, person = true))
            assertEquals(
                "This phone could not be let in on Workbench. ~/.ssh is not a folder. To add " +
                    "its key by hand, open Settings, Phone key.",
                phone.prompts.notices.single().text,
            )
        }

    @Test
    fun aSignInWithoutAPasswordOffersNothing() =
        runBlocking<Unit> {
            val shown = Keyboard(prompts = listOf("Pin:" to true), answers = listOf(PASSWORD))
            assertNull(open(server(ServerAuth(none = true)), person = true))
            assertNull(open(server(ServerAuth(keyboard = shown)), person = true))
            assertEquals(emptyList<LetInQuestion>(), phone.prompts.letInQuestions)
        }

    @Test
    fun aWrongPasswordOffersNothing() =
        runBlocking<Unit> {
            phone.prompts.onQuestion = { "no" }
            assertEquals(
                AttachResult.NeedsPerson(NeedsPersonReason.AuthRejected),
                open(server(), person = true),
            )
            assertEquals(emptyList<LetInQuestion>(), phone.prompts.letInQuestions)
        }

    @Test
    fun aQuestionNobodyAnswersIsANo() =
        runBlocking<Unit> {
            phone.prompts.onLetIn = { awaitCancellation() }
            val limits = AttachLimits(signInAnswer = kotlin.time.Duration.parse("500ms"))
            assertNull(path.open(phone, server().address, person = true, limits))
            assertFalse(file.exists())
        }
}
