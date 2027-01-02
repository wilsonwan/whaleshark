package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.provider.Settings
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A phone whose storage is [folder] and whose installer only notes what it is told. */
internal class FakePhone(private val folder: File) : PackageInstalls {
    @Volatile var allows = true
    @Volatile var left = false
    @Volatile var full = false
    @Volatile var refusal: UpdateProblem? = null
    val committed = CopyOnWriteArrayList<Int>()
    val abandoned = CopyOnWriteArrayList<Int>()
    @Volatile var prepared = 0
    @Volatile var digest: String? = null

    override fun allowed() = allows

    override fun clean() = left

    override fun file(): File {
        folder.mkdirs()
        return folder.resolve("test.apk").also { it.delete() }
    }

    val files
        get() = folder.listFiles().orEmpty().toList()

    override fun reserve(file: File, bytes: Long) {
        if (full) throw UpdateFailure(UpdateProblem.SPACE)
    }

    override fun prepare(apk: File, version: String, digest: String, alive: () -> Unit): Int {
        this.digest = digest
        refusal?.let { throw UpdateFailure(it) }
        return ++prepared
    }

    override fun commit(session: Int) {
        committed += session
    }

    override fun abandon(session: Int) {
        abandoned += session
    }
}

open class UpdatingApp : ScriptedApp() {
    internal lateinit var installs: FakePhone
    internal var busy by mutableStateOf(false)

    /** What the download of the APK answers with. */
    internal var apk: () -> WebAnswer = { WebAnswer(ByteArray(2 * 1024 * 1024)) }
    internal open val web = signed { if (it == APK) apk() else error(it) }

    override fun createUpdates(scope: CoroutineScope): Updates {
        installs = FakePhone(cacheDir.resolve("fake-update"))
        return super.createUpdates(scope)
    }

    override fun createInstall(scope: CoroutineScope) =
        UpdateInstall(
            scope,
            web.files,
            installs,
            { getSharedPreferences("updates", Context.MODE_PRIVATE) },
            { if (busy) InstallState.Waiting.SESSION else updateWait() },
        )
}

@Config(application = UpdatingApp::class)
class UpdateInstallTest : ShellFixture() {
    private val updating
        get() = compose.activity.application as UpdatingApp

    private val updates
        get() = updating.updates

    private val phone
        get() = updating.installs

    private val install
        get() = checkNotNull(updates.install)

    private val state
        get() = install.state

    /** Waits for [condition], letting work on other threads come back to the main one. */
    private fun until(condition: () -> Boolean) =
        compose.waitUntil(5000) {
            // Compose stops sending these once Robolectric has reset the main looper between tests.
            Snapshot.sendApplyNotifications()
            shadowOf(Looper.getMainLooper()).idle()
            condition()
        }

    private fun stored() = app.getSharedPreferences("updates", Context.MODE_PRIVATE)

    private fun found() {
        openSavedMachine()
        until { updates.state.checked != null && !updates.state.checking }
        app.latestRelease = { "1.2.3" }
        compose.runOnUiThread { updates.checkNow() }
        awaitTag("update-download")
    }

    private fun failed(problem: UpdateProblem) {
        until { !updates.looking && state == InstallState.Failed(problem) }
        until {
            phone.files.isEmpty() && phone.abandoned.size == phone.prepared
        }
        compose.waitForIdle()
        tag("update-line").assertTextEquals(problem.message)
        tag("update-retry").assertExists()
        tag("update-open").assertExists()
    }

    private fun committed(count: Int = 1) {
        until { phone.committed.size == count }
    }

    private fun answer(answer: InstallAnswer, session: Int = phone.prepared) {
        compose.runOnUiThread { install.answered(session, answer) }
        compose.waitForIdle()
    }

    private fun pause() {
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
    }

    private fun resume() {
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
    }

    private fun started(action: String) = generateSequence {
        shadowOf(app).nextStartedActivity
    }
        .count { it.action == action }

