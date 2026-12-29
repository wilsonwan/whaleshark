package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadNamesTest {
    @Test
    fun aTextNamesTheThreadsThatItNamesInEveryOtherApp() {
        val examples = ExportedExamples.root.objects("threadNames")
        assertTrue(examples.isNotEmpty())
        for (example in examples) {
            val text = example.str("text")
            val threads =
                example.objects("threads").map { NameableThread(it.str("id"), it.str("title")) }
            val found = text.findThreads(threads)
            val finds =
                example
                    .getValue("finds")
                    .jsonArray
                    .map { it.jsonObject }
                    .map { find ->
                        Triple(
                            find.num("start").toInt(),
                            find.str("name"),
                            find.getValue("ids").jsonArray.map { it.jsonPrimitive.content },
                        )
                    }
            assertEquals(
                "${example.str("says")}: $text",
                finds,
                found.map { (place, fits) -> Triple(place.start, place.name, fits.map { it.id }) },
            )
            for ((place) in found) assertEquals(
                "@${place.name}",
                text.substring(place.start, place.end),
            )
        }
    }

    @Test
    fun aNameIsTheTitleAndHasTheIdOnlyAmongEqualTitles() {
        val cups = NameableThread("x7KdQa2Ws3Ed4Rf5Tg6Yh7", "Cups page")
        val other = NameableThread("b9LmQa2Ws3Ed4Rf5Tg6Yh7", "Cups page")
        val longer = NameableThread("c1LmQa2Ws3Ed4Rf5Tg6Yh7", "Cups page footer")
        assertEquals("Cups page", cups.nameAmong(listOf(cups, longer)))
        assertEquals("Cups page (x7Kd)", cups.nameAmong(listOf(cups, other, longer)))
        assertEquals("Cups page (b9Lm)", other.nameAmong(listOf(cups, other, longer)))
    }
}
