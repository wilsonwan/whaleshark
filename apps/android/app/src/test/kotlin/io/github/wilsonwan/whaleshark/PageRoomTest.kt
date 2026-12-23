package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.connection.PageProxy
import io.github.wilsonwan.whaleshark.protocol.PortClosedException
import java.net.InetAddress
import java.net.ServerSocket
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PageRoomTest {
    @get:Rule val folder = TemporaryFolder()
    private val mark by lazy { folder.root.resolve("open-page") }
    private val ground = ScriptedGround()
    private var proxy: PageProxy? = null

    private class ScriptedGround : WebViewGround {
        val did = mutableListOf<String>()
        private val stops = mutableMapOf<String, Stop>()

        class Stop {
            val reached = CompletableDeferred<Unit>()
            val goOn = CompletableDeferred<Unit>()
        }

        /** Holds the next step of this name until it may go on. */
        fun hold(step: String) = Stop().also { stops[step] = it }

        private suspend fun step(name: String) {
            stops.remove(name)?.let {
                it.reached.complete(Unit)
                it.goOn.await()
            }
            did += name
        }

        override suspend fun route(port: Int) = step("route")

        override suspend fun unroute() = step("unroute")

        override suspend fun empty() = step("empty")
    }

    private suspend fun TestScope.enter() =
        PageRoom.enter(
            ground,
            { mark },
            {
                PageProxy(PageOrigin("localhost", 5173), backgroundScope) {
                        throw PortClosedException()
                    }
                    .also { proxy = it }
            },
        ) {
            assertTrue(mark.exists())
            it
        }

    /** Linux frees the port only after the call that waited for clients has returned. */
    private fun assertFree(port: Int) {
        val free =
            (1..100).any {
                val bound = runCatching {
                    ServerSocket(port, 1, InetAddress.getByName("127.0.0.1")).close()
                }
                    .isSuccess
                if (!bound) Thread.sleep(50)
                bound
            }
        assertTrue("Port $port is still taken", free)
    }

    private fun assertNothingLeft() {
        assertEquals("unroute", ground.did.last())
        assertFalse(mark.exists())
        assertFree(checkNotNull(proxy).port)
    }

    private fun TestScope.start(act: suspend () -> Unit): Job =
        launch(start = CoroutineStart.UNDISPATCHED) { act() }

    @Test
    fun aRoomIsEmptyBeforeAndAfter() = runTest {
        val room = enter()
        assertEquals(listOf("route", "empty"), ground.did)
        room.leave()
        assertEquals(listOf("route", "empty", "empty", "unroute"), ground.did)
        assertNothingLeft()
    }

    @Test
    fun enteringThatIsCancelledLeavesNothing() = runTest {
        for (step in listOf("route", "empty")) {
            ground.did.clear()
            val stop = ground.hold(step)
            val entering = start { enter() }
            stop.reached.await()
            assertTrue(mark.exists())
            entering.cancelAndJoin()
            assertNothingLeft()
        }
    }

    @Test
    fun enteringThatFailsLeavesNothing() = runTest {
        val failed = runCatching {
            PageRoom.enter<Unit>(
                ground,
                { mark },
                {
                    PageProxy(PageOrigin("localhost", 5173), backgroundScope) {
                            throw PortClosedException()
                        }
                        .also { proxy = it }
                },
            ) {
                error("No WebView")
            }
        }
        assertEquals("No WebView", failed.exceptionOrNull()?.message)
        assertNothingLeft()
    }

    @Test
    fun leavingRunsToItsEndWhenItIsCancelled() = runTest {
        for (step in listOf("empty", "unroute")) {
            val room = enter()
            val stop = ground.hold(step)
            val leaving = start { room.leave() }
            stop.reached.await()
            leaving.cancel()
            stop.goOn.complete(Unit)
            leaving.join()
            assertNothingLeft()
        }
    }
}
