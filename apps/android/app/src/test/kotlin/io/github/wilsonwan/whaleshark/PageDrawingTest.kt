package io.github.wilsonwan.whaleshark

import android.app.Application
import android.graphics.BitmapFactory
import android.webkit.ConsoleMessage
import android.webkit.ConsoleMessage.MessageLevel
import android.webkit.WebView
import io.github.wilsonwan.whaleshark.connection.CannotDrawException
import io.github.wilsonwan.whaleshark.protocol.*
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowLooper

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, shadows = [PageCalls::class], qualifiers = "xhdpi")
class PageDrawingTest {
    private val visible = MutableStateFlow(true)
    private var locked = false
    private val drawing =
        PageDrawing(
            RuntimeEnvironment.getApplication(),
            visible,
            { locked },
            { 130 },
            Dispatchers.Unconfined,
        )
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var reads = 0

    @Before
    fun install() {
        provider()
        PageCalls.reset()
    }

    private fun check(
        height: Int = 1200,
        dark: Boolean? = false,
        page: String = "p",
        removed: Boolean = false,
    ) = scope.async {
        drawing.draw(VisualCheck("s", "p", 360, height, dark)) {
            reads++
            PageRead(PageRecord(page, "Chart", 3, removed, 1, 1), "one")
        }
    }

    private fun pass(millis: Long) = ShadowLooper.idleMainLooper(millis, TimeUnit.MILLISECONDS)

    private fun Deferred<VisualSeen>.seen(): VisualSeen {
        assertTrue(isCompleted)
        return runBlocking { await() }
    }

    private fun Deferred<VisualSeen>.refused() {
        assertTrue(isCompleted)
        assertTrue(runCatching { runBlocking { await() } }.exceptionOrNull() is CannotDrawException)
    }

    private fun view(): WebView = PageCalls.loaded.last()

    @Test
    fun aPageIsMeasuredAndPicturedAtOnePixelToOne() {
        PageCalls.contentHeight = 600
        PageCalls.contentWidth = 1800
        val check = check()
        pass(500)
        assertFalse(check.isCompleted)
        assertTrue(drawing.busy)
        assertEquals(720, view().width)
        assertFalse(view().isAttachedToWindow)
        pass(1500)
        val seen = check.seen()
        val end = seen.end as VisualEnd.Drawn
        assertEquals(300 to 900, end.height to end.contentWidth)
        val picture = end.picture!!
        assertEquals(listOf(0xff, 0xd8, 0xff), picture.take(3).map { it.toInt() and 0xff })
        val bitmap = BitmapFactory.decodeByteArray(picture, 0, picture.size)
        assertEquals(360 to 300, bitmap.width to bitmap.height)
        assertFalse(drawing.busy)
        assertTrue(shadowOf(view()).wasDestroyCalled())
    }

    @Test
    fun aTallPageKeepsItsHeightAndItsPictureIsCut() {
        PageCalls.contentWidth = 1800
        for (height in listOf(1500, 5000)) {
            PageCalls.contentHeight = 2 * height
            val check = check(height = 400)
            pass(2500)
            val end = check.seen().end as VisualEnd.Drawn
            assertEquals(height, end.height)
            val picture = end.picture!!
            assertEquals(400, BitmapFactory.decodeByteArray(picture, 0, picture.size).height)
            val plain = check(height = 0)
            pass(2500)
            assertNull((plain.seen().end as VisualEnd.Drawn).picture)
            assertEquals(height, (plain.seen().end as VisualEnd.Drawn).height)
        }
    }

    @Test
    fun aPageThatOnlyFillsItsWindowGetsTheHeightItHasInTheReply() {
        PageCalls.contentHeight = 0
        val check = check()
        pass(2500)
        assertEquals(FILLED_HEIGHT, (check.seen().end as VisualEnd.Drawn).height)
    }

