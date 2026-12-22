package io.github.wilsonwan.whaleshark

import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException

private val nightlyPattern =
    Regex(
        "((?:0|[1-9][0-9]{0,2})\\.(?:0|[1-9][0-9]{0,2})\\.(?:0|[1-9][0-9]{0,2}))-nightly\\.(20[0-9]{6})\\.([1-9][0-9]?)"
    )

/** A nightly version, `<base>-nightly.<YYYYMMDD>.<n>`, with a published base and a real date. */
internal class Nightly private constructor(base: String, val date: Int, val number: Int) :
    Comparable<Nightly> {
    private val parts = base.split('.').map(String::toInt)

    /** The Android version code a nightly build of this version has: `YYMMDDNN`. */
    val code
        get() = (date - 20_000_000L) * 100 + number

    /** SemVer order, which for two nightlies is their base, then their date, then their counter. */
    override fun compareTo(other: Nightly): Int {
        for (i in 0..2) if (parts[i] != other.parts[i]) return parts[i].compareTo(other.parts[i])
        if (date != other.date) return date.compareTo(other.date)
        return number.compareTo(other.number)
    }

    companion object {
        fun parse(value: String): Nightly? {
            val (base, date, number) =
                nightlyPattern.matchEntire(value)?.destructured ?: return null
            if (!release(base)) return null
            try {
                LocalDate.parse(date, DateTimeFormatter.BASIC_ISO_DATE)
            } catch (_: DateTimeParseException) {
                return null
            }
            return Nightly(base, date.toInt(), number.toInt())
        }
    }
}

/**
 * Which releases a build follows: the one its own version belongs to. A build trusts only its own
 * channel's key, and moves only to a newer version of its own channel.
 */
internal enum class ReleaseChannel(val keyFile: String, val namespace: String) {
    STABLE("release-key.pub", "whaleshark-release"),
    NIGHTLY("nightly-key.pub", "whaleshark-nightly");

    /** Whether [version] is one that this channel publishes. */
    fun publishes(version: String) =
        when (this) {
            STABLE -> release(version)
            NIGHTLY -> Nightly.parse(version) != null
        }

    fun newer(version: String, running: String): Boolean =
        when (this) {
            STABLE -> newerRelease(version, running)
            NIGHTLY -> {
                val offered = Nightly.parse(version)
                val current = Nightly.parse(running)
                offered != null && current != null && offered > current
            }
        }

    /** The version code that a build of [version] must have, when the channel fixes one. */
    fun code(version: String): Long? =
        when (this) {
            STABLE -> null
            NIGHTLY -> Nightly.parse(version)?.code
        }

    companion object {
        fun of(running: String) = if (Nightly.parse(running) != null) NIGHTLY else STABLE
    }
}