    @Test
    fun theOfferSaysThatTheAppClosesAndAnInstallGivesAndroidTheSignedDownload() {
        found()
        tag("update-line").assertTextEquals("Version 1.2.3 is available.")
        compose
            .onNodeWithText("Whaleshark closes to install it. Sessions keep running on the server.")
            .assertExists()
        tag("update-open").assertExists()
        assertEquals(emptyList<String>(), updating.web.asked)
        tap("update-download")
        committed()
        assertEquals(UpdateExamples.digest, phone.digest)
        assertEquals(emptyList<File>(), phone.files)
        compose.waitForIdle()
        tag("update-line")
            .assertTextEquals("Whaleshark will close to finish updating. Open it again afterwards.")
        compose.onNodeWithText("Sessions keep running on the server.").assertExists()
        tag("update-cancel").assertDoesNotExist()
        tag("update-later").assertDoesNotExist()
        assertTrue(install.closing)
        compose.runOnUiThread { install.cancel() }
        assertEquals(InstallState.Installing, state)
        answer(InstallAnswer.Installed)
        assertEquals(InstallState.Installing, state)
        assertEquals(emptyList<Int>(), phone.abandoned.toList())
    }

    @Test
    fun aNewerReleaseIsLookedUpBeforeTheDownload() {
        found()
        val gate = CountDownLatch(1)
        app.latestRelease = { "1.2.4".also { gate.await() } }
        tap("update-download")
        until { updates.looking }
        compose.waitForIdle()
        tag("update-line").assertTextEquals("Looking for the newest version…")
        tag("update-download").assertDoesNotExist()
        tag("update-later").assertDoesNotExist()
        phone.allows = false
        gate.countDown()
        until { state == InstallState.Permission }
        assertEquals("1.2.4", updates.state.version)
        assertFalse(updates.looking)
    }

    @Test
    fun theKnownVersionIsInstalledWhenTheNewestCannotBeLookedUp() {
        found()
        app.latestRelease = { throw IOException("offline") }
        tap("update-download")
        committed()
        assertEquals("1.2.3", updates.state.version)
    }

    @Test
    fun aVersionThatIsNoLongerOutIsNotInstalled() {
        found()
        app.latestRelease = { "1.0.0" }
        tap("update-download")
        until { !updates.looking }
        compose.waitForIdle()
        tag("update-line").assertDoesNotExist()
        assertEquals(emptyList<String>(), updating.web.asked)
    }

    @Test
    fun theAboutPageOffersTheSame() {
        found()
        openSettings("about")
        awaitTag("about-update-download")
        tag("update-offer").assertTextEquals("Version 1.2.3 is available.")
        tag("about-update-open").assertExists()
        updating.busy = true
        tag("about-update-download").performScrollTo()
        tap("about-update-download")
        until { state is InstallState.Waiting }
        compose.waitForIdle()
        tag("update-check").assertIsNotEnabled()
        tag("about-update-cancel").performScrollTo()
        tap("about-update-cancel")
        tag("update-offer").assertTextEquals(UpdateProblem.CANCELLED.message)
    }

    @Test
    fun progressIsShownAndCancellingLeavesNothing() {
        found()
        val gate = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val bytes =
            object : InputStream() {
                var sent = false

                override fun read() = throw UnsupportedOperationException()

                override fun read(into: ByteArray, offset: Int, length: Int): Int {
                    if (!sent) {
                        sent = true
                        return length
                    }
                    gate.countDown()
                    closed.await()
                    throw IOException("closed")
                }

                override fun close() = closed.countDown()
            }
        val size = mapOf("Content-Length" to listOf("2097152"))
        updating.apk = { WebAnswer(headers = size, body = bytes) }
        tap("update-download")
        until { gate.count == 0L }
        until { (state as? InstallState.Downloading)?.received == 65536L }
        compose.waitForIdle()
        tag("update-line").assertTextEquals("Downloading 1.2.3… 0.1 of 2.0 MiB")
        tag("update-line-progress").assertExists()
        assertEquals(1, phone.files.size)
        tap("update-cancel")
        failed(UpdateProblem.CANCELLED)
        assertEquals(0, phone.prepared)
        updating.apk = { WebAnswer(ByteArray(10)) }
        tap("update-retry")
        committed()
    }

