package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.SpeedCost
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsagePriced
import io.github.wilsonwan.whaleshark.protocol.UsageRow
import java.math.BigInteger
import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

class UsageFiguresTest {
    @Test
    fun fastEstimatesKeepUnknownDistinctFromFree() {
        val zero = BigInteger.ZERO
        val one = BigInteger.ONE
        val fast =
            UsageFigures(
                one,
                zero,
                zero,
                zero,
                1,
                zero,
                one,
                zero,
                null,
                null,
                UsagePriced.ESTIMATED,
                SpeedCost(zero, one, one, false),
            )
        val older = fast.copy(speed = null)
        val unknown = fast.copy(speed = SpeedCost(zero, one, null, true))
        assertNull(combine(listOf(older, older))?.speed)
        assertNull(combine(listOf(older, unknown))?.speed?.extraCostMicros)
        assertEquals(SpeedCost(one, one, one, true), combine(listOf(older, fast))?.speed)
        assertEquals(SpeedCost(zero, one + one, one, true), combine(listOf(fast, unknown))?.speed)
        assertEquals(
            SpeedCost(zero, one + one, one + one, false),
            combine(listOf(fast, fast))?.speed,
        )
    }

    @Test
    fun openingAPriceKeepsUntouchedRowsOutOfOtherChanges() {
        val zero = BigInteger.ZERO
        val figures =
            UsageFigures(
                BigInteger.ONE,
                zero,
                zero,
                zero,
                1,
                zero,
                zero,
                BigInteger.ONE,
                null,
                null,
                UsagePriced.UNPRICED,
            )
        val kelp = PriceDraft(null, "kelp", rates = listOf("1", "3", "2", "1"))
        val reef = kelp.copy(model = "reef")
        val edits = PriceEdits()
        edits.sync(listOf(kelp))
        edits.select(UsageRow.Model(figures, "codex", "reef"))
        assertFalse(edits.dirty)
        assertTrue(CheckedPrices(edits.draft).valid)
        edits.reset(1)
        edits.clearSelection()
        assertTrue(edits.rows.isEmpty())
        edits.restore()
        assertEquals(listOf(kelp), edits.rows)

        edits.sync(listOf(kelp, reef))
        edits.select(UsageRow.Model(figures, "codex", "Reef"))
        val preview = edits.rows.first()
        assertEquals(reef.rates, preview.rates)
        assertFalse(edits.dirty)
        val changed = kelp.copy(rates = listOf("9", "3", "2", "1"))
        edits.edit(listOf(preview, changed, reef))
        assertEquals(listOf(changed.price(), reef.price()), edits.change(true, true).priceOverrides)
        val edited = preview.copy(countAs = "bay")
        edits.edit(listOf(edited, changed, reef))
        edits.clearSelection()
        assertEquals(listOf(edited, changed, reef), edits.rows)
    }

    @Test
    fun mappedNamesKeepTheirOwnRatesAndRejectMixedLoops() {
        val row = PriceDraft(null, "reef", rates = listOf("2", "0", "", "0"))
        val alias = row.copy(countAs = "bay")
        val price = checkNotNull(alias.price())
        assertEquals(price.input, price.cacheRead)
        assertEquals(0, price.cacheWrite.signum())
        assertFalse(CheckedPrices(listOf(alias, PriceDraft("pi", "BAY", "Reef"))).valid)
        assertFalse(CheckedPrices(listOf(row.copy(rates = listOf("", "1", "", "")))).valid)
        val edits = PriceEdits()
        edits.sync(listOf(alias))
        edits.reset(0)
        assertEquals(listOf(row), edits.rows)
        assertEquals(emptyList<String>(), edits.change(true, true).changed?.get("priceOverrides"))
        assertEquals(listOf("/reef"), edits.change(true, true).changed?.get("modelAliases"))
        edits.restore()
        assertFalse(edits.dirty)
        edits.edit(listOf(row))
        edits.sync(listOf(alias, PriceDraft("pi", "other", "target")))
        assertEquals(2, edits.rows.size)
        assertNull(edits.change(false, false).modelAliases)
        val updated = row.copy(rates = listOf("3", "1", "", ""))
        edits.sync(listOf(updated.copy(countAs = "bay")))
        assertEquals(listOf(updated), edits.rows)
        assertEquals(emptyList<String>(), edits.change(true, true).changed?.get("priceOverrides"))
        edits.edit(listOf(alias.copy(rates = listOf("1.", "", "", ""))))
        assertEquals(listOf(updated.price()), edits.change(true, true).priceOverrides)
    }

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
