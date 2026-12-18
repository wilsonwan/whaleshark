package io.github.wilsonwan.whaleshark

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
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
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.*
import org.junit.Test

/** Cases that the desktop app's code judged, from `scripts/android-update-export.ts`. */
internal object UpdateExamples {
    val all =
        Json.parseToJsonElement(
                checkNotNull(javaClass.classLoader!!.getResource("update-examples.json")).readText()
            )
            .jsonObject

    fun cases(name: String) = all.getValue(name).jsonArray.map { it.jsonObject }

    val good = cases("signatures").first()
    val key = checkNotNull(ReleaseKey.read(good.text("key")))
    val sums = good.text("sums").toByteArray(Charsets.ISO_8859_1)
    val signature = good.text("signature").encodeToByteArray()
    val digest = cases("lists").first().text("apk")
}

internal fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

class ReleaseSignatureTest {
    @Test
    fun itAgreesWithTheDesktopAppOnEverySignature() {
        val cases = UpdateExamples.cases("signatures")
        assertTrue(cases.size > 30)
        for (case in cases) {
            val sums = case.text("sums").toByteArray(Charsets.ISO_8859_1)
            val signs = ReleaseKey.read(case.text("key"))?.signs(sums, case.text("signature"))
            val expected = case.getValue("ok").jsonPrimitive.boolean
            assertEquals(case.text("name"), expected, signs == true)
        }
    }

    @Test
    fun itAgreesWithTheDesktopAppOnEveryList() {
        val cases = UpdateExamples.cases("lists")
        assertTrue(cases.size > 50)
        for (case in cases) {
            val name = case.text("name")
            val sums = case.text("sums").toByteArray(Charsets.ISO_8859_1)
            val files =
                (case.getValue("files") as? JsonObject)?.mapValues {
                    it.value.jsonPrimitive.content
                }
            assertEquals(name, files, readSignedList(sums))

            val key = checkNotNull(ReleaseKey.read(case.text("key")))
            val web =
                signed(sums, key, { WebAnswer(case.text("signature").encodeToByteArray()) }) {
                    error(it)
                }
            val digest = case.getValue("apk").jsonPrimitive.contentOrNull
            fun read() = runBlocking { web.files.digest("1.2.3") }
            if (digest != null) assertEquals(name, digest, read())
            else assertThrows(name, Unreadable::class.java) { read() }
        }
        assertEquals(UpdateExamples.all.text("apk"), apkName("1.2.3"))
    }

    @Test
    fun theLimitsAreTheSame() {
        val limits = UpdateExamples.all.getValue("limits").jsonObject
        fun limit(name: String) = limits.getValue(name).jsonPrimitive.long
        assertEquals(limit("sums"), SUMS_LIMIT.toLong())
        assertEquals(limit("signature"), SIGNATURE_LIMIT.toLong())
        assertEquals(limit("key"), KEY_LIMIT.toLong())
        assertEquals(limit("apk"), APK_LIMIT)
    }
}

internal class WebAnswer(
    val status: Int = 200,
    val headers: Map<String, List<String>> = emptyMap(),
    val body: InputStream = ByteArrayInputStream(ByteArray(0)),
) {
    constructor(
        bytes: ByteArray,
        headers: Map<String, List<String>> = mapOf("Content-Length" to listOf("${bytes.size}")),
    ) : this(200, headers, ByteArrayInputStream(bytes))
}

internal fun redirect(vararg targets: String) =
    WebAnswer(302, if (targets.isEmpty()) emptyMap() else mapOf("location" to targets.toList()))

internal class AnswerConnection(url: URL, private val answer: WebAnswer) : HttpURLConnection(url) {
    val closed = CountDownLatch(1)

    override fun getResponseCode() = answer.status

    override fun getHeaderFields(): Map<String?, List<String>> =
        answer.headers + mapOf(null to listOf("HTTP/1.1 ${answer.status}"))

    override fun getInputStream() = answer.body

    override fun connect() = Unit

    override fun disconnect() {
        answer.body.close()
        closed.countDown()
    }

    override fun usingProxy() = false
}

