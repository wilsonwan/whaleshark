package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class KeyShapesTest {
    @Test
    fun exportedPastesGetTheSameNameAndMask() {
        for (example in ExportedExamples.root.objects("keyShapes")) {
            val text = example.str("text")
            val match = matchKey(text)
            assertEquals(
                text,
                example.getValue("name").jsonPrimitive.contentOrNull,
                match?.shape?.name,
            )
            assertEquals(
                text,
                example.getValue("masked").jsonPrimitive.contentOrNull,
                match?.masked,
            )
        }
    }

    @Test
    fun exportedTextsHideTheSameKeys() {
        for (example in ExportedExamples.root.objects("hiddenKeys")) assertEquals(
            example.str("hidden"),
            hideKeys(example.str("text")),
        )
    }

    @Test
    fun aMatchKeepsTheTrimmedKeyOutOfItsText() {
        val key = "sk-or-" + "a1B2".repeat(10)
        val match = checkNotNull(matchKey("\n $key "))
        assertEquals(key, match.key)
        assertFalse(key in match.toString())
    }
}
