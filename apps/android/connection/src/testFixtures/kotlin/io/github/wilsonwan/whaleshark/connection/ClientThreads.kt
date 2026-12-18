package io.github.wilsonwan.whaleshark.connection

import java.util.concurrent.TimeUnit
import org.junit.Assert.fail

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
