package io.github.wilsonwan.whaleshark

import kotlin.time.Duration.Companion.seconds
import kotlin.time.measureTime
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LeftOutTest {
    @Test
    fun findsWhatTheDesktopAppFinds() {
        val cases =
            Json.parseToJsonElement(
                    checkNotNull(javaClass.getResource("/left-out-cases.json")).readText()
                )
                .jsonArray
                .map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            val html = case.getValue("html").jsonPrimitive.content
            assertEquals(
                html,
                case.getValue("leftOut").jsonPrimitive.boolean,
                hasPartsLeftOut(html),
            )
        }
    }

    @Test
    fun theTimeGrowsWithTheLengthAlone() {
        val row = "<tr class=\"row\"><td class=\"name\">Tide</td></tr>"
        for (part in
            listOf(row, "<", "<a ", "<a b", "<!--", "<style>", "<img src='", "a=", "<p =\"")) {
            val html = part.repeat(4 * 1024 * 1024 / part.length)
            assertTrue(part, measureTime { hasPartsLeftOut(html) } < 10.seconds)
        }
    }
}
