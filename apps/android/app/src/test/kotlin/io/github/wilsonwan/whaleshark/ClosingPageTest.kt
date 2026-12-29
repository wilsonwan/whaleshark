package io.github.wilsonwan.whaleshark

import android.app.Application
import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowClipboardManager

/** Leaves the report of an earlier process and has the app look for one, as at a start. */
internal fun closedByItself(
    app: WhalesharkApp,
    kind: ClosingKind = ClosingKind.APP,
    trace: String? = "java.lang.IllegalStateException: No list\n    at some.Place.of(It.kt:3)",
): ClosingReport {
    val report =
        ClosingReport(
            7,
            System.currentTimeMillis() - 60_000,
            "0.0.14",
            kind,
            trace = trace,
            android = "16",
            phone = "Google Pixel 6",
        )
    ClosingFile { app.noBackupFilesDir }.write(report, ClosingFile.Part.END)
    startAgain(app)
    return report
}

private fun startAgain(app: WhalesharkApp) = runBlocking { app.closing.load() }

@Implements(android.content.ClipboardManager::class)
class FullClipboard : ShadowClipboardManager() {
    @Implementation
    override fun setPrimaryClip(clip: android.content.ClipData) {
        throw RuntimeException("too large")
    }
}

class ClosingPageTest : ShellFixture() {
    private fun words(text: String) = compose.onNodeWithText(text, substring = true)

    @Test
    fun withoutAnyConnectionTheLineOffersTheReason() {
        tag("closing-line").assertDoesNotExist()
        val report = closedByItself(app)
        awaitTag("closing-line")
        tag("start-screen").assertExists()
        words("Whaleshark closed by itself · ").assertExists()
        words("There was an error in the app.").assertExists()
        words("IllegalStateException").assertDoesNotExist()
        assertControls()
        tap("closing-open")
        awaitTag("closing")
        compose.onNodeWithText("There was an error in the app.").assertExists()
        val text = report.text(ZoneId.systemDefault())
        words(text).assertExists()
        tag("closing-no-more").assertDoesNotExist()
        assertControls()
        tap("closing-copy")
        tag("closing-notice").assertTextEquals("The report is on the clipboard.")
        val clipboard = app.getSystemService(ClipboardManager::class.java)
        assertEquals(text, "${clipboard.primaryClip?.getItemAt(0)?.text}")
        tap("closing-share")
        val chooser = shadowOf(app as Application).nextStartedActivity
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        val sent = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        assertEquals(text, sent?.getStringExtra(Intent.EXTRA_TEXT))
        systemBack()
        awaitTag("start-screen")
        tag("closing-line").assertDoesNotExist()
        compose.waitUntil(10_000) { keptSeen() }
    }

    private fun keptSeen() = ClosingFile { app.noBackupFilesDir }.read()?.seen == true

    @Test
    fun aDismissedLineStaysAwayAtTheNextStart() = runTest {
        openList()
        closedByItself(app)
        awaitTag("closing-line")
        tag("sessions").assertExists()
        tap("closing-dismiss")
        tag("closing-line").assertDoesNotExist()
        tag("sessions").assertExists()
        compose.waitUntil(10_000) { keptSeen() }
        startAgain(app)
        compose.waitForIdle()
        assertNotNull(app.closing.report)
        tag("closing-line").assertDoesNotExist()
        openSettings("diagnostics")
        tag("diagnostics-closing").assertExists()
    }

    @Test
    fun gettingStartedKeepsTheLineAboveIt() {
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        closedByItself(app, ClosingKind.MEMORY, null)
        awaitTag("closing-line")
        tag("start-scan").assertIsDisplayed()
        words("The phone ran out of memory.").assertExists()
        tap("closing-open")
        awaitTag("closing")
        tag("closing-no-more").assertTextEquals("Android gave no more than this.")
        systemBack()
        awaitTag("getting-started")
    }

    @Test
    fun aScreenReaderHearsTheLineOnce() {
        closedByItself(app)
        awaitTag("closing-line")
        fun region() =
            tag("closing-line")
                .fetchSemanticsNode()
                .config
                .getOrNull(SemanticsProperties.LiveRegion)
        assertEquals(LiveRegionMode.Polite, region())
        tap("add")
        awaitTag("host0")
        systemBack()
        awaitTag("closing-line")
        assertNull(region())
    }

    @Test
    @Config(shadows = [FullClipboard::class])
    fun aFailedCopySaysSo() {
        closedByItself(app)
        awaitTag("closing-open")
        tap("closing-open")
        tap("closing-copy")
        tag("closing-notice").assertTextEquals("Could not copy the report.")
    }

    @Test
    fun theLargestTextHasTheButtonsOneAboveTheOther() {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        closedByItself(app)
        awaitTag("closing-open")
        tap("closing-open")
        val copy = tag("closing-copy").assertHeightIsAtLeast(48.dp).getUnclippedBoundsInRoot()
        assertTrue(tag("closing-share").getUnclippedBoundsInRoot().top >= copy.bottom)
        tag("closing-problem").performScrollTo().assertIsDisplayed()
    }
}
