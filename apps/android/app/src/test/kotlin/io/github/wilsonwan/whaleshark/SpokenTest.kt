package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class SpokenTest {
    private fun spoken(markdown: String, skipCode: Boolean = true) = runBlocking {
        spokenParts(parseMarkdown(markdown, pictures = true), skipCode)
    }

    private val reply =
        """
        # Result

        The build **passed** on [the runner](https://ci.example/run/1), see https://ci.example/log.

        - First item
        - Second item, with `readAloud.start`

        | Test | Time |
        | --- | --- |
        | unit | 2 s |

        ```ts
        const x = 1;
        ```

        > Quoted line.

        ---

        Done.
        """
            .trimIndent()

    /** The same answer and the same words as in the test of the desktop's `spokenUnits`. */
    @Test
    fun aReplyIsReadAsOnTheDesktop() {
        assertEquals(
            listOf(
                "Result.",
                "The build passed on the runner, see a link.",
                "First item.",
                "Second item, with readAloud start.",
                "Test, Time.",
                "unit, 2 s.",
                "Quoted line.",
                "Done.",
            ),
            spoken(reply),
        )
        assertTrue("const x 1." in spoken(reply, skipCode = false))
    }

    @Test
    fun addressesAndPathsAreNotSpelledOut() {
        assertEquals(listOf("Open a link."), spoken("Open <https://example.com/a>."))
        assertEquals(listOf("See the start file."), spoken("See [the start file](src/start.ts)."))
        assertEquals(listOf("a b c d e."), spoken("a \\| b ~~c~~ #d `e`"))
    }

    @Test
    fun aPictureIsReadAsWhatItShows() {
        assertEquals(listOf("The new page."), spoken("![The new page](shots/page.png)"))
        assertEquals(listOf("A chart."), spoken("![A chart](https://example.com/a.png)"))
        assertEquals(emptyList<String>(), spoken("![](shots/page.png)"))
    }

    @Test
    fun nothingButCodeHasNothingToSay() {
        assertEquals(emptyList<String>(), spoken("```\nx\n```"))
        assertEquals(emptyList<String>(), spoken("---"))
    }
}
