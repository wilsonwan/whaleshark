package io.github.wilsonwan.whaleshark

import kotlin.system.measureTimeMillis
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FileNamesTest {
    private fun words(text: String, code: Boolean = false) =
        namedWords(text, code).map { text.substring(it.start, it.end) }

    @Test
    fun mediaNamesMayHaveAnEndingStartingWithADigit() {
        assertEquals(
            listOf("clip.3gp", "part.3GP"),
            words("Watch clip.3gp and part.3GP. Skip v1.2 and part.3xx."),
        )
    }

    private fun places(text: String) = namedWords(text).map { it.place }

    @Test
    fun aNameIsAWordWithAFolderOrAnEndingWithoutTheMarksAroundIt() {
        assertEquals(
            listOf("src/pay/client.ts", "docs/guide.md", "retry.ts"),
            words("See src/pay/client.ts, (docs/guide.md) and retry.ts."),
        )
        assertEquals(
            listOf("./scripts/build", "/work/a.ts", "C:\\shop\\b.ts", ".github/ci.yml"),
            words("“./scripts/build” /work/a.ts C:\\shop\\b.ts .github/ci.yml"),
        )
    }

    @Test
    fun closingTagsAreNotFiles() {
        val text = "Close </div> and </View.Title> then see /div and </tmp/report.md>"
        assertEquals(listOf("/div", "/tmp/report.md"), words(text))
        assertEquals(emptyList<String>(), words("</details>", code = true))
    }

    @Test
    fun aNameMayPointAtALine() {
        assertEquals(
            listOf(FilePlace("src/a.ts", 42), FilePlace("b.ts", 7), FilePlace("c.ts", 12)),
            places("src/a.ts:42, b.ts:7:3 c.ts#L12-L20"),
        )
    }

    @Test
    fun addressesNumbersAndPlainWordsAreNoNames() {
        val text = "https://example.com/a.ts www.example.com/b 1.5 v2.0 and Makefile. Yes… x:3"
        assertEquals(emptyList<String>(), words(text))
    }

    @Test
    fun aWordByItselfInCodeNeedsNoEnding() {
        assertEquals(listOf("Makefile"), words("Makefile", true))
        assertEquals(emptyList<String>(), words("make all", true))
        assertEquals(listOf("src/a.test.ts"), words("pnpm test src/a.test.ts", true))
    }

    @Test
    fun aLongTextWithoutSpacesTakesLittleTime() {
        val took = measureTimeMillis {
            for (piece in listOf("a/", "a.", "(", ")")) words(piece.repeat(100_000) + "x")
        }
        assertTrue("$took ms", took < 2000)
    }

    @Test
    fun aCaptionStaysOutOfFileNamesEvenWhenItsLinkCannotOpen() = runTest {
        for (caption in
            listOf(
                "[/tmp/a.md](vscode://file/tmp/a.md)",
                "[`/tmp/a.md`](vscode://file/tmp/a.md:3)",
                "[/tmp/a.md](sandbox:/tmp/a.md)",
                "[/tmp/a.md](#x)",
                "[/tmp/a.md]()",
                "[/tmp/a.md](file://host/tmp/a.md)",
                "[**/tmp/a.md**][ref]\n\n[ref]: #x",
                "![/tmp/a.md](#x)",
                "[![/tmp/a.md](/tmp/clip.mp4)](#x)",
            )) {
            val blocks = parseMarkdown("See /tmp/b.md and $caption")
            val text = (blocks.single() as MarkdownBlock.Prose).text
            assertTrue(caption, text.text.startsWith("See /tmp/b.md and /tmp/a.md"))
            assertEquals(
                caption,
                listOf("/tmp/b.md"),
                text.getStringAnnotations(NAME, 0, text.length).map { it.item },
            )
            assertTrue(caption, text.getStringAnnotations(FILE, 0, text.length).isEmpty())
        }
    }

    @Test
    fun namesAreMarkedInWordsAndCodeButNotInLinksOrBlocksOfCode() = runTest {
        val blocks =
            parseMarkdown(
                "a.ts `Makefile` Makefile [b.ts](c.ts) https://x.io/d.ts\n\n```\ne.ts\n```"
            )
        val text = (blocks.first() as MarkdownBlock.Prose).text
        assertEquals(
            listOf("a.ts", "Makefile"),
            text.getStringAnnotations(NAME, 0, text.length).map { it.item },
        )
    }
}
