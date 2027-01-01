package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.RepositoryAddress.Found
import io.github.wilsonwan.whaleshark.protocol.RepositoryAddress.NoRepository
import kotlinx.serialization.json.*
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RepositoriesTest {
    @Test
    fun pullAddressesKeepTheOriginalDestination() {
        val url = "https://www.GITHUB.com:443/Acme/shop.web/pull/2147483647/?view=all#comment"
        assertEquals(
            ConversationPull(
                url,
                LinkRepository("github", "github.com", "Acme", "shop.web"),
                Int.MAX_VALUE,
            ),
            conversationPull(url),
        )
        for (address in
            listOf(
                "http://github.com/a/b/pull/1",
                "https://a@github.com/a/b/pull/1",
                "https://github.com:444/a/b/pull/1",
                "https://github.com/-a/b/pull/1",
                "https://github.com/a/../pull/1",
                "https://github.com/a/b/pull/0",
                "https://github.com/a/b/pull/2147483648",
                "https://github.com/a/b/pull/1/files",
                "https://github.com/a/b/commit/aaaaaaa",
            )) assertNull(address, conversationPull(address))
    }

    private val tides = gitHubAddress(RepositoryName("sample", "tide-tables"))

    @Test
    fun everyAddressOnGitHubBelowARepositoryNamesIt() {
        for (text in
            listOf(
                "sample/tide-tables",
                " https://github.com/sample/tide-tables ",
                "https://github.com/sample/tide-tables.git",
                "http://www.github.com/sample/tide-tables/",
                "github.com/sample/tide-tables/pull/12/files",
                "https://github.com/sample/tide-tables/blob/main/src/a.ts?plain=1#L3",
            )) assertEquals(text, tides, repositoryAddress(text))
        val ssh = "git@github.com:sample/tide-tables.git"
        assertEquals(tides.copy(url = ssh), repositoryAddress(ssh))
    }

    @Test
    fun aPageOfGitHubIsNoRepository() {
        for (text in
            listOf(
                "https://github.com",
                "github.com/sample",
                "https://github.com/settings/keys",
            )) assertEquals(text, NoRepository, repositoryAddress(text))
    }

    @Test
    fun otherGitAddressesStayAsTheyAre() {
        for ((text, url) in
            listOf(
                "https://git.example.com/team/app.git" to "https://git.example.com/team/app.git",
                "git.example.com/team/app" to "https://git.example.com/team/app",
                "me@git.example.com:team/app.git" to "me@git.example.com:team/app.git",
                "ssh://git.example.com/app" to "ssh://git.example.com/app",
            )) assertEquals(text, Found(url, url, "app", null), repositoryAddress(text))
        assertEquals("", (repositoryAddress("https://git.example.com") as Found).folder)
    }

    @Test
    fun wordsAreASearch() {
        for (text in listOf("", "tide", "tide tables", "a/b/c", "notes: tides")) assertNull(
            text,
            repositoryAddress(text),
        )
    }

    @Test
    fun cloneParentsKeepTheirSpellingInRequestsAndEvents() {
        val events = ExportedExamples.table("events").objects(CLONES_CHANGED)
        val clone = events.flatMap { it.objects("clones") }.first()
        for (path in listOf("/home/code", "//a/b\\c", "C:\\Code", "d:/Code", "\\\\?\\C:\\Code")) {
            val request = CloneRequest(clone.str("url"), parent = path)
            assertEquals(path, cloneRepository(request).params.str("parent"))
            val rows = JsonArray(listOf(clone.with("parent", path)))
            assertEquals(path, readClonesEvent(events.first().with("clones", rows)).single().parent)
        }
    }

    @Test
    fun cloneDetailsAreOptionalAndBounded() {
        val event =
            ExportedExamples.table("events").objects(CLONES_CHANGED).first {
                it.getValue("clones").jsonArray.isNotEmpty()
            }
        val job = event.getValue("clones").jsonArray.first().jsonObject
        fun read(speed: Long, details: String): Clone {
            val extended = buildJsonObject {
                for ((key, value) in job) put(key, value)
                put("bytesPerSecond", speed)
                put("gitDetails", details)
            }
            return readClonesEvent(buildJsonObject { putJsonArray("clones") { add(extended) } })
                .single()
        }
        val text = "first\n" + "x".repeat(16378)
        val clone = read(2048, text)
        assertEquals(2048L, clone.bytesPerSecond)
        assertEquals(text, clone.gitDetails)
        assertTrue(runCatching { read(-1, text) }.exceptionOrNull() is JsonReadException)
        assertTrue(runCatching { read(1, text + "x") }.exceptionOrNull() is JsonReadException)
        assertNull(readClonesEvent(event).first().bytesPerSecond)
    }

    @Test
    fun theSharedExamplesOfClonesAreRead() {
        val events = ExportedExamples.table("events").objects(CLONES_CHANGED)
        val clones = events.flatMap(::readClonesEvent)
        assertTrue(clones.any { it.state is CloneState.Running })
        for (state in clones.map { it.state }) if (state is CloneState.Running)
            assertTrue((state.percent ?: 0) in 0..100)
    }
}
