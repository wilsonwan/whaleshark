package io.github.wilsonwan.whaleshark.saved

import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SavedPromptsTest {
    private fun TestScope.quiet() {
        advanceTimeBy(QUIET + 1.milliseconds)
        runCurrent()
    }

    private val SharedSettings.names
        get() = prompts.all.value.map { it.name }

    @Test
    fun aPromptReachesTheOtherDevicesAndStaysOverARestart() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        val tablet = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        meet(tablet, "kiln", kiln)
        assertNull(phone.prompts.save(" review ", "Look for mistakes."))
        assertNull(phone.prompts.save("Ask", "What do you think?"))
        quiet()
        tablet.leave("kiln")
        meet(tablet, "kiln", kiln)
        assertEquals(phone.prompts.all.value, tablet.prompts.all.value)
        assertEquals(listOf("Ask", "review"), tablet.names)
        assertEquals(phone.prompts.all.value, phone(storage).prompts.all.value)
    }

    @Test
    fun aRemovedPromptGoesEverywhereAndComesBackWithUndo() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        phone.prompts.save("Review", "Look for mistakes.")
        val review = phone.prompts.all.value.single()
        phone.prompts.remove(review.id)
        assertTrue(phone.names.isEmpty())
        quiet()
        assertEquals(JsonNull, kiln.puts().last()["prompt/${review.id}"])
        phone.prompts.restore(review)
        assertEquals(listOf(review), phone.prompts.all.value)
    }

    @Test
    fun aKeyATextThatIsTooLongAndOneWithoutRoomAreRefused() = runTest {
        val prompts = phone().prompts
        val key = "ghp_" + "a1B2".repeat(9)
        assertTrue(checkNotNull(prompts.save("Key", "Use $key now")).contains("key"))
        val long = "x".repeat(32 * 1024)
        assertEquals("This text is too long for a saved prompt.", prompts.save("Long", long))
        val most = long.drop(100)
        for (number in 1..16) assertNull(prompts.save("P$number", most))
        assertEquals(
            "There is no room for more saved prompts. Remove one first.",
            prompts.save("One more", most),
        )
        assertNull(prompts.save("P1 again", most, prompts.all.value.first().id))
        assertEquals("A saved prompt needs a name and a text.", prompts.save(" ", "Text"))
    }

    @Test
    fun aNameToBeginWithIsTheFirstSentenceCutAtAWord() {
        assertEquals("Write a test", SavedPrompts.nameFor("\n Write a test\nfirst"))
        assertEquals(
            "Look for mistakes in the changes and",
            SavedPrompts.nameFor("Look for mistakes in the changes and write them down"),
        )
        assertEquals(
            "Look for mistakes",
            SavedPrompts.nameFor("Look for mistakes. Then stop."),
        )
        assertEquals("Read v1.2 of it", SavedPrompts.nameFor("Read v1.2 of it"))
        assertEquals("x".repeat(40), SavedPrompts.nameFor("x".repeat(90)))
    }
}
