package io.github.wilsonwan.whaleshark.protocol

import java.math.BigInteger
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class UsagePricesTest {
    @Test
    fun namesAndPricesRoundTripTogetherOrSeparately() {
        val price =
            Json.parseToJsonElement(
                """[{"agent":null,"model":"a","input":0.000001,"output":2,"cacheRead":0,"cacheWrite":1}]"""
            )
        val names = Json.parseToJsonElement("""[{"agent":"pi","model":"b","countAs":"a"}]""")
        val rows = readPrices(price, "prices")
        val aliases = readAliases(names, "names")
        val update = SettingsChange(priceOverrides = rows, modelAliases = aliases)
        assertEquals(price, update.json()["priceOverrides"])
        assertEquals(names, update.json()["modelAliases"])
        assertFalse("modelAliases" in update.copy(modelAliases = null).json())
        assertThrows(IllegalArgumentException::class.java) {
            changeSettings(update.copy(modelAliases = aliases + ModelAlias(null, "A", "B")))
        }
    }

    @Test
    fun readsPersonalRatesAndExactSpeedAmountsAlongsideOlderFigures() {
        val totals =
            Json.parseToJsonElement(
                    """{"input":840000,"output":0,"cacheRead":0,"cacheWrite":0,"turns":1,
            "estimatedCostMicros":0,"reportedCostMicros":0,"unpricedTokens":0,
            "cacheHitRate":null,"priced":"estimated"}"""
                )
                .jsonObject
        val row =
            JsonObject(
                totals +
                    buildJsonObject {
                        put("agent", "pi")
                        put("model", "a")
                        put("customPrice", true)
                        putJsonObject("speed") {
                            put("standardCostMicros", 0)
                            put("fastCostMicros", "9007199254740995")
                            put("extraCostMicros", JsonNull)
                            put("partial", true)
                        }
                    }
            )
        val report =
            readUsageReport(
                Fields(
                    buildJsonObject {
                        put("totals", totals)
                        put("rows", JsonArray(listOf(row)))
                        put("pricesAsOf", JsonNull)
                        put("next", JsonNull)
                        put("overridden", 1)
                    },
                    "report",
                )
            )
        assertNull(report.totals.speed)
        val model = report.rows.single() as UsageRow.Model
        assertTrue(model.customPrice)
        assertEquals(
            SpeedCost(BigInteger.ZERO, BigInteger("9007199254740995"), null, true),
            model.figures.speed,
        )
    }
}
