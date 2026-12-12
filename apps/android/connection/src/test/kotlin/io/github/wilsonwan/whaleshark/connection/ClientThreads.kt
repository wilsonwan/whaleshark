package io.github.wilsonwan.whaleshark.connection

import java.util.concurrent.TimeUnit
import org.junit.Assert.fail

/**
 * Finds threads that still run the SSH client: a frame of the library or of our socket transport on
 * any live thread. Shared coroutine pool threads that are parked between tasks hold neither.
 */
object ClientThreads {
    private val clientFrames =
        listOf(
            "org.connectbot.sshlib.",
            "io.github.wilsonwan.whaleshark.connection.SocketTransport",
        )

    fun running(): List<String> =
        Thread.getAllStackTraces()
            .filter { (_, frames) ->
                frames.any { frame -> clientFrames.any { frame.className.startsWith(it) } }
            }
            .map { (thread, frames) -> "${thread.name}: ${frames.take(8).joinToString(" < ")}" }

    /** Threads that the client started and that are not shared coroutine pool threads. */
    fun startedSince(before: Set<Thread>): List<String> =
        Thread.getAllStackTraces()
            .keys
            .filter { it !in before && it.isAlive }
            .map { it.name }
            .filterNot { name -> sharedPools.any { name.startsWith(it) } }

    private val sharedPools =
        listOf("DefaultDispatcher-worker", "kotlinx.coroutines.DefaultExecutor", "sshd-", "test-")

    fun awaitNone() {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS)
        while (running().isNotEmpty()) {
            if (System.nanoTime() > deadline) fail("Still running: ${running()}")
            Thread.yield()
        }
    }
}
