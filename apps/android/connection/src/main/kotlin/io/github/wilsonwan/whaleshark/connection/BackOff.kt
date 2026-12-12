package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

private val FIRST_WAIT = 1.seconds
private val LONGEST_WAIT = 30.seconds
private const val SPREAD = 0.2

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
