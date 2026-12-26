package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.protocol.PortClosedException
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BrowsersTest {
    private val pages = ScriptedPages()

    private fun TestScope.browser(): SessionBrowser {
        val machine =
            MachineSessions(
                FakeMachine(backgroundScope),
                "test",
                backgroundScope,
                MutableStateFlow(null),
            )
        machine.browsers = Browsers(pages, backgroundScope)
        return machine.browser("s")
    }

    @Test
    fun aFailedOpenCanBeTriedAgain() = runTest {
        val browser = browser()
        pages.beforeOpen = { throw IOException("Full") }
        browser.go("3000")
        runCurrent()
        assertNull(browser.opening)
        assertNotNull(browser.notice)
        pages.beforeOpen = {}
        browser.go("3000")
        runCurrent()
        assertNull(browser.notice)
        assertSame(pages.made.single(), browser.view)
    }

    @Test
    fun aCancelledOpenHasNoErrorAndAnOldFailureLeavesTheNextOpenAlone() = runTest {
        val browser = browser()
        lateinit var opening: Job
        pages.beforeOpen = {
            opening = currentCoroutineContext().job
            throw CancellationException()
        }
        browser.go("3000")
        runCurrent()
        assertTrue(opening.isCancelled)
        assertNull(browser.opening)
        assertNull(browser.notice)
        pages.beforeOpen = {
            pages.beforeOpen = {}
            throw IOException("Full")
        }
        browser.go("3000")
        browser.go("4000")
        runCurrent()
        assertNull(browser.notice)
        assertEquals("localhost:4000", browser.address)
    }

    @Test
    fun reopeningUsesOnlyNavigationWithinThePageOrigin() = runTest {
        val browser = browser()
        val original = "http://localhost:3000/start"
        val current = "http://localhost:3000/settings?tab=one#title"
        for (address in listOf(current, "http://localhost:4000/other", "about:blank")) {
            browser.go(original)
            runCurrent()
            val page = pages.made.last()
            page.facts.address = address
            page.facts.ended = true
            browser.reload()
            runCurrent()
            assertTrue(page.closed)
            assertEquals(
                if (address == current) current else original,
                pages.made.last().facts.address,
            )
            browser.close()
        }
    }

    private suspend fun Browsers.open(port: Int) =
        open(PageOrigin("localhost", port), { throw PortClosedException() }, {}, {})

    @Test
    fun aPageIsClosedToTheEndWhenTheOneAfterItIsCancelled() = runTest {
        val browsers = Browsers(pages, backgroundScope)
        browsers.open(3000)
        val first = pages.made.single()
        val mayClose = CompletableDeferred<Unit>()
        first.mayClose = mayClose
        val next = launch { browsers.open(4000) }
        runCurrent()
        next.cancel()
        runCurrent()
        assertFalse(first.closed)
        mayClose.complete(Unit)
        next.join()
        assertTrue(first.closed)
        val last = browsers.open(5000) as ScriptedPage
        assertFalse(last.closed)
        browsers.close(last)
        runCurrent()
        assertTrue(last.closed)
    }
}
