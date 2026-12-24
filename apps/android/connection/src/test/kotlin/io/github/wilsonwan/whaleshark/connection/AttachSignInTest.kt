package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.AuthRejected
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.KeyNotKnown
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.KeyUnreadable
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.SignInNeeded
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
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

private const val LINK = "https://login.tailscale.com/a/1b2c3d"

@RunWith(Parameterized::class)
class AttachSignInTest(private val path: OpeningPath) {
    companion object {
        @JvmStatic @Parameterized.Parameters(name = "{0}") fun paths() = OpeningPath.entries
    }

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

    private fun server(auth: ServerAuth) =
        TestSshServer(auth = auth).also {
            servers.add(it)
            phone.pin(it)
        }

    private suspend fun attach(
        auth: ServerAuth,
        person: Boolean = false,
        limits: AttachLimits = AttachLimits(),
    ): AttachResult.Failure? {
        val server = server(auth)
        val result = path.open(phone, server.address, person, limits)
        server.awaitNoSessions()
        assertEquals(setOf("me"), server.users)
        return result
    }

    private fun keyboard(vararg prompts: String, answers: List<String> = prompts.map { "yes" }) =
        Keyboard(prompts = prompts.map { it to false }, answers = answers)

    @Test
    fun noneAndThePhoneKeySignInInBothKindsOfAttempt() =
        runBlocking<Unit> {
            val key = phone.keys.getOrMake()
            for (person in listOf(false, true)) {
                assertNull(attach(ServerAuth(none = true), person))
                assertNull(attach(ServerAuth(publicKeys = listOf(key.blob)), person))
            }
            phone.prompts.askedNothing()
        }

    @Test
    fun aKeyTheServerDoesNotKnowIsRejectedInBothKindsOfAttempt() =
        runBlocking<Unit> {
            for (person in listOf(false, true)) {
                assertEquals(AttachResult.NeedsPerson(KeyNotKnown), attach(ServerAuth(), person))
            }
            phone.prompts.askedNothing()
        }

    @Test
    fun anUnreadablePhoneKeyStopsTheAttemptAndIsNotOverwritten() =
        runBlocking<Unit> {
            phone.keys.getOrMake()
            val sealed = phone.keysFolder.resolve("phone-key.sealed")
            val damaged = sealed.readBytes().also { it[20] = (it[20] + 1).toByte() }
            sealed.writeBytes(damaged)
            assertEquals(AttachResult.NeedsPerson(KeyUnreadable), attach(ServerAuth()))
            assertArrayEquals(damaged, sealed.readBytes())
        }

    @Test
    fun aQuestionReachesThePersonAndItsAnswerNeverReachesTheLog() =
        runBlocking<Unit> {
            val auth =
                ServerAuth(
                    keyboard =
                        Keyboard(
                            "Two steps",
                            "Look at your token",
                            listOf("Pin:" to false, "Code:" to true),
                            listOf("pin-9911", "code-2277"),
                        )
                )
            phone.prompts.onQuestion = { if (it.echo) "code-2277" else "pin-9911" }
            assertNull(attach(auth, person = true))
            val start = "Two steps\nLook at your token\n"
            assertEquals(
                listOf(
                    SignInQuestion("Workbench", "${start}Pin:", false, null),
                    SignInQuestion("Workbench", "${start}Code:", true, null),
                ),
                phone.prompts.questions,
            )
            assertTrue(
                phone.log
                    .text()
                    .contains(if (path == OpeningPath.Attach) "attached" else "signed in")
            )
            for (secret in listOf("pin-9911", "code-2277", "Two steps", "token", "Pin:")) {
                assertFalse(phone.log.text(), phone.log.text().contains(secret))
            }
        }

    @Test
    fun aPasswordIsAskedForWithoutEcho() =
        runBlocking<Unit> {
            phone.prompts.onQuestion = { "hunter-22" }
            assertNull(attach(ServerAuth(password = "hunter-22"), person = true))
            assertEquals(
                listOf(SignInQuestion("Workbench", "Password for me@127.0.0.1", false, null)),
                phone.prompts.questions,
            )
            assertFalse(phone.log.text().contains("hunter-22"))
        }

    @Test
    fun aWrongAnswerIsRejected() =
        runBlocking<Unit> {
            phone.prompts.onQuestion = { "no" }
            assertEquals(
                AttachResult.NeedsPerson(AuthRejected),
                attach(ServerAuth(keyboard = keyboard("Pin:")), person = true),
            )
        }

    @Test
    fun aBackgroundAttemptThatNeedsAnAnswerStopsWithoutAsking() =
        runBlocking<Unit> {
            for (auth in
                listOf(
                    ServerAuth(keyboard = keyboard("Pin:")),
                    ServerAuth(password = "hunter-22"),
                )) {
                assertEquals(AttachResult.NeedsPerson(SignInNeeded), attach(auth))
            }
            phone.prompts.askedNothing()
            assertEquals(emptyList<List<String>>(), servers.flatMap { it.keyboardAnswers })
        }