    @Test
    fun everyFailureLeavesNothingAndNamesItself() {
        found()
        var retry = false
        fun attempt(problem: UpdateProblem, apk: () -> WebAnswer) {
            updating.apk = apk
            tap(if (retry) "update-retry" else "update-download")
            retry = true
            failed(problem)
        }
        attempt(UpdateProblem.OFFLINE) { throw IOException() }
        attempt(UpdateProblem.UNREADABLE) { WebAnswer(404) }
        attempt(UpdateProblem.UNREADABLE) {
            WebAnswer(headers = mapOf("Content-Length" to listOf("${APK_LIMIT + 1}")))
        }
        attempt(UpdateProblem.CUT_OFF) {
            WebAnswer(byteArrayOf(1), mapOf("Content-Length" to listOf("2")))
        }
        phone.full = true
        attempt(UpdateProblem.SPACE) { WebAnswer(ByteArray(10)) }
        phone.full = false
        for (problem in listOf(UpdateProblem.CHECKSUM, UpdateProblem.WRONG_APP)) {
            phone.refusal = problem
            attempt(problem) { WebAnswer(ByteArray(10)) }
        }
        assertEquals(0, phone.committed.size)
        tap("update-later")
        tag("update-line").assertDoesNotExist()
        assertEquals(InstallState.Idle, state)
    }

    @Test
    fun anUnsignedReleaseIsNeverDownloaded() {
        found()
        val answer = updating.web.answer
        updating.web.answer = { if (it.endsWith(".sig")) WebAnswer(404) else answer(it) }
        tap("update-download")
        failed(UpdateProblem.UNSIGNED)
        assertFalse(APK in updating.web.asked)
    }

    @Test
    fun androidsRefusalIsTold() {
        found()
        tap("update-download")
        committed()
        answer(InstallAnswer.Refused(UpdateProblem.FAILED), session = 99)
        assertEquals(InstallState.Installing, state)
        answer(InstallAnswer.Refused(UpdateProblem.BLOCKED))
        failed(UpdateProblem.BLOCKED)
    }

    @Test
    fun aQuestionThatComesInTheBackgroundIsShownOnceWhenTheAppReturns() {
        found()
        tap("update-download")
        committed()
        pause()
        answer(InstallAnswer.Confirm(Intent("confirm")))
        assertEquals(0, started("confirm"))
        resume()
        assertEquals(1, started("confirm"))
        pause()
        resume()
        assertEquals(0, started("confirm"))
        tag("update-line").assertTextEquals("Android asks you to confirm the update.")
        tap("update-confirm")
        assertEquals(1, started("confirm"))
        answer(InstallAnswer.Refused(UpdateProblem.CANCELLED))
        failed(UpdateProblem.CANCELLED)
        tap("update-retry")
        committed(2)
        answer(InstallAnswer.Confirm(Intent("confirm")))
        assertEquals(1, started("confirm"))
        tap("update-cancel")
        failed(UpdateProblem.CANCELLED)
    }

    @Test
    fun aQuestionWaitsForAppLock() {
        found()
        tap("update-download")
        committed()
        compose.runOnUiThread {
            app.lock.confirm = { _, _, _ -> }
            app.lock.turn(true)
            app.lock.leaving()
            app.lock.shown()
        }
        assertTrue(app.lock.locked)
        answer(InstallAnswer.Confirm(Intent("confirm")))
        assertEquals(0, started("confirm"))
        compose.runOnUiThread { app.lock.unlocked() }
        compose.waitForIdle()
        assertEquals(1, started("confirm"))
    }

    @Test
    fun aFailedReadingDoesNotDelayTheDownload() {
        found()
        val player = updating.readAloud.player
        compose.runOnUiThread {
            player.read(ReadTarget("m", "s", "a")) { throw ReadingFailed("No voice.") }
        }
        until { player.phase == ReadingPhase.FAILED }
        tap("update-download")
        until { state is InstallState.Waiting || updating.web.asked.isNotEmpty() }
        assertTrue(updating.web.asked.isNotEmpty())
        committed()
    }

    @Test
    fun itWaitsForReadAloud() {
        found()
        val player = updating.readAloud.player
        val voice =
            object : Voice {
                override fun say(text: String) =
                    object : Utterance {
                        override suspend fun next() = Sound(ShortArray(1000), 1000)
                    }
            }
        compose.runOnUiThread {
            player.read(ReadTarget("m", "s", "a")) { Prepared(listOf("Hello"), voice) }
        }
        until { player.phase == ReadingPhase.PLAYING }
        tap("update-download")
        until { state is InstallState.Waiting }
        compose.waitForIdle()
        tag("update-line").assertTextEquals("Waiting for the reading to finish…")
        compose.runOnUiThread { player.pause() }
        until { state == InstallState.Waiting.PAUSED }
        compose.waitForIdle()
        tag("update-line").assertTextEquals("Resume or stop the reading to continue.")
        assertTrue(updating.web.asked.isEmpty())
        compose.runOnUiThread { player.stop() }
        committed()
    }

