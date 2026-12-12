package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

private val FIRST_WAIT = 1.seconds
private val LONGEST_WAIT = 30.seconds
private const val SPREAD = 0.2

/**
 * Waits that double from 1 to 30 seconds, each shortened by up to a fifth. [random] gives a number
 * from 0 to 1.
 */
internal class BackOff(private val random: () -> Double) {
    private var full = FIRST_WAIT

    fun reset() {
        full = FIRST_WAIT
    }

    fun nextWait(): Duration {
        val wait = full * (1 - SPREAD * random())
        full = minOf(full * 2, LONGEST_WAIT)
        return wait
    }
}