internal class Web(
    key: ReleaseKey = UpdateExamples.key,
    var answer: (String) -> WebAnswer,
) {
    val connections = mutableListOf<AnswerConnection>()
    val asked
        get() = connections.map { it.url.toString() }

    val files =
        ReleaseFiles("1.0.0", key) { url ->
            AnswerConnection(url, answer(url.toString())).also(connections::add)
        }
}

internal const val STORED = "https://release-assets.githubusercontent.com/"
private const val FOLDER = "$RELEASES/download/v1.2.3/"
internal const val APK = FOLDER + "whaleshark-android-1.2.3.apk"

/** A web with the signed list of 1.2.3, which sends every file on to the storage host. */
internal fun signed(
    sums: ByteArray = UpdateExamples.sums,
    key: ReleaseKey = UpdateExamples.key,
    signature: () -> WebAnswer = { WebAnswer(UpdateExamples.signature) },
    others: (String) -> WebAnswer = { error("Unexpected $it") },
) =
    Web(key) { url ->
        when (url) {
            FOLDER + "SHA256SUMS" -> redirect(STORED + "sums?sig=a%2Fb")
            STORED + "sums?sig=a%2Fb" -> WebAnswer(sums)
            FOLDER + "SHA256SUMS.sig" -> signature()
            else -> others(url)
        }
    }

class ReleaseFilesTest {
    private class Sink : Download {
        val bytes = ByteArrayOutputStream()
        var total: Long? = null
        var begun = 0

        override fun begin(total: Long?) {
            begun++
            this.total = total
        }

        override fun receive(bytes: ByteArray, count: Int) = this.bytes.write(bytes, 0, count)
    }

    private fun read(web: Web, sink: Sink = Sink()) = runBlocking {
        web.files.apk("1.2.3", sink)
        sink
    }

    private fun fails(type: Class<out Throwable>, answer: (String) -> WebAnswer) {
        val web = Web(answer = answer)
        assertThrows(type) { read(web) }
        assertTrue(web.connections.all { it.closed.await(5, TimeUnit.SECONDS) })
    }

    @Test
    fun theDigestComesOnlyFromASignedListOfTheSameVersion() = runBlocking {
        val web = signed()
        assertEquals(UpdateExamples.digest, web.files.digest("1.2.3"))
        assertEquals(3, web.asked.size)
        val first = web.connections.first()
        assertFalse(first.instanceFollowRedirects)
        assertEquals("Whaleshark/1.0.0", first.getRequestProperty("User-Agent"))
        assertEquals("identity", first.getRequestProperty("Accept-Encoding"))

        fun refused(type: Class<out Throwable>, web: Web, version: String = "1.2.3") {
            assertThrows(type) { runBlocking { web.files.digest(version) } }
        }
        refused(Unsigned::class.java, signed(signature = { WebAnswer(404) }))
        refused(Unsigned::class.java, signed(signature = { WebAnswer(ByteArray(10)) }))
        refused(Unsigned::class.java, signed(sums = UpdateExamples.sums + 10))
        refused(Unreadable::class.java, signed(signature = { WebAnswer(500) }))
        refused(
            Unreadable::class.java,
            signed(signature = { WebAnswer(ByteArray(SIGNATURE_LIMIT + 1)) }),
        )
        refused(Unreadable::class.java, signed(sums = ByteArray(SUMS_LIMIT + 1)))
        val other = signed()
        val answer = other.answer
        other.answer = { answer(it.replace("v1.2.4", "v1.2.3")) }
        refused(Unreadable::class.java, other, "1.2.4")
    }

