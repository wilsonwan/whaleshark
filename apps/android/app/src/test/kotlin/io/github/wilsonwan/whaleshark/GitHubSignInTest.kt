package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.ComponentDialog
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowDialog

private const val CODE = "1A2B-3C4D"
private const val PAGE = "https://github.com/login/device"

private fun FakeMachine.signInRun() = forge.example("signIn").getValue("run")

internal suspend fun FakeMachine.signInChange(
    run: JsonElement,
    vararg fields: Pair<String, String>,
) =
    emit(
        Event(
            SIGN_IN_CHANGED,
            buildJsonObject {
                put("run", run)
                putJsonObject("change") { for ((key, value) in fields) put(key, value) }
            },
        )
    )

private suspend fun FakeMachine.gettingTool(percent: Int) =
    emit(
        Event(
            SIGN_IN_CHANGED,
            buildJsonObject {
                put("run", signInRun())
                putJsonObject("change") {
                    put("state", "getting-tool")
                    put("percent", percent)
                }
            },
        )
    )

private suspend fun FakeMachine.code(run: JsonElement = signInRun()) =
    signInChange(run, "state" to "waiting", "code" to CODE, "link" to PAGE)

private suspend fun FakeMachine.signedIn(git: String = "set-up") =
    signInChange(signInRun(), "state" to "signed-in", "login" to "octocat", "git" to git)

internal fun signedOut() = buildJsonObject {
    put("state", "signed-out")
    put("message", "gh is not signed in.")
}

class GitHubSignInTest {
    private lateinit var fake: FakeMachine
    private lateinit var signIn: GitHubSignIn
    private var held = 0

    private suspend fun TestScope.prepare() {
        fake = FakeMachine(backgroundScope)
        fake.features = listOf(GITHUB_SIGN_IN)
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        signIn = machine.gitHub
        signIn.keepOpen = {
            held++
            { held-- }
        }
        testScheduler.runCurrent()
    }

    private fun TestScope.begin() {
        signIn.open()
        signIn.start()
        testScheduler.runCurrent()
    }

    private fun changed(change: SignInChange) = SignInStep.Changed(change)

    @Test
    fun aCodeKeepsTheConnectionOpenUntilGitHubTakesIt() = runTest {
        prepare()
        assertTrue(signIn.offered)
        begin()
        assertEquals(
            buildJsonObject {
                put("forge", "github")
                put("git", true)
            },
            fake.params("forge.signIn").single(),
        )
        assertEquals(SignInStep.Starting, signIn.step)
        assertEquals(1, held)
        fake.code(JsonPrimitive(setupId()))
        testScheduler.runCurrent()
        assertEquals(SignInStep.Starting, signIn.step)
        fake.code()
        testScheduler.runCurrent()
        assertEquals(changed(SignInChange.Waiting(CODE, PAGE)), signIn.step)
        assertEquals(1, held)
        fake.signedIn()
        testScheduler.runCurrent()
        assertEquals(changed(SignInChange.SignedIn("octocat", GitSetUp.SET_UP)), signIn.step)
        assertEquals(0, held)
        assertEquals(1, signIn.succeeded)
        signIn.leave()
        assertNull(signIn.step)
        testScheduler.runCurrent()
        assertTrue(fake.params("forge.signInStop").isEmpty())
    }

    @Test
    fun theMissingToolIsDownloadedBeforeTheCodeAndCanBeStopped() = runTest {
        prepare()
        begin()
        fake.gettingTool(40)
        testScheduler.runCurrent()
        assertEquals(changed(SignInChange.GettingTool(40)), signIn.step)
        assertTrue(signIn.running)
        assertEquals(1, held)
        fake.code()
        testScheduler.runCurrent()
        assertEquals(changed(SignInChange.Waiting(CODE, PAGE)), signIn.step)
        signIn.leave()
        testScheduler.runCurrent()
        begin()
        fake.gettingTool(0)
        testScheduler.runCurrent()
        signIn.back()
        assertNull(signIn.step)
        testScheduler.runCurrent()
        assertEquals(2, fake.params("forge.signInStop").size)
    }

    @Test
    fun aWaitingCodeIsStoppedOnlyAfterAQuestion() = runTest {
        prepare()
        begin()
        fake.code()
        testScheduler.runCurrent()
        signIn.back()
        assertTrue(signIn.confirming)
        assertNotNull(signIn.waiting)
        signIn.leave()
        assertNull(signIn.step)
        testScheduler.runCurrent()
        assertEquals(fake.signInRun(), fake.params("forge.signInStop").single()["run"])
        fake.signInChange(fake.signInRun(), "state" to "stopped")
        testScheduler.runCurrent()
        assertNull(signIn.step)
        assertEquals(0, held)
    }