    @Test
    fun itWaitsForDictationAndUploadsBeforeDownloadingAndBeforeInstalling() {
        found()
        updating.busy = true
        tap("update-download")
        until { state is InstallState.Waiting }
        compose.waitForIdle()
        tag("update-line")
            .assertTextEquals(
                "Waiting for dictation, an upload, a voice conversation or sign-in to finish…"
            )
        assertEquals(emptyList<String>(), updating.web.asked)
        val app = updating
        app.apk = {
            app.busy = true
            WebAnswer(ByteArray(10))
        }
        compose.runOnUiThread { updating.busy = false }
        until { state is InstallState.Waiting && phone.prepared == 1 }
        assertEquals(0, phone.committed.size)
        compose.runOnUiThread { updating.busy = false }
        committed()
    }

    private fun askToAllow() {
        phone.allows = false
        found()
        tap("update-download")
        until { state == InstallState.Permission }
        compose.waitForIdle()
        tag("update-line")
            .assertTextEquals(
                "Allow Whaleshark to install apps in Android's settings, so that it can update itself."
            )
        tag("update-open").assertExists()
        assertEquals(emptyList<String>(), updating.web.asked)
        val opened = mutableListOf<Intent>()
        compose.runOnUiThread { compose.activity.launchSettings = opened::add }
        tap("update-allow")
        until { opened.isNotEmpty() }
        val intent = opened.single()
        assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, intent.action)
        assertEquals("package:${app.packageName}", intent.dataString)
        assertEquals("1.2.3", stored().getString("allowing", null))
        pause()
    }

    @Test
    fun itGoesOnAfterThePersonAllowedIt() {
        askToAllow()
        phone.allows = true
        resume()
        committed()
        assertNull(stored().getString("allowing", null))
    }

    @Test
    fun itSaysSoWhenThePersonDidNotAllowIt() {
        askToAllow()
        resume()
        failed(UpdateProblem.REFUSED)
        phone.allows = true
        tap("update-retry")
        committed()
    }

    @Test
    fun itGoesOnEvenWhenAndroidEndedTheAppInItsSettings() {
        askToAllow()
        phone.allows = true
        val again = updating.createUpdates(updating.scope)
        val newPhone = phone
        compose.runOnUiThread {
            updating.scope.launch { again.start() }
        }
        until { newPhone.committed.size == 1 }
        assertEquals(InstallState.Installing, again.install?.state)
    }

    @Test
    fun noSettingsPageCountsAsNotAllowed() {
        phone.allows = false
        found()
        tap("update-download")
        until { state == InstallState.Permission }
        compose.waitForIdle()
        compose.runOnUiThread {
            compose.activity.launchSettings = { throw ActivityNotFoundException() }
        }
        tap("update-allow")
        failed(UpdateProblem.REFUSED)
        assertNull(stored().getString("allowing", null))
    }

    @Test
    fun anInterruptedAttemptIsToldOnlyWhileTheVersionIsStillNewer() {
        found()
        until { stored().contains("version") }
        val app = updating
        fun restarted(running: String): Updates {
            val scope = app.scope
            updating.installs.left = true
            stored().edit().putLong("started", System.currentTimeMillis() - UPDATE_EVERY).apply()
            val updates =
                Updates(app, scope, running, { app.latestRelease() }, { app.createInstall(scope) })
            compose.runOnUiThread { scope.launch { updates.start() } }
            until { updates.state.checked != null && !updates.state.checking }
            return updates
        }
        val interrupted = InstallState.Failed(UpdateProblem.INTERRUPTED)
        val again = restarted("1.0.0")
        val activity = compose.activity
        compose.runOnUiThread { activity.setContent { WhalesharkTheme { UpdateLine(again) } } }
        compose.waitForIdle()
        assertEquals(interrupted, again.install?.state)
        tag("update-line").assertTextEquals(UpdateProblem.INTERRUPTED.message)
        tag("update-retry").assertExists()
        assertEquals(InstallState.Idle, restarted("1.2.3").install?.state)
        app.latestRelease = { "1.2.4" }
        compose.runOnUiThread { again.checkNow() }
        until { again.offer == "1.2.4" }
        assertEquals(InstallState.Idle, again.install?.state)
    }
}
