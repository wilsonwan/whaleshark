package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.Intent
import androidx.compose.ui.test.*
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class ReleaseVersionTest {
    @Test
    fun onlyPlainReleasesCount() {
        assertTrue(release("1.2.3"))
        assertTrue(release("0.0.1"))
        assertTrue(release("999.0.10"))
        assertFalse(release("0.0.0"))
        assertFalse(release("1.2"))
        assertFalse(release("1.2.3-beta"))
        assertFalse(release("01.2.3"))
        assertFalse(release("1000.0.0"))
        assertFalse(release("v1.2.3"))
    }

    @Test
    fun newerComparesEachPartAsANumber() {
        assertTrue(newerRelease("0.10.0", "0.9.9"))
        assertTrue(newerRelease("1.0.0", "0.99.99"))
        assertFalse(newerRelease("1.0.0", "1.0.0"))
        assertFalse(newerRelease("0.9.0", "0.10.0"))
        assertFalse(newerRelease("2.0.0", "1.0.0-debug"))
        assertFalse(newerRelease("2.0", "1.0.0"))
    }

    @Test
    fun theLatestVersionComesOnlyFromOneRedirectToATag() {
        assertEquals("1.4.0", latestFrom(302, listOf("$RELEASE_TAGS" + "1.4.0")))
        assertEquals("1.4.0", latestFrom(301, listOf("$RELEASE_TAGS" + "1.4.0")))
        val refused =
            listOf(
                200 to listOf("$RELEASE_TAGS" + "1.4.0"),
                302 to emptyList(),
                302 to listOf("$RELEASE_TAGS" + "1.4.0", "$RELEASE_TAGS" + "1.5.0"),
                302 to listOf("https://example.com/tag/v1.4.0"),
                302 to listOf("$RELEASE_TAGS" + "1.4.0-rc.1"),
                302 to listOf("$RELEASE_TAGS" + "1.4.0" + "/".repeat(250)),
                302 to listOf(RELEASES),
            )
        for ((status, locations) in refused) assertThrows(Unreadable::class.java) {
            latestFrom(status, locations)
        }
    }
}

private class FakeConnection(
    private val status: Int,
    private val headers: Map<String?, List<String>>,
) : HttpURLConnection(URL("$RELEASES/latest")) {
    var disconnected = false

    override fun getResponseCode() = status

    override fun getHeaderFields() = headers

    override fun connect() = Unit

    override fun disconnect() {
        disconnected = true
    }

    override fun usingProxy() = false
}

class ReleaseFeedTest {
    @Test
    fun itAsksForTheLatestReleaseWithoutFollowingTheRedirect() {
        val connection =
            FakeConnection(
                302,
                mapOf(null to listOf("HTTP/1.1 302"), "location" to listOf(RELEASE_TAGS + "2.0.1")),
            )
        var asked: URL? = null
        val feed =
            ReleaseFeed("1.0.0") {
                asked = it
                connection
            }
        assertEquals("2.0.1", feed.latest())
        assertEquals("$RELEASES/latest", asked.toString())
        assertFalse(connection.instanceFollowRedirects)
        assertEquals("Whaleshark/1.0.0", connection.getRequestProperty("User-Agent"))
        assertEquals(30_000, connection.connectTimeout)
        assertTrue(connection.disconnected)
    }

