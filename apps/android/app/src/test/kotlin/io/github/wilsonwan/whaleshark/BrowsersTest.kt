package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.protocol.PortClosedException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BrowsersTest {
    private val pages = ScriptedPages()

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
        val last = checkNotNull(browsers.open(5000)) as ScriptedPage
        assertFalse(last.closed)
        browsers.close(last)
        runCurrent()
        assertTrue(last.closed)
    }
}
