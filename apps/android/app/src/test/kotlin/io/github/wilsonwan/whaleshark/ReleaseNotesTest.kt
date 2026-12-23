package io.github.wilsonwan.whaleshark

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

internal fun releaseReply(
    body: JsonElement = JsonPrimitive("The notes"),
    tag: String = "v1.0.0",
    draft: JsonElement = JsonPrimitive(false),
) =
    WebAnswer(
        JsonObject(mapOf("tag_name" to JsonPrimitive(tag), "draft" to draft, "body" to body))
            .toString()
            .encodeToByteArray()
    )

class ReleaseNotesTest {
    private val connections = mutableListOf<AnswerConnection>()

    private fun read(version: String = "1.0.0", answer: () -> WebAnswer) = runBlocking {
        ReleaseNotes(version) { url -> AnswerConnection(url, answer()).also(connections::add) }
            .read()
    }

    private fun failure(why: NotesFailure) = NotesReply.Failed(why)

    @Test
    fun itReadsTheNotesOfTheRunningVersionWithoutSigningIn() {
        assertEquals(NotesReply.Found("The notes"), read { releaseReply() })
        val connection = connections.single()
        assertEquals(RELEASE_BY_TAG + "1.0.0", connection.url.toString())
        assertFalse(connection.instanceFollowRedirects)
        assertFalse(connection.useCaches)
        assertEquals("Whaleshark/1.0.0", connection.getRequestProperty("User-Agent"))
        assertNull(connection.getRequestProperty("Authorization"))
        assertTrue(connection.closed.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun aReleaseWithoutNotesIsEmpty() {
        assertEquals(NotesReply.Found(""), read { releaseReply(JsonNull) })
    }

    @Test
    fun theDownloadsAreLeftOut() {
        val part = "<!-- downloads -->\n\n- Any words\n\n<!-- end of downloads -->\n\n"
        for ((text, shown) in
            listOf(
                part + "The notes" to "The notes",
                "Before\n" + part + "After" to "Before\nAfter",
            )) {
            assertEquals(NotesReply.Found(shown), read { releaseReply(JsonPrimitive(text)) })
        }
    }

    @Test
    fun notesThatDoNotHoldTheWholePartStayAsTheyAre() {
        for (text in
            listOf(
                "An automatic build.\n\n- A change",
                "**Download**\n\n- Android: a link\n\nThe notes",
                "<!-- downloads -->\n\nThe notes",
                "The notes\n<!-- end of downloads -->",
                "<!-- end of downloads -->\nThe notes\n<!-- downloads -->",
            )) {
            assertEquals(NotesReply.Found(text), read { releaseReply(JsonPrimitive(text)) })
        }
    }

    @Test
    fun aBuildWithoutAReleaseAsksNothing() {
        for (version in listOf("0.0.1-debug", "0.0.0", "1.2")) assertEquals(
            version,
            failure(NotesFailure.DEVELOPMENT),
            read(version) { error("Asked") },
        )
    }

    @Test
    fun eachFailureSaysWhatHappened() {
        assertEquals(failure(NotesFailure.MISSING), read { WebAnswer(404) })
        assertEquals(failure(NotesFailure.OFFLINE), read { throw IOException("no route") })
        assertEquals(failure(NotesFailure.UNREADABLE), read { WebAnswer(403) })
        assertEquals(failure(NotesFailure.UNREADABLE), read { WebAnswer(500) })
    }

    @Test
    fun noRedirectIsFollowed() {
        for (target in listOf("https://example.com/", RELEASE_BY_TAG + "1.0.1")) assertEquals(
            failure(NotesFailure.UNREADABLE),
            read { redirect(target) },
        )
        assertEquals(2, connections.size)
    }

    @Test
    fun aReplyOfAnotherShapeIsRefused() {
        val replies =
            listOf(
                releaseReply(tag = "v1.0.1"),
                releaseReply(draft = JsonPrimitive(true)),
                releaseReply(draft = JsonPrimitive("false")),
                releaseReply(JsonPrimitive(3)),
                releaseReply(JsonObject(emptyMap())),
                WebAnswer("[]".encodeToByteArray()),
                WebAnswer("<html>".encodeToByteArray()),
                WebAnswer(ByteArray(0)),
                WebAnswer(byteArrayOf(0x22, 0xC3.toByte(), 0x28, 0x22)),
                WebAnswer("[".repeat(NOTES_LIMIT).encodeToByteArray()),
            )
        for ((index, reply) in replies.withIndex()) assertEquals(
            "reply $index",
            failure(NotesFailure.UNREADABLE),
            read { reply },
        )
    }

    @Test
    fun aReplyOverTheLimitIsCutOff() {
        var given = 0
        val endless =
            object : InputStream() {
                override fun read() = 'a'.code

                override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
                    given += length
                    return length
                }
            }
        assertEquals(
            failure(NotesFailure.UNREADABLE),
            read { WebAnswer(200, emptyMap(), endless) },
        )
        assertTrue(given < 2 * NOTES_LIMIT)
    }

    @Test
    fun leavingThePageEndsTheRequest() = runBlocking {
        val asked = CountDownLatch(1)
        val ended = CountDownLatch(1)
        val connection =
            object : HttpURLConnection(URL(RELEASE_BY_TAG)) {
                override fun getResponseCode(): Int {
                    asked.countDown()
                    ended.await()
                    throw IOException("closed")
                }

                override fun connect() = Unit

                override fun disconnect() = ended.countDown()

                override fun usingProxy() = false
            }
        val reading = launch(Dispatchers.Default) { ReleaseNotes("1.0.0") { connection }.read() }
        assertTrue(asked.await(5, TimeUnit.SECONDS))
        reading.cancelAndJoin()
        assertEquals(0L, ended.count)
    }
}