    @Test
    fun anAnswerThatIsNotARedirectIsRefused() {
        val connection = FakeConnection(200, mapOf(null to listOf("HTTP/1.1 200")))
        assertThrows(Unreadable::class.java) { ReleaseFeed("1.0.0") { connection }.latest() }
        assertTrue(connection.disconnected)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class UpdatesTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private fun stored() = app.getSharedPreferences("updates", Context.MODE_PRIVATE)

    private fun awaitStored(key: String) {
        val deadline = System.currentTimeMillis() + 5000
        while (!stored().contains(key) && System.currentTimeMillis() < deadline) Thread.sleep(10)
    }

    @Test
    fun itChecksAtMostOnceADayByItself() = runTest {
        var now = 1_000_000_000L
        var asked = 0
        val updates = Updates(app, backgroundScope, "1.0.0", { "1.0.0".also { asked++ } }) { now }
        updates.start()
        assertEquals(1, asked)
        assertNull(updates.offer)
        now += UPDATE_EVERY - 1
        updates.start()
        assertEquals(1, asked)
        now += 1
        updates.start()
        assertEquals(2, asked)
        updates.check()
        assertEquals(3, asked)
    }

    @Test
    fun aVersionItOffersIsLookedUpAgainSooner() = runTest {
        var now = 1_000_000_000L
        val released = ArrayDeque(listOf("1.1.0", "1.2.0"))
        val updates = Updates(app, backgroundScope, "1.0.0", { released.removeFirst() }) { now }
        updates.start()
        now += UPDATE_AGAIN - 1
        updates.start()
        assertEquals("1.1.0", updates.offer)
        now += 1
        updates.start()
        assertEquals("1.2.0", updates.offer)
    }

    @Test
    fun aCheckCutShortLeavesCheckNowUsable() = runTest {
        val gate = java.util.concurrent.CountDownLatch(1)
        val updates = Updates(app, backgroundScope, "1.0.0", { gate.await().let { "1.1.0" } })
        val page = launch(kotlinx.coroutines.Dispatchers.Default) { updates.check() }
        val deadline = System.currentTimeMillis() + 5000
        while (!updates.state.checking && System.currentTimeMillis() < deadline) Thread.sleep(5)
        page.cancel()
        gate.countDown()
        page.join()
        assertFalse(updates.state.checking)
    }

    @Test
    fun turningItOffStopsTheDailyCheckButNotCheckNow() = runTest {
        var asked = 0
        val updates = Updates(app, backgroundScope, "1.0.0", { "1.0.0".also { asked++ } })
        updates.automatic(false)
        awaitStored("automatic")
        val again = Updates(app, backgroundScope, "1.0.0", { "1.0.0".also { asked++ } })
        again.start()
        assertFalse(again.state.automatic)
        assertEquals(0, asked)
        again.check()
        assertEquals(1, asked)
        assertEquals(UpdateResult.CURRENT, again.state.result)
        assertNull(again.offer)
    }

    @Test
    fun putOffVersionsStayHiddenUntilANewerOneAppears() = runTest {
        var latest = "1.1.0"
        val updates = Updates(app, backgroundScope, "1.0.0", { latest })
        updates.start()
        assertEquals("1.1.0", updates.offer)
        updates.later()
        assertNull(updates.offer)
        awaitStored("dismissed")
        val again = Updates(app, backgroundScope, "1.0.0", { latest })
        again.start()
        assertNull(again.offer)
        latest = "1.2.0"
        again.check()
        assertEquals("1.2.0", again.offer)
    }

    @Test
    fun aFailedCheckKeepsWhatWasKnownAndAnInstalledVersionIsNotOffered() = runTest {
        var latest: () -> String = { "1.1.0" }
        val updates = Updates(app, backgroundScope, "1.0.0", { latest() })
        updates.check()
        latest = { throw IOException("offline") }
        updates.check()
        assertEquals(UpdateResult.OFFLINE, updates.state.result)
        assertEquals("1.1.0", updates.offer)
        awaitStored("version")
        val updated = Updates(app, backgroundScope, "1.1.0", { latest() })
        runBlocking { updated.start() }
        assertNull(updated.offer)
        assertNull(updated.state.version)
        latest = { throw Unreadable() }
        updated.check()
        assertEquals(UpdateResult.UNREADABLE, updated.state.result)
    }

    @Test
    fun aBuildWithoutAReleaseVersionNeverAsks() = runTest {
        var asked = 0
        val updates = Updates(app, backgroundScope, "0.0.0", { "1.0.0".also { asked++ } })
        updates.start()
        updates.check()
        assertEquals(0, asked)
        assertNull(updates.offer)
    }
}

class UpdateShellTest : ShellFixture() {
    private val updates
        get() = app.updates

    private fun found(version: String) {
        app.latestRelease = { version }
        compose.waitUntil(5000) { !updates.state.checking }
        runBlocking { updates.check() }
        compose.waitForIdle()
    }

    @Test
    fun theListSaysWhenANewerVersionIsOutAndOpensItsReleasePage() {
        openSavedMachine()
        found("1.3.0")
        awaitTag("update-open")
        compose.onNodeWithText("Version 1.3.0 is available.").assertExists()
        tap("update-open")
        val opened = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, opened.action)
        assertEquals(RELEASE_TAGS + "1.3.0", opened.dataString)
        tap("update-later")
        tag("update-open").assertDoesNotExist()
    }

    @Test
    fun aboutShowsTheVersionAndChecksOnRequest() {
        openSettings("about")
        awaitTag("about")
        tag("update-automatic").assertIsOn()
        app.latestRelease = { latestFrom(302, listOf(RELEASES)) }
        compose.waitUntil(5000) { !updates.state.checking }
        tap("update-check")
        compose.waitUntil(5000) { updates.state.result == UpdateResult.UNREADABLE }
        tag("update-status")
            .assertTextContains("Could not check: the release could not be read.", substring = true)
        app.latestRelease = { "1.0.0" }
        compose.waitUntil(5000) { !updates.state.checking }
        tap("update-check")
        compose.waitUntil(5000) { updates.state.result == UpdateResult.CURRENT }
        tag("update-status").assertTextContains("This is the newest version.", substring = true)
        tag("about-update-open").assertDoesNotExist()
        app.latestRelease = { "1.0.1" }
        tap("update-check")
        compose.waitUntil(5000) { updates.state.result == UpdateResult.AVAILABLE }
        tag("update-offer").assertTextEquals("Version 1.0.1 is available.")
        tag("about-update-download").assertDoesNotExist()
        tap("about-update-open")
        assertEquals(RELEASE_TAGS + "1.0.1", shadowOf(app).nextStartedActivity.dataString)
        tap("update-automatic")
        tag("update-automatic").assertIsOff()
        assertFalse(updates.state.automatic)
    }
}