    @Test
    fun leavingBeforeTheServerAnswersStopsWhatItStarted() = runTest {
        prepare()
        val gate = fake.hold("forge.signIn")
        begin()
        signIn.back()
        assertNull(signIn.step)
        testScheduler.runCurrent()
        assertTrue(fake.params("forge.signInStop").isEmpty())
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("forge.signInStop").size)
        fake.code()
        testScheduler.runCurrent()
        assertNull(signIn.step)
    }

    @Test
    fun aLostConnectionAndARefusalSayWhyAndCanBeTriedAgain() = runTest {
        prepare()
        begin()
        fake.code()
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        assertEquals(SignInStep.Lost, signIn.step)
        assertEquals(0, held)
        fake.connect()
        testScheduler.runCurrent()
        fake.failNext("forge.signIn", "setup_busy", "Another sign-in runs.")
        signIn.start()
        testScheduler.runCurrent()
        val failed = (signIn.step as SignInStep.Changed).change as SignInChange.Failed
        assertTrue(failed.message.contains("Another sign-in runs."))
        assertEquals(0, held)
        signIn.start()
        testScheduler.runCurrent()
        assertEquals(SignInStep.Starting, signIn.step)
    }
}

class GitHubSignInScreenTest : ShellFixture() {
    private suspend fun TestScope.open(
        vararg flags: String = arrayOf(GITHUB_SIGN_IN)
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = flags.toList()
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        return fake
    }

    private fun TestScope.press(name: String) {
        tap(name)
        flush()
    }

    private suspend fun TestScope.gitHubStep(fake: FakeMachine) {
        fake.forge.enqueue("account", signedOut())
        compose.runOnIdle {
            app.start.reopen()
            app.start.step = StartStep.GITHUB
        }
        awaitTag("getting-started")
        flush()
    }

    @Test
    fun aSignInThatGitHubNoLongerTakesIsToldOnThePageOfTheComputer() = runTest {
        val fake = open()
        openSettings("connections")
        fake.forge.enqueue("account", signedOut())
        press("open-m")
        tag("github-expired").assertDoesNotExist()
        press("back")
        fake.forge.enqueue(
            "account",
            JsonObject(signedOut() + ("expired" to JsonPrimitive(true))),
        )
        press("open-m")
        tag("github-expired").assertTextEquals("GitHub needs you to sign in again on office.")
        press("github-expired-sign-in")
        tag("github-start").assertExists()
    }

    @Test
    fun theStepSignsInWithACodeThatSurvivesTheBrowserAndARotation() = runTest {
        val fake = open()
        gitHubStep(fake)
        press("start-github")
        compose
            .onNodeWithText("This also lets Git use your GitHub account on office.")
            .assertExists()
        tag("github-git").assertIsOn().performClick().assertIsOff()
        press("github-start")
        assertEquals(JsonPrimitive(false), fake.params("forge.signIn").single()["git"])
        fake.code()
        flush()
        tag("github-code").assertTextEquals(CODE)
        assertControls()
        press("github-copy")
        val clip = app.getSystemService(ClipboardManager::class.java).primaryClip
        assertEquals(CODE, clip?.getItemAt(0)?.text.toString())
        press("github-open")
        val sent = shadowOf(app).nextStartedActivity
        assertEquals(PAGE, sent.dataString)
        assertTrue(sent.hasCategory(Intent.CATEGORY_BROWSABLE))
        compose.activityRule.scenario.recreate()
        flush()
        tag("github-code").assertTextEquals(CODE)
        compose.runOnUiThread {
            (ShadowDialog.getLatestDialog() as ComponentDialog)
                .onBackPressedDispatcher
                .onBackPressed()
        }
        flush()
        press("github-keep")
        tag("github-code").assertExists()
        fake.signedIn("left-alone")
        flush()
        compose.onAllNodesWithText("Signed in as octocat").onFirst().assertExists()
        press("github-done")
        tag("github-sign-in").assertDoesNotExist()
        tag("start-github").assertDoesNotExist()
        press("start-next")
        tag("start-step-5").assertExists()
    }