    @Test
    fun aFileIsReadThroughTheStorageHostOnly() {
        val bytes = ByteArray(200_000) { it.toByte() }
        val stored = STORED.removeSuffix("/") + ":443/a?x=1"
        val sink = read(Web { if (it == APK) redirect(stored) else WebAnswer(bytes) })
        assertArrayEquals(bytes, sink.bytes.toByteArray())
        assertEquals(200_000L, sink.total)
        assertEquals(1, sink.begun)
        val targets =
            listOf(
                "https://example.com/a",
                "http://release-assets.githubusercontent.com/a",
                "https://release-assets.githubusercontent.com.example.com/a",
                "https://release-assets.githubusercontent.com:444/a",
                "https://release-assets.githubusercontent.com@example.com/a",
                "https://github.com/wilsonwan/whaleshark/a",
                STORED + "a b",
                STORED + "a#b",
                STORED + "a\\b",
                STORED + "é",
                STORED + "a".repeat(8192),
                "/a",
                "",
            )
        for (target in targets) fails(Unreadable::class.java) { url ->
            check(url == APK) { url }
            redirect(target)
        }
        fails(Unreadable::class.java) { redirect() }
        fails(Unreadable::class.java) { redirect(STORED + "a", STORED + "b") }
    }

    @Test
    fun redirectsEndAfterSixRequestsAndNeverRepeat() {
        val hops = mutableListOf<String>()
        fun chain(length: Int): (String) -> WebAnswer = {
            hops += it
            if (hops.size <= length) redirect("$STORED${hops.size}") else WebAnswer(ByteArray(1))
        }
        read(Web(answer = chain(5)))
        assertEquals(6, hops.size)
        hops.clear()
        fails(Unreadable::class.java, chain(6))
        assertEquals(6, hops.size)
        hops.clear()
        fails(Unreadable::class.java) {
            hops += it
            redirect(STORED + "same")
        }
        assertEquals(2, hops.size)
    }

    @Test
    fun onlyAPlainCompleteAnswerWithinTheLimitCounts() {
        val one = byteArrayOf(1)
        fun headers(vararg headers: Pair<String, String>) =
            WebAnswer(one, headers.groupBy({ it.first }, { it.second }))
        assertNull(read(Web { headers() }).total)
        assertNull(read(Web { headers("Transfer-Encoding" to "chunked") }).total)
        assertEquals(1L, read(Web { headers("content-length" to "1") }).total)
        val refused =
            listOf(
                headers("Content-Length" to "0"),
                headers("Content-Length" to "-1"),
                headers("Content-Length" to "1x"),
                headers("Content-Length" to ""),
                headers("Content-Length" to "${APK_LIMIT + 1}"),
                headers("Content-Length" to "1", "Content-Length" to "1"),
                headers("Content-Length" to "1", "Transfer-Encoding" to "chunked"),
                headers("Transfer-Encoding" to "gzip"),
                headers("Content-Encoding" to "gzip"),
                headers("Content-Range" to "bytes 0-0/1"),
                WebAnswer(ByteArray(2), mapOf("Content-Length" to listOf("1"))),
                WebAnswer(206),
                WebAnswer(404),
                WebAnswer(500),
            )
        for (answer in refused) fails(Unreadable::class.java) { answer }
        fails(EOFException::class.java) { headers("Content-Length" to "2") }
        fails(EOFException::class.java) { WebAnswer(ByteArray(0), emptyMap()) }
    }

    @Test
    fun anAnswerWithoutALengthStopsAtTheLimit() {
        var sent = 0L
        val endless =
            object : InputStream() {
                override fun read() = 0

                override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
                    sent += length
                    return length
                }
            }
        val sink =
            object : Download {
                override fun begin(total: Long?) = Unit

                override fun receive(bytes: ByteArray, count: Int) = Unit
            }
        val web = Web { WebAnswer(body = endless) }
        assertThrows(Unreadable::class.java) { runBlocking { web.files.apk("1.2.3", sink) } }
        assertTrue(sent in APK_LIMIT + 1..APK_LIMIT + 1024 * 1024)
    }

    @Test
    fun cancellingBreaksAStalledReadOff() = runBlocking {
        val reading = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val stalled =
            object : InputStream() {
                override fun read(): Int {
                    reading.countDown()
                    closed.await()
                    throw IOException("closed")
                }

                override fun close() = closed.countDown()
            }
        val web = Web { WebAnswer(body = stalled) }
        val job = launch(Dispatchers.Default) { web.files.apk("1.2.3", Sink()) }
        assertTrue(reading.await(5, TimeUnit.SECONDS))
        withTimeout(5000) { job.cancelAndJoin() }
        assertTrue(job.isCancelled)
    }
}
