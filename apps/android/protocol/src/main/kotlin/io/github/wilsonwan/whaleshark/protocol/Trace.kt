package io.github.wilsonwan.whaleshark.protocol

import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.random.Random

/**
 * Names one piece of work: [trace] is shared by everything that one act of a person led to. Both
 * are lowercase hexadecimal, [trace] of 32 digits and [span] of 16, and neither is all zero.
 */
data class Trace(val trace: String, val span: String) {
    /** As a W3C `traceparent` of version 00. */
    override fun toString() = "00-$trace-$span-01"

    companion object {
        private val parent = Regex("00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-[0-9a-f]{2}")

        /** Reads a `traceparent` of version 00. Null for anything else. */
        fun read(value: String): Trace? =
            parent.matchEntire(value)?.destructured?.let { (trace, span) -> Trace(trace, span) }

        /** A new piece of work, as a part of [of] when that is given. */
        fun new(of: Trace? = null) = Trace(of?.trace ?: hex(16), hex(8))

        private fun hex(bytes: Int): String {
            val values = Random.nextBytes(bytes)
            values[0] = (values[0].toInt() or 1).toByte()
            return values.joinToString("") { "%02x".format(it) }
        }
    }
}

/** The calls made in a coroutine with this in its context are parts of [trace]. */
class Traced(val trace: Trace) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<Traced>
}