    @Test
    fun theDrawnPageHasTheProtectionsTheStyleAndTheTextSizeOfAShownOne() {
        for (dark in listOf(false, true)) {
            val check = check(dark = dark)
            pass(100)
            with(view().settings) {
                assertTrue(blockNetworkLoads)
                assertFalse(domStorageEnabled || allowFileAccess || allowContentAccess)
                assertEquals(130, textZoom)
            }
            val response = view().request()!!
            val html = response.data.readBytes().decodeToString()
            assertEquals(visualStart(view().context) + "one", html)
            assertTrue("sandbox allow-scripts" in response.responseHeaders.values.first())
            assertEquals("()", response.responseHeaders["Connection-Allowlist"])
            assertEquals(403, view().request("https://other.invalid")!!.statusCode)
            assertEquals(dark, view().resources.configuration.isNightModeActive)
            pass(2500)
            assertEquals(dark, check.seen().dark)
        }
    }

    @Test
    @Config(qualifiers = "+night")
    fun withoutASchemeItFollowsThePhone() {
        val check = check(dark = null)
        pass(2500)
        assertTrue(check.seen().dark)
    }

    @Test
    fun onlyTheFirstErrorsOfThePageAreKept() {
        val check = check()
        pass(100)
        val chrome = shadowOf(view()).webChromeClient
        fun say(text: String, level: MessageLevel) =
            chrome.onConsoleMessage(ConsoleMessage(text, "", 7, level))
        for (level in MessageLevel.entries - MessageLevel.ERROR) say("quiet", level)
        for (i in 1..8) say("e$i", MessageLevel.ERROR)
        pass(2500)
        assertEquals((1..5).map { VisualError("e$it", 7) }, check.seen().errors)
        assertEquals(3, check.seen().moreErrors)
    }

    @Test
    fun aPageThatLeavesOrLosesItsProcessIsReportedAsThat() {
        for (end in listOf(VisualEnd.Fault.BLOCKED, VisualEnd.Fault.STOPPED)) {
            val check = check()
            pass(100)
            val view = view()
            val client = shadowOf(view).webViewClient
            if (end == VisualEnd.Fault.STOPPED) client.onRenderProcessGone(view, null)
            else
                client.shouldOverrideUrlLoading(
                    view,
                    Resource("https://other.invalid", gesture = false),
                )
            pass(100)
            assertEquals(end == VisualEnd.Fault.STOPPED, drawing.busy)
            pass(500)
            assertEquals(end, check.seen().end)
            assertFalse(view.calls.ended)
        }
    }

    @Test
    fun aPageThatHangsIsEndedAndOneThatIsOnlySlowIsNot() {
        PageCalls.finishes = false
        for (hangs in listOf(false, true)) {
            PageCalls.hanging = hangs
            val check = check()
            pass(5_900)
            assertFalse(check.isCompleted)
            pass(1_300)
            assertEquals(VisualEnd.Fault.UNRESPONSIVE, check.seen().end)
            assertEquals(hangs, view().calls.ended)
            assertTrue(shadowOf(view()).wasDestroyCalled())
        }
    }

    @Test
    fun aPageThatHangsOnceItIsDrawnIsEndedToo() {
        PageCalls.hanging = true
        val check = check()
        pass(2500)
        assertTrue(check.seen().end is VisualEnd.Drawn)
        assertTrue(view().calls.ended)
    }

    @Test
    fun nothingIsReadInTheBackgroundOrWhileLocked() {
        visible.value = false
        check().also { pass(0) }.refused()
        visible.value = true
        locked = true
        check().also { pass(0) }.refused()
        assertEquals(0, reads)
        assertTrue(PageCalls.loaded.isEmpty())
    }

    @Test
    fun leavingTheAppStopsEveryCheckAtOnce() {
        val checks = listOf(check(), check())
        pass(100)
        assertEquals(1, reads)
        visible.value = false
        pass(0)
        for (check in checks) check.refused()
        assertFalse(drawing.busy)
        assertEquals(1, reads)
        assertTrue(shadowOf(view()).wasDestroyCalled())
        visible.value = true
        val next = check()
        pass(2500)
        assertTrue(next.seen().end is VisualEnd.Drawn)
    }

    @Test
    fun anOldWebViewOrAnotherPageIsNotDrawn() {
        check(page = "q").also { pass(0) }.refused()
        check(removed = true).also { pass(0) }.refused()
        provider("151.0")
        check().also { pass(0) }.refused()
        assertTrue(PageCalls.loaded.isEmpty())
        assertFalse(drawing.busy)
    }