    @Test
    fun aPasswordIsTriedAfterKeyboardInteractiveFails() =
        runBlocking<Unit> {
            val both =
                ServerAuth(
                    keyboard = keyboard("Pin:", answers = listOf("never")),
                    password = "hunter-22",
                )
            phone.prompts.onQuestion = { "hunter-22" }
            assertNull(attach(both, person = true))
            assertEquals(
                listOf("Pin:", "Password for me@127.0.0.1"),
                phone.prompts.questions.map { it.text },
            )
        }

    @Test
    fun aCancelledOrUnansweredQuestionNeedsThePerson() =
        runBlocking<Unit> {
            phone.prompts.onQuestion = { null }
            val auth = ServerAuth(keyboard = keyboard("Pin:"))
            assertEquals(AttachResult.NeedsPerson(SignInNeeded), attach(auth, person = true))
            phone.prompts.onQuestion = { awaitCancellation() }
            assertEquals(
                AttachResult.NeedsPerson(SignInNeeded),
                attach(auth, person = true, AttachLimits(signInAnswer = 50.milliseconds)),
            )
        }

    @Test
    fun eightQuestionsAreAskedAndTheNinthEndsTheAttempt() =
        runBlocking<Unit> {
            phone.prompts.onQuestion = { "yes" }
            val eight = keyboard(*Array(8) { "Question $it" })
            assertNull(attach(ServerAuth(keyboard = eight), person = true))
            assertEquals(8, phone.prompts.questions.size)

            phone.prompts.questions.clear()
            val refused =
                ServerAuth(keyboard = eight.copy(answers = listOf("never")), password = "yes")
            val tooMany = AttachResult.Failed("Workbench asked more than 8 sign-in questions.")
            assertEquals(tooMany, attach(refused, person = true))
            assertEquals(8, phone.prompts.questions.size)

            phone.prompts.questions.clear()
            val nine = keyboard(*Array(9) { "Question $it" })
            assertEquals(tooMany, attach(ServerAuth(keyboard = nine), person = true))
            assertEquals(0, phone.prompts.questions.size)
        }

    @Test
    fun onlyATailscaleAddressIsPassedAsALink() =
        runBlocking<Unit> {
            phone.prompts.onQuestion = { "yes" }
            val other = "https://login.example.com/a/1b2c3d"
            val auth = ServerAuth(keyboard = keyboard("Visit $LINK now", "Visit $other now"))
            assertNull(attach(auth, person = true))
            assertEquals(listOf(LINK, null), phone.prompts.questions.map { it.link })
            assertEquals("Visit $other now", phone.prompts.questions[1].text)
        }

    @Test
    fun theServersTextIsCutAndItsControlCharactersReplaced() =
        runBlocking<Unit> {
            phone.prompts.onQuestion = { "yes" }
            attach(ServerAuth(keyboard = keyboard("\u001b[31m" + "x".repeat(3000))), person = true)
            assertEquals("?[31m" + "x".repeat(1019), phone.prompts.questions.single().text)
        }

    @Test
    fun bannersReachThePersonAtMostEightTimes() =
        runBlocking<Unit> {
            phone.prompts.onNotice = {}
            val banners = listOf("Sign in at $LINK\n") + List(9) { "Banner $it" }
            assertNull(attach(ServerAuth(none = true, banners = banners), person = true))
            assertEquals(8, phone.prompts.notices.size)
            assertEquals(
                SignInNotice("Workbench", "Sign in at $LINK\n", LINK),
                phone.prompts.notices.first(),
            )
            assertNull(phone.prompts.notices[1].link)
            assertFalse(phone.log.text().contains("Banner"))
            assertFalse(phone.log.text().contains(LINK))
        }

    @Test
    fun aBackgroundAttemptDropsABannerAndStopsAtOneWithASignInLink() =
        runBlocking<Unit> {
            assertNull(attach(ServerAuth(none = true, banners = listOf("Welcome"))))
            assertEquals(
                AttachResult.NeedsPerson(SignInNeeded),
                attach(ServerAuth(none = true, banners = listOf("Sign in at $LINK"))),
            )
            phone.prompts.askedNothing()
        }

    @Test
    fun aServerThatNeverFinishesTheSignInIsGivenUpOn() =
        runBlocking<Unit> {
            val limits =
                AttachLimits(backgroundSignIn = 300.milliseconds, personSignIn = 300.milliseconds)
            val late = AttachResult.Failed("Signing in to Workbench took too long.")
            assertEquals(late, attach(ServerAuth(stallNone = true), limits = limits))
            phone.prompts.onQuestion = { "yes" }
            assertEquals(late, attach(ServerAuth(stallPassword = true), person = true, limits))
            phone.awaitNothingRunning()
        }
}
