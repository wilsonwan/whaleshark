package io.github.wilsonwan.whaleshark.hub

private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE
private const val MAX_COMPUTERS = 64

/** Keeps one computer from making the phone ring all the time. [now] is in milliseconds. */
class SoundLimit(private val now: () -> Long) {
    private val rung = linkedMapOf<String, List<Long>>()

    /** Whether a notice of [computer] may ring now. One that may counts from then on. */
    fun rings(computer: String): Boolean {
        val time = now()
        val before = rung.remove(computer).orEmpty().filter { time - it < 24 * HOUR }
        val rings = most.all { (span, count) -> before.count { time - it < span } < count }
        rung[computer] = if (rings) before + time else before
        if (rung.size > MAX_COMPUTERS) rung.remove(rung.keys.first())
        return rings
    }

    companion object {
        /** How many times one computer may ring within each span of milliseconds. */
        val most = mapOf(5 * MINUTE to 3, HOUR to 10, 24 * HOUR to 40)
    }
}