    @Test
    fun theDownloadOfTheToolIsShownUntilTheCodeComes() = runTest {
        val fake = open()
        gitHubStep(fake)
        press("start-github")
        press("github-start")
        fake.gettingTool(40)
        flush()
        compose.onNodeWithText("Getting GitHub's tool. This is needed only once.").assertExists()
        tag("github-tool-progress").assertRangeInfoEquals(ProgressBarRangeInfo(0.4f, 0f..1f))
        tag("github-start").assertDoesNotExist()
        tag("github-cancel").assertExists()
        fake.code()
        flush()
        tag("github-tool-progress").assertDoesNotExist()
        tag("github-code").assertTextEquals(CODE)
    }

    @Test
    fun anOlderServerKeepsTheCommandAndTheStepCanBeSkipped() = runTest {
        val fake = open(flags = emptyArray())
        gitHubStep(fake)
        compose.onNodeWithText("gh auth login").assertExists()
        tag("start-github").assertDoesNotExist()
        fake.forge.enqueue("account", signedOut())
        press("start-check")
        assertEquals(2, fake.params("forge.account").size)
        compose.onNodeWithText("gh auth login").assertExists()
        tag("start-later").assertDoesNotExist()
        press("start-skip")
        tag("start-step-5").assertExists()
    }

    @Test
    fun aComputerWithoutTheToolSaysWhatToInstall() = runTest {
        val fake = open()
        gitHubStep(fake)
        fake.forge.enqueue(
            "account",
            buildJsonObject {
                put("state", "unavailable")
                put("message", "Install gh.")
            },
        )
        compose.runOnIdle { shell.machines.value!!.single().sessions!!.gitHub.readAccount() }
        flush()
        compose.onNodeWithText("Install gh.").assertExists()
        compose.onNodeWithText("gh auth login").assertDoesNotExist()
        tag("start-github").assertDoesNotExist()
        press("start-gh")
        assertEquals(
            "https://github.com/cli/cli/blob/trunk/docs/install_linux.md",
            shadowOf(app).nextStartedActivity.dataString,
        )
    }

    @Test
    fun theForgeListSignsInAndLoadsAgain() = runTest {
        val fake = open()
        fake.forge.enqueue("account", signedOut())
        fake.failNext("forge.pullRequests", "forge_signed_out", "Run gh auth login.")
        tap("place-FORGE")
        loaded("sign-in-m")
        compose.onNodeWithText("GitHub is not signed in on office.").assertExists()
        press("sign-in-m")
        press("github-start")
        fake.code()
        flush()
        fake.signedIn()
        flush()
        press("github-done")
        loaded("forge-row-42")
        tag("sign-in-m").assertDoesNotExist()
    }

    @Test
    fun anItemOffersTheSignInAndReadsItselfAgain() = runTest {
        val fake = open()
        tap("place-FORGE")
        loaded("forge-row-42")
        fake.forge.enqueue("account", signedOut())
        press("forge-row-42")
        loaded("sign-in-ACCOUNT")
        press("sign-in-ACCOUNT")
        press("github-start")
        fake.code()
        flush()
        fake.signedIn()
        flush()
        press("github-done")
        loaded("forge-title")
        tag("sign-in-ACCOUNT").assertDoesNotExist()
    }

    @Test
    fun aWatchThatWaitsForTheSignInOffersIt() = runTest {
        val fake = open()
        fake.forge.linked = listOf("s1")
        fake.change(
            linkedRow(
                "s1",
                watch =
                    buildJsonObject {
                        put("state", "paused")
                        put("reason", "signed-out")
                        put("wakes", 0)
                    },
            )
        )
        flush()
        more("s1")
        tag("menu-links").assertTextEquals("Linked PRs and issues", "Sign in")
        press("menu-links")
        loaded("forge-title")
        tag("forge-detail").performScrollToNode(hasTestTag("forge-linked"))
        loaded("watch-sign-in")
        press("watch-sign-in")
        tag("github-start").assertExists()
    }

    @Test
    fun theServiceShowsNoCodeAndEndsWithTheLastSignIn() {
        openSavedMachine()
        val connection = shell.machines.value!!.single().connection!!
        val hold = SignInHold(app) { app.engine.connections }
        val first = hold.keep(connection)
        val second = hold.keep(connection)
        val started = shadowOf(app).nextStartedService
        assertEquals(SignInService::class.java.name, started.component?.className)
        assertNull(shadowOf(app).nextStartedService)
        val service = Robolectric.buildService(SignInService::class.java, started).create()
        service.startCommand(0, 1)
        val shown = shadowOf(service.get()).lastForegroundNotification
        assertEquals("background", shown.channelId)
        assertEquals("Signing in", shown.extras.getCharSequence("android.title"))
        first()
        assertNull(shadowOf(app).nextStoppedService)
        second()
        assertNotNull(shadowOf(app).nextStoppedService)
    }
}
