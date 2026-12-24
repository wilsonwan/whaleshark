package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DiffLine
import io.github.wilsonwan.whaleshark.protocol.LineKind
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChangedWordsTest {
    @Test
    fun findsWhatTheDesktopAppFinds() {
        val cases =
            Json.parseToJsonElement(
                    checkNotNull(javaClass.getResource("/changed-words-cases.json")).readText()
                )
                .jsonArray
                .map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            val name = case.getValue("name").jsonPrimitive.content
            val old = case.getValue("old").jsonPrimitive.content
            val next = case.getValue("next").jsonPrimitive.content
            val found = changedWords(old, next)
            val changed = case.getValue("changed")
            if (changed is JsonNull) {
                assertNull(name, found)
                continue
            }
            fun wanted(side: String) =
                (changed as JsonObject).getValue(side).jsonArray.map { it.jsonPrimitive.content }
            assertEquals(name, wanted("old"), found?.old?.map { old.substring(it.start, it.end) })
            assertEquals(name, wanted("next"), found?.new?.map { next.substring(it.start, it.end) })
        }
    }

    @Test
    fun aRemovedLineIsComparedWithTheOneInItsPlace() {
        val lines =
            listOf(
                DiffLine(LineKind.CONTEXT, "start();"),
                DiffLine(LineKind.REMOVED, "add(1, 2);"),
                DiffLine(LineKind.REMOVED, "add(3, 4);"),
                DiffLine(LineKind.ADDED, "add(1, 9);"),
                DiffLine(LineKind.CONTEXT, "add(1, 5);"),
                DiffLine(LineKind.ADDED, "add(1, 6);"),
            )
        assertEquals(
            listOf(
                emptyList(),
                listOf(Span(7, 8)),
                emptyList(),
                listOf(Span(7, 8)),
                emptyList(),
                emptyList(),
            ),
            changedWords(lines),
        )
    }

    @Test
    fun linesOfManyPiecesAreComparedByTheirEnds() {
        val same = "a, ".repeat(100)
        val found = changedWords("first $same last;", "second $same end;")
        assertNull(found)
        assertNull(changedWords("a".repeat(2001), "a".repeat(2002)))
    }
}
