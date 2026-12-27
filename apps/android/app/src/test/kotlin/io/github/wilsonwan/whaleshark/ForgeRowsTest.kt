package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w390dp-h844dp-xhdpi")
class ForgeRowsTest : ShellFixture() {
    @Test fun titlesAndAuthorsHaveRoom() = titlesAndAuthorsFit()

    @Test
    @Config(fontScale = 1.6f)
    fun titlesAndAuthorsHaveRoomInLargeText() = titlesAndAuthorsFit()

    private fun titlesAndAuthorsFit() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        val page = fake.forge.example("pullRequests")
        val row =
            page.getValue("items").jsonArray.first().jsonObject.changed {
                put("number", 81)
                put("title", "Keep the selected branch when switching between computers")
                put("author", buildJsonObject { put("login", "alexandra-rivera") })
            }
        val answer = page.changed {
            put("items", JsonArray(listOf(row)))
            put("total", 1)
            put("next", JsonNull)
        }
        fake.forge.enqueue("pullRequests", answer)
        fake.forge.enqueue("requested-from-me", answer)
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        tap("place-FORGE")
        loaded("forge-row-81")
        assertTrue(layout("Keep the selected branch").lineCount >= 2)
        assertFalse(layout("alexandra-rivera").hasVisualOverflow)
        tag("forge-row-81").assertContentDescriptionContains("Needs your review", substring = true)
        compose.onNodeWithText("acme/widget").assertExists()
    }

    private fun layout(text: String): TextLayoutResult {
        val results = mutableListOf<TextLayoutResult>()
        compose
            .onNodeWithText(text, substring = true, useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(results))
            }
        return results.single()
    }
}