    @Test
    fun pagesAreDrawnOneAtATime() {
        val checks = listOf(check(), check())
        pass(500)
        assertEquals(1, PageCalls.loaded.size)
        pass(3500)
        assertEquals(2, PageCalls.loaded.size)
        for (check in checks) assertTrue(check.seen().end is VisualEnd.Drawn)
    }

    private fun svg(room: PictureRoom = PictureRoom(400, 300)) = scope.async {
        drawing.draw("<svg/>".encodeToByteArray(), room)
    }

    private fun Deferred<DecodedPicture?>.drawn(): DecodedPicture? {
        assertTrue(isCompleted)
        return runBlocking { await() }
    }

    private fun say(text: String) =
        shadowOf(view())
            .webChromeClient
            .onConsoleMessage(ConsoleMessage(text, "", 1, MessageLevel.LOG))

    private fun gives(picture: ByteArray) {
        PageCalls.answers["picture"] =
            "\"data:image/png;base64,${Base64.getEncoder().encodeToString(picture)}\""
    }

    @Test
    fun anSvgIsDrawnInItsOwnProcessByAPageWithoutANetwork() {
        gives(testPng(400, 200))
        val svg = svg()
        pass(100)
        assertTrue(view().settings.blockNetworkLoads)
        assertFalse(view().isAttachedToWindow)
        assertFalse(view().resources.configuration.isNightModeActive)
        val response = view().request()!!
        val html = response.data.readBytes().decodeToString()
        assertFalse("<svg" in html)
        assertTrue("image.src = \"data:image/svg+xml;base64,PHN2Zy8+\"" in html)
        assertTrue("willReadFrequently: true" in html)
        assertTrue("img-src data:;" in response.responseHeaders.values.first())
        assertEquals(403, view().request("https://other.invalid")!!.statusCode)
        say("size 200 100")
        pass(100)
        val drawn = svg.drawn()!!
        assertEquals(200 to 100, drawn.size.width to drawn.size.height)
        assertEquals(400 to 200, drawn.bitmap.width to drawn.bitmap.height)
        assertTrue(shadowOf(view()).wasDestroyCalled())
        assertFalse(drawing.busy)
    }

    @Test
    fun anSvgNeverAsksForMorePixelsThanAnyOtherPictureTakes() {
        val html = svgPage("<svg/>".encodeToByteArray(), fullRoom).decodeToString()
        val (width, height) =
            Regex("Math.min\\((\\d+) / width, (\\d+) / height\\)").find(html)!!.destructured
        assertTrue(width.toLong() * height.toLong() in 7_900_000..MAX_DRAWN_PIXELS)
    }

    @Test
    fun whatAPageGivesInPlaceOfAPictureIsNone() {
        for (answer in listOf("null", "\"\"", "\"data:image/png;base64,AAAA\"", "\"%\"")) {
            PageCalls.answers["picture"] = answer
            val svg = svg()
            pass(100)
            say("size 200 100")
            pass(100)
            assertNull(answer, svg.drawn())
        }
    }

    @Test
    fun anSvgThatIsBrokenLosesItsProcessOrHasNoWebViewIsNone() {
        val broken = svg()
        pass(100)
        say("size 0 0")
        pass(600)
        assertNull(broken.drawn())
        val lost = svg()
        pass(100)
        shadowOf(view()).webViewClient.onRenderProcessGone(view(), null)
        pass(1_100)
        assertNull(lost.drawn())
        provider("151.0")
        val old = svg()
        pass(1_100)
        assertNull(old.drawn())
    }

    @Test
    fun anSvgThatTakesTooLongIsEnded() {
        PageCalls.hanging = true
        val svg = svg()
        pass(5_900)
        assertFalse(svg.isCompleted)
        pass(1_300)
        assertNull(svg.drawn())
        assertTrue(view().calls.ended)
    }

    @Test
    fun anSvgWaitsWhileTheAppIsNotShownAndStartsAgain() {
        val svg = svg()
        pass(100)
        visible.value = false
        pass(100)
        assertFalse(drawing.busy)
        visible.value = true
        gives(testPng(4, 2))
        pass(100)
        assertEquals(2, PageCalls.loaded.size)
        say("size 200 100")
        pass(600)
        assertNotNull(svg.drawn())
    }
}
