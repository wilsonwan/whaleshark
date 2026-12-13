package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class FileMethodsTest {
    private val target = FileTarget.Session("s")

    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    private fun bad(block: () -> Unit) {
        assertThrows(JsonReadException::class.java, block)
    }

    private fun refused(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    private fun JsonObject.number(key: String, n: Long) = with(key, JsonPrimitive(n))

    private val whale = "🐋"

    @Test
    fun requestsCheckWholePathsAndCountPoints() {
        val path = whale.repeat(4096)
        assertEquals(
            path,
            readFile(target, path, MAX_SAFE_INTEGER, whale.repeat(200)).params.str("path"),
        )
        assertFalse("path" in listFiles(target).params)
        assertFalse("path" in searchFiles(target, whale.repeat(1000)).params)
        for (value in listOf("$path!", "x//y", "a/../b", ".", "a/.GiT/b", "x/", "/x", "x\u0000")) {
            refused { readFile(target, value) }
            refused { listFiles(target, value) }
            refused { searchFiles(target, "a", value) }
        }
        refused { readFile(target, "") }
        for (n in listOf(-1L, MAX_SAFE_INTEGER + 1)) refused { readFile(target, "x", n) }
        for (v in listOf("", whale.repeat(201))) refused { readFile(target, "x", known = v) }
        for (q in listOf("", "a\u0000", "a\r", "a\n", whale.repeat(1001))) refused {
            searchFiles(target, q)
        }
    }

    private val entry = json("""{"name":"x","kind":"file","size":0}""")
    private val folder =
        json(
            """{"path":"","entries":[],"truncated":true,"total":20000,"complete":false,"unlisted":0,"ignored":"none"}"""
        )

    private fun listing(entries: List<JsonObject>) = folder.with("entries", JsonArray(entries))

    private fun list(row: JsonObject) = SessionMethods.listFiles.result(listing(listOf(row)))

    @Test
    fun listingKindsCountsAndLinks() {
        assertEquals(2, SessionMethods.listFiles.result(listing(listOf(entry, entry))).entries.size)
        bad {
            SessionMethods.listFiles.result(
                listing(listOf(entry.with("ignored", JsonPrimitive(false))))
                    .with("ignored", "marked")
            )
        }
        val files = List(5001) { entry.with("name", "n$it") }
        assertEquals(5000, SessionMethods.listFiles.result(listing(files.take(5000))).entries.size)
        bad { SessionMethods.listFiles.result(listing(files)) }
        bad { SessionMethods.listFiles.result(folder.number("total", 20001)) }
        bad { SessionMethods.listFiles.result(listing(listOf(entry)).number("unlisted", 20000)) }
        bad { SessionMethods.listFiles.result(folder.with("ignored", "future")) }
        bad { SessionMethods.listFiles.result(folder.with("path", "..")) }
        bad { list(entry.with("kind", "future")) }
        for (mark in listOf(true, false)) bad { list(entry.with("ignored", JsonPrimitive(mark))) }
        for (name in listOf("", ".git", "a/b", whale.repeat(4097))) bad {
            list(entry.with("name", name))
        }
        assertEquals(
            MAX_SAFE_INTEGER,
            list(entry.with("name", whale.repeat(4096)).number("size", MAX_SAFE_INTEGER))
                .entries
                .single()
                .size,
        )
        for (n in listOf(-1L, MAX_SAFE_INTEGER + 1)) bad { list(entry.number("size", n)) }
        val link = entry.with("kind", "link")
        for (to in listOf("broken", "outside", "future")) bad {
            list(link.with("link", json("""{"to":"$to","target":"x"}""")))
        }
        bad { list(link.with("link", json("""{"to":"folder","target":".."}"""))) }
        assertEquals(
            "",
            list(link.with("link", json("""{"to":"folder","target":""}""")))
                .entries
                .single()
                .link
                ?.target,
        )
    }

    private val page =
        json(
            """{"start":0,"next":null,"size":0,"version":"v","content":{"kind":"text","text":""}}"""
        )

    @Test
    fun pageBytesVersionsAndOffsets() {
        fun read(value: JsonObject) = SessionMethods.readFile.result(value)
        fun text(value: String) = page.with("content", page.obj("content").with("text", value))
        val full = whale.repeat(262144)
        assertEquals(full, read(text(full).number("next", 1048576)).content.text)
        bad { read(text(full + "!")) }
        bad { read(text("a".repeat(1048577))) }
        assertEquals(
            MAX_SAFE_INTEGER,
            read(page.with("version", whale.repeat(200)).number("start", MAX_SAFE_INTEGER)).start,
        )
        for (version in listOf("", whale.repeat(201))) bad { read(page.with("version", version)) }
        for (n in listOf(-1L, 0L, 1048577L)) bad { read(page.number("next", n)) }
        for (key in listOf("next", "size", "start")) bad {
            read(page.number(key, MAX_SAFE_INTEGER + 1))
        }
        for (kind in listOf("unchanged", "future")) bad {
            read(page.number("next", 1).with("content", json("""{"kind":"$kind"}""")))
        }
    }

    private val line = json("""{"line":1,"text":"","cut":"none","column":0,"length":null}""")

    private fun file(lines: Int = 1, row: JsonObject = line) =
        json("""{"path":"x","more":0}""").with("lines", JsonArray(List(lines) { row }))

    private fun search(files: List<JsonObject>) =
        json("""{"complete":true,"skipped":0}""").with("files", JsonArray(files))

    @Test
    fun searchCountsAndUtf16Columns() {
        fun read(files: List<JsonObject>) = SessionMethods.searchFiles.result(search(files))
        fun single(row: JsonObject) = read(listOf(file(1, row)))
        assertEquals(500, read(List(500) { file(4) }).files.size)
        assertEquals(20, read(List(20) { file(100) }).files.size)
        bad { read(List(501) { file() }) }
        bad { read(List(20) { file(100) } + file()) }
        for (n in listOf(0, 101)) bad { read(listOf(file(n))) }
        val last =
            line
                .with("text", whale.repeat(400))
                .number("column", 798)
                .number("length", 2)
                .number("line", MAX_SAFE_INTEGER)
        assertEquals(2, single(last).files.single().lines.single().length)
        bad { single(last.number("length", 3)) }
        bad { single(line.number("column", 1)) }
        bad { single(line.number("line", 0)) }
        bad { single(line.with("text", whale.repeat(401))) }
        bad { single(line.with("cut", "future")) }
        bad { read(listOf(file().number("more", MAX_SAFE_INTEGER + 1))) }
        bad { read(listOf(file().with("path", "../x"))) }
    }

    @Test
    fun encodedArrayBudgetsIncludeDelimitersAndUnknownFields() {
        fun check(row: JsonObject, read: (JsonObject) -> Unit) {
            val left =
                8388608 - 3 - row.compactBytes().size - row.with("future", "").compactBytes().size
            read(row.with("future", "x".repeat(left)))
            bad { read(row.with("future", "x".repeat(left + 1))) }
        }
        check(entry) {
            SessionMethods.listFiles.result(listing(listOf(entry.with("name", "y"), it)))
        }
        check(file()) { SessionMethods.searchFiles.result(search(listOf(file(), it))) }
    }
}
