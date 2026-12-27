package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsagePriced
import io.github.wilsonwan.whaleshark.protocol.UsageRow
import java.math.BigInteger
import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

class UsageFiguresTest {
    @Test
    fun idleComputersLeaveTheCostHeadlineAlone() {
        val zero = BigInteger.ZERO
        val idle =
            UsageFigures(
                zero,
                zero,
                zero,
                zero,
                0,
                zero,
                zero,
                zero,
                zero,
                null,
                UsagePriced.UNPRICED,
            )
        val active = idle.copy(input = BigInteger.ONE, turns = 1)
        val reported =
            active.copy(priced = UsagePriced.REPORTED, reportedCostMicros = BigInteger.ONE)
        val estimated =
            active.copy(priced = UsagePriced.ESTIMATED, estimatedCostMicros = BigInteger.ONE)
        fun checkCost(figures: UsageFigures, expected: String) {
            for (rows in listOf(listOf(idle, figures), listOf(figures, idle))) {
                val total = checkNotNull(combine(rows))
                assertEquals(expected, headline(total, tokens = false))
                assertEquals(BigInteger.ONE, total.costMicros)
            }
        }
        checkCost(reported, "Reported cost")
        checkCost(estimated, "Estimated API cost")
    }

    @Test
    fun chartTopsAreRoundSteps() {
        assertEquals(1.0, chartCeiling(0.0), 0.0)
        assertEquals(1.2, chartCeiling(1.13), 1e-9)
        assertEquals(1.6, chartCeiling(1.5), 1e-9)
        assertEquals(800_000.0, chartCeiling(699_600.0), 1e-6)
        assertEquals(4.0, chartCeiling(4.0), 1e-9)
    }

    @Test
    fun amountsReadLikeTheDesktop() {
        assertEquals("< $0.01", dollars(BigInteger.valueOf(4_000)))
        assertEquals("$0.00", dollars(BigInteger.ZERO))
        assertEquals("$1,234.57", dollars(BigInteger.valueOf(1_234_565_000)))
        assertEquals("950", compact(950.0))
        assertEquals("1.28M", compact(1_281_000.0))
        assertEquals("26.4K", compact(26_400.0))
    }

    @Test
    fun timeLeftDropsMinutesAfterADay() {
        assertEquals("2h 5m", timeLeft(7_500_000))
        assertEquals("1d 2h", timeLeft(93_600_000 + 60_000))
        assertEquals("1m", timeLeft(1))
    }

    @Test
    fun aDayIsHourlyAndLongerRangesStartEachDay() {
        val now = 1_765_000_000_000L
        val hourly = usageRange(1, now, ZoneOffset.UTC)
        assertEquals(24, hourly.size)
        assertEquals(3_600_000L, hourly[1] - hourly[0])
        val week = usageRange(7, now, ZoneOffset.UTC)
        assertEquals(7, week.size)
        assertTrue(week.all { it % 86_400_000L == 0L })
        assertTrue(week.last() <= now)
    }

    @Test
    fun aRemovedProjectSaysSoInTheBreakdown() {
        val figures =
            UsageFigures(
                BigInteger.ONE,
                BigInteger.ZERO,
                BigInteger.ZERO,
                BigInteger.ZERO,
                1,
                BigInteger.ZERO,
                BigInteger.ZERO,
                BigInteger.ZERO,
                null,
                null,
                UsagePriced.UNPRICED,
            )
        assertEquals("Payments", UsageRow.Project(figures, "p", "Payments").label())
        assertEquals(
            "Payments (removed)",
            UsageRow.Project(figures, "p", "Payments", removed = true).label(),
        )
    }
}
