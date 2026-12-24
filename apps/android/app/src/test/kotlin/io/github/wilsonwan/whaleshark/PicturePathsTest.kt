package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PicturePathsTest {
    private suspend fun blocks(source: String) = parseMarkdown(source, pictures = true)

    private fun List<MarkdownBlock>.words() = map {
        when (it) {
            is MarkdownBlock.Prose -> it.text.text
            is MarkdownBlock.Picture -> "[${it.alt}|${it.address}]"
            else -> it.toString()
        }
    }

    @Test
    fun anAddressOfAPictureFileIsAPath() {
        assertEquals("out/map.png", picturePath("out/map.png"))
        assertEquals("out/map.PNG", picturePath("./out//./map.PNG"))
        assertEquals("a b/ü.webp", picturePath("a%20b/%C3%BC.webp"))
        assertEquals("/home/mia/map.jpg", picturePath("/home/mia/map.jpg"))
        assertEquals("/home/mia/map.jpg", picturePath("file:///home/mia/map.jpg"))
        assertEquals("C:/work/map.gif", picturePath("file:///C:/work/map.gif"))
        assertEquals("out/map.svg", picturePath("out/map.svg"))
        assertEquals("100%.png", picturePath("100%.png"))
        assertEquals("%FF.png", picturePath("%FF.png"))
    }

    @Test
    fun everyOtherAddressIsNone() {
        for (address in
            listOf(
                "https://example.com/map.png",
                "HTTP://example.com/map.png",
                "//example.com/map.png",
                "file://example.com/map.png",
                "data:image/png;base64,AAAA",
                "content://media/map.png",
                "../map.png",
                "out/%2E%2E/map.png",
                "out/%00map.png",
                "notes.txt",
                "",
            )) assertNull(address, picturePath(address))
    }

    @Test
    fun anAddressOfAFileIsAPathAndALine() {
        assertEquals(FilePlace("src/a b.js"), filePlace("src/a%20b.js"))
        assertEquals(FilePlace("checkout.js", 12), filePlace("checkout.js:12"))
        assertEquals(FilePlace("src/a.js", 12), filePlace("./src/a.js:12:4"))
        assertEquals(FilePlace("src/a.js", 12), filePlace("src/a.js:12-18"))
        assertEquals(FilePlace("docs/n.md", 3), filePlace("docs/n.md#L3-L9"))
        assertEquals(FilePlace("docs/n.md", 3), filePlace("docs/n.md#L3C2"))
        assertEquals(FilePlace("docs/n.md"), filePlace("docs/n.md#the-lamp"))
        assertEquals(FilePlace("/home/mia/a.js", 7), filePlace("file:///home/mia/a.js#L7"))
        for (address in
            listOf(
                "https://example.com/a.js",
                "mailto:mia@example.com",
                "www.example.com",
                "//example.com/a.js",
                "#the-lamp",
                "../a.js",
                "",
            )) assertNull(address, filePlace(address))
    }

    @Test
    fun aPathInsideTheFolderIsShownFromThere() {
        assertEquals("src/a.js", pathInside("/home/mia/lamp/src/a.js", "/home/mia/lamp/"))
        assertEquals("/home/mia/lamps/a.js", pathInside("/home/mia/lamps/a.js", "/home/mia/lamp"))
        assertEquals("/home/mia/lamp", pathInside("/home/mia/lamp", "/home/mia/lamp"))
        assertEquals("src\\a.js", pathInside("C:\\lamp\\src\\a.js", "C:\\lamp"))
        assertEquals("/a.js", pathInside("/a.js", null))
    }

    @Test
    fun headingsAndCellsHaveNoSpaceAroundThem() = runTest {
        val (heading, table) = blocks("##  The lamp\n\n| a | b |\n| --- | --- |\n| one |  two |")
        assertEquals("The lamp", (heading as MarkdownBlock.Prose).text.text)
        assertEquals(
            listOf(listOf("a", "b"), listOf("one", "two")),
            (table as MarkdownBlock.Table).rows.map { row -> row.map { it.text } },
        )
    }

    @Test
    fun anAddressThatIsItsOwnCaptionStandsOnce() = runTest {
        assertEquals(listOf("src/a.js"), blocks("[src/a.js](src/a.js)").words())
        assertEquals(listOf("line 12 src/a.js:12"), blocks("[line 12](src/a.js:12)").words())
    }

    @Test
    fun aPictureStandsBetweenTheWordsAroundIt() = runTest {
        assertEquals(
            listOf("Before:", "[the map|out/map.png]", "and after"),
            blocks("Before: ![the map](out/map.png) and after").words(),
        )
        assertEquals(
            listOf("[|a b.png]", "[two|b.png]"),
            blocks("![](<a b.png>)\n![two][it]\n\n[it]: b.png").words(),
        )
    }

    @Test
    fun aPictureInAListIsFoundInItsPlace() = runTest {
        val found = blocks("![a](a.png)\n\n- one\n\n  ![b](b.png)\n\n> ![c](c.png)")
        assertEquals(listOf("a.png", "b.png", "c.png"), found.pictures().map { it.address })
    }

    @Test
    fun aPictureBelongsToThePartOfTheReplyThatHoldsIt() = runTest {
        val parts = listOf("![a](a.png)\n\n", "![b](b.png)")
        val ends = listOf(parts[0].length, parts[0].length + parts[1].length)
        val source =
            MarkdownSource(
                "i1",
                listOf("i1" to 1L, "i2" to 1L),
                parts.joinToString(""),
                false,
                ends = ends,
            )
        val found = blocks(source.text).pictures()
        assertEquals(listOf("i1", "i2"), found.map { source.itemAt(it.at) })
        assertEquals("i1", source.copy(ends = emptyList()).itemAt(500))
    }

    @Test
    fun aPictureOnTheWebStaysALink() = runTest {
        val source = "See ![it](https://example.com/a.png) and ![x](drawing.pdf)"
        val prose = blocks(source).single() as MarkdownBlock.Prose
        assertEquals("See it https://example.com/a.png and x drawing.pdf", prose.text.text)
        assertEquals(
            listOf("https://example.com/a.png"),
            prose.text.getStringAnnotations("address", 0, prose.text.length).map { it.item },
        )
    }

    @Test
    fun withoutPicturesEveryImageIsText() = runTest {
        val prose = parseMarkdown("![the map](out/map.png)").single() as MarkdownBlock.Prose
        assertEquals("the map out/map.png", prose.text.text)
    }
}
