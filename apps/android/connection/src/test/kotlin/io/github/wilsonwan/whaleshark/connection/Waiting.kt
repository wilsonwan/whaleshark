package io.github.wilsonwan.whaleshark.connection

import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import org.junit.Assert.fail

const val WAIT_SECONDS = 30L

/** A count that threads change and tests wait on. */
class Counter {
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    private var value = 0

    fun add(delta: Int): Int = lock.withLock {
        value += delta
        changed.signalAll()
        value
    }

    fun get(): Int = lock.withLock { value }

    fun await(what: String, condition: (Int) -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS)
        lock.withLock {
            while (!condition(value)) {
                val left = deadline - System.nanoTime()
                if (left <= 0) fail("Gave up waiting for $what; the count is $value")
                changed.awaitNanos(left)
            }
        }
    }
}
