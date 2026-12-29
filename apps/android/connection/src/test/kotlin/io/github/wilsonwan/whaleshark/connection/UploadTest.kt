package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import java.io.ByteArrayInputStream
import java.io.IOException
import java.nio.ByteBuffer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadTest {
    private val chunk = ProtocolLimits.MAX_DATA_BYTES
    private val empty = JsonObject(emptyMap())

    private class Source(val bytes: ByteArray) : ByteArrayInputStream(bytes) {
        val consumed
            get() = pos

        var closed = false
        var fail = false

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (fail) throw IOException("private path")
            return super.read(b, off, minOf(8191, len))
        }

        override fun close() {
            check(!closed)
            closed = true
        }

        val progress = mutableListOf<Long>()

        fun upload(size: Int = bytes.size) =
            Upload("file", size.toLong(), { this }, progress = progress::add)
    }

    private class Peer(val scope: CoroutineScope, lastTransfer: Long = 0) {
        val server = ScriptedServer()
        val link = FakeSshLink(server)
        val uploads
            get() = server.requests.filter { it.method == "attachments.upload" }

        val frames = mutableListOf<ByteArray>()
        val order = mutableListOf<String>()
        var gate: CompletableDeferred<Unit>? = null
        var requestGate: CompletableDeferred<Unit>? = null
        var writingRequest = false

        private val command =
            object : SshCommand by link {
                override suspend fun write(bytes: ByteArray) {
                    if (bytes.size > 4 && bytes[4].toInt() == 2) {
                        order.add("data")
                        frames.add(bytes)
                        gate?.await()
                    } else {
                        requestGate?.let {
                            writingRequest = true
                            it.await()
                        }
                        link.write(bytes)
                    }
                }
            }
        val carrier = AttachCarrier(scope, link, command, { "Demo" }, AttachLimits()) {}
        val session = ProtocolSession(carrier, { "Demo" }, "1", lastTransfer)

        suspend fun start() {
            server.answer = {
                order.add(it.method)
                if (it.method == "attachments.upload") null else server.answerFromExamples(it)
            }
            carrier.start(ByteArray(0))
            link.server.greet()
            scope.launch { session.read(MutableSharedFlow<Event>()) }
            scope.launch { session.watchCarrier() }
            assertNotNull(session.start(DirectoryStore(scope)))
            order.clear()
        }

        fun transfer(index: Int) =
            uploads[index].params.jsonObject.getValue("transfer").jsonPrimitive.int

        fun stored(index: Int) {
            link.server.send(
                Reply.Success(
                    uploads[index].id,
                    buildJsonObject {
                        putJsonObject("attachment") {
                            put("id", "id-$index")
                            put("name", "safe")
                            put("kind", "file")
                            put("size", uploads[index].params.jsonObject.getValue("size"))
                            put("mediaType", JsonNull)
                        }
                    },
                )
            )
        }
    }

    @Test
    fun dataWaitsForEachWriteAndSharesTheMessageWriter() = runTest {
        val peer = Peer(backgroundScope)
        peer.start()
        val source = Source(ByteArray(chunk + 1) { (it % 127).toByte() })
        peer.gate = CompletableDeferred()
        val result = async { peer.session.upload(source.upload()) }
        testScheduler.runCurrent()
        assertEquals(listOf("attachments.upload", "data"), peer.order)
        assertEquals(chunk, source.consumed)
        assertTrue(source.progress.isEmpty())
        val ping = async { peer.session.call("ping", empty) }
        testScheduler.runCurrent()
        assertFalse(ping.isCompleted)
        peer.gate!!.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(empty, ping.await())
        assertEquals(listOf("attachments.upload", "data", "ping", "data"), peer.order)
        assertEquals(listOf(chunk.toLong(), chunk + 1L), source.progress)
        assertTrue(source.closed)
        assertFalse(result.isCompleted)
        assertTrue(peer.transfer(0) in 1..Int.MAX_VALUE)
        for ((index, bytes) in peer.frames.withIndex()) {
            val data = ByteBuffer.wrap(bytes)
            assertEquals(if (index == 0) chunk + 9 else 10, bytes.size)
            assertEquals(bytes.size - 4, data.int)
            assertEquals(2, data.get().toInt())
            assertEquals(peer.transfer(0), data.int)
            val start = index * chunk
            assertArrayEquals(
                source.bytes.copyOfRange(start, start + data.remaining()),
                ByteArray(data.remaining()).also { data.get(it) },
            )
        }
        peer.stored(0)
        assertEquals("id-0", SessionMethods.upload.result(result.await()).id)
    }

    @Test
    fun emptyAndChangedSourcesAreCheckedBeforeTheirLastWrite() = runTest {
        val peer = Peer(backgroundScope)
        peer.start()
        val zero = Source(ByteArray(0))
        val result = async { peer.session.upload(zero.upload()) }
        testScheduler.runCurrent()
        assertTrue(zero.closed)
        assertEquals(1, peer.uploads.size)
        peer.stored(0)
        result.await()
        for ((actual, size) in listOf(2 to 0, 2 to 1, 1 to 2, 3 to 3)) {
            val source = Source(ByteArray(actual)).also { it.fail = actual == size }
            val failure = runCatching { peer.session.upload(source.upload(size)) }
            testScheduler.runCurrent()
            assertTrue(failure.exceptionOrNull() is IOException)
            assertTrue(source.closed)
            assertTrue(source.consumed <= size + 1)
            assertTrue(peer.frames.isEmpty())
        }
        assertEquals(4, peer.uploads.size)
        val larger = Source(ByteArray(chunk + 3))
        val changed = runCatching { peer.session.upload(larger.upload(chunk + 1)) }
        assertTrue(changed.exceptionOrNull() is IOException)
        assertEquals(chunk + 2, larger.consumed)
        assertEquals(1, peer.frames.size)
    }

    @Test
    fun cancellingAPartialUploadReleasesItsTransferWhenSupported() = runTest {
        val peer = Peer(backgroundScope)
        peer.server.greeting =
            (peer.server.greeting as Hello).copy(features = listOf("cancel-upload"))
        peer.start()
        peer.gate = CompletableDeferred()
        val source = Source(ByteArray(chunk + 1))
        val active = async { peer.session.upload(source.upload()) }
        testScheduler.runCurrent()
        active.cancelAndJoin()
        peer.gate!!.complete(Unit)
        testScheduler.runCurrent()
        val cancel = peer.server.requests.single { it.method == "attachments.cancelUpload" }
        assertEquals(
            peer.transfer(0),
            cancel.params.jsonObject.getValue("transfer").jsonPrimitive.int,
        )
    }

    @Test
    fun cancelledQueuedFramesAndRefusedTransfersCannotResume() = runTest {
        val peer = Peer(backgroundScope)
        peer.start()
        peer.gate = CompletableDeferred()
        val first = Source(ByteArray(chunk + 1))
        val active = async { peer.session.upload(first.upload()) }
        testScheduler.runCurrent()
        val queued = Source(ByteArray(10))
        val waiting = async { peer.session.upload(queued.upload()) }
        testScheduler.runCurrent()
        assertEquals(1, peer.frames.size)
        waiting.cancelAndJoin()
        active.cancelAndJoin()
        assertTrue(first.closed && queued.closed)
        peer.gate!!.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, peer.frames.size)
        assertEquals(chunk, first.consumed)
        assertFalse(peer.order.contains("attachments.cancelUpload"))
        peer.stored(0)
        assertEquals(1, peer.uploads.size)
        for (i in 1..2) {
            peer.gate = CompletableDeferred()
            val file = Source(ByteArray(chunk + 1))
            val upload = async { runCatching { peer.session.upload(file.upload()) } }
            testScheduler.runCurrent()
            val error = ReplyError("storage_full", "Full")
            if (i == 1) peer.link.server.send(Reply.Failure(peer.uploads[i].id, error))
            else peer.stored(i)
            testScheduler.runCurrent()
            assertTrue(upload.isCompleted)
            val failure = upload.await().exceptionOrNull()
            if (i == 1) assertEquals(CallFailure.Server(error), (failure as CallException).failure)
            else assertTrue(failure is IOException)
            assertTrue(file.closed)
            peer.gate!!.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(chunk, file.consumed)
            assertEquals(i + 1, peer.frames.size)
        }
        val retry = async { peer.session.upload(Source(byteArrayOf(1)).upload()) }
        testScheduler.runCurrent()
        assertEquals(4, peer.uploads.indices.map(peer::transfer).distinct().size)
        peer.stored(3)
        assertEquals("id-3", SessionMethods.upload.result(retry.await()).id)
    }

    @Test
    fun disconnectReleasesBlockedWritesAndCallsShareTheBudget() = runTest {
        val peer = Peer(backgroundScope)
        peer.start()
        val held = List(MAX_CALLS) { async { peer.session.upload(Source(ByteArray(0)).upload()) } }
        testScheduler.runCurrent()
        val full = runCatching { peer.session.upload(Upload("file", 0, { error("opened") }) {}) }
        assertEquals(CallFailure.TooManyWaiting, (full.exceptionOrNull() as CallException).failure)
        held.forEach { it.cancelAndJoin() }
        assertEquals(empty, peer.session.call("ping", empty))
        peer.gate = CompletableDeferred()
        val source = Source(ByteArray(chunk + 1))
        val blocked = async { runCatching { peer.session.upload(source.upload()) } }
        testScheduler.runCurrent()
        peer.carrier.close()
        assertTrue(blocked.await().exceptionOrNull() is ConnectionEndedException)
        assertEquals(chunk, source.consumed)
        assertTrue(source.closed)
    }

    @Test
    fun cancellationSkipsOnlyRequestsThatHaveNotStartedWriting() = runTest {
        val peer = Peer(backgroundScope)
        peer.start()
        peer.gate = CompletableDeferred()
        val first = async { peer.session.upload(Source(byteArrayOf(1)).upload()) }
        testScheduler.runCurrent()
        assertEquals(1, peer.frames.size)
        val queued = async { peer.session.upload(Source(byteArrayOf()).upload()) }
        testScheduler.runCurrent()
        queued.cancelAndJoin()
        peer.gate!!.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, peer.uploads.size)
        peer.stored(0)
        first.await()
        peer.requestGate = CompletableDeferred()
        val writing = async { peer.session.upload(Source(byteArrayOf()).upload()) }
        testScheduler.runCurrent()
        assertTrue(peer.writingRequest)
        writing.cancelAndJoin()
        peer.requestGate!!.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, peer.uploads.size)
        peer.stored(1)
        assertEquals(empty, peer.session.call("ping", empty))
    }

    @Test
    fun lastTransferSucceedsAndExhaustionDoesNotOpenAnotherSource() = runTest {
        val max = ProtocolLimits.MAX_UPLOAD_TRANSFER
        val peer = Peer(backgroundScope, max - 1L)
        peer.start()
        val last = async { peer.session.upload(Source(byteArrayOf()).upload()) }
        testScheduler.runCurrent()
        assertEquals(max, peer.transfer(0))
        peer.stored(0)
        last.await()
        val failure = runCatching { peer.session.upload(Upload("file", 0, { error("opened") }) {}) }
        assertEquals(
            CallFailure.TooManyWaiting,
            (failure.exceptionOrNull() as CallException).failure,
        )
        assertEquals(1, peer.uploads.size)
    }

    @Test
    fun cancellationDuringOpenOrReadStopsBeforeTheNextReadOrWrite() = runTest {
        for (stop in listOf("open empty", "open", "partial", "last", "excess")) {
            val steps = mutableListOf<String>()
            val job = launch {
                val owner = coroutineContext.job
                val source =
                    object : ByteArrayInputStream(byteArrayOf(1, 2)) {
                        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                            steps.add("read")
                            if (stop != "excess") owner.cancel()
                            return super.read(buffer, offset, 1)
                        }

                        override fun read(): Int {
                            steps.add("excess")
                            owner.cancel()
                            return -1
                        }

                        override fun close() {
                            steps.add("close")
                        }
                    }
                val size =
                    when (stop) {
                        "open empty" -> 0L
                        "partial" -> 2L
                        else -> 1L
                    }
                val upload =
                    Upload(
                        "file",
                        size,
                        {
                            if (stop.startsWith("open")) owner.cancel()
                            source
                        },
                    ) {}
                if (stop.startsWith("open")) upload.withSource { steps.add("submit") }
                else upload.stream(source, 1) { _, _ -> steps.add("write") }
            }
            job.join()
            assertTrue(job.isCancelled)
            val expected =
                when (stop) {
                    "open empty",
                    "open" -> listOf("close")
                    "excess" -> listOf("read", "excess")
                    else -> listOf("read")
                }
            assertEquals(stop, expected, steps)
        }
    }

    @Test
    fun zeroLengthReadFailsWithoutRetryingOrWriting() = runTest {
        var reads = 0
        val source =
            object : ByteArrayInputStream(byteArrayOf(1)) {
                override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
                    if (++reads == 1) 0 else super.read(buffer, offset, length)
            }
        val failure = runCatching {
            Upload("file", 1, { source }) {}.stream(source, 1) { _, _ -> error("wrote") }
        }
        assertTrue(failure.exceptionOrNull() is IOException)
        assertEquals(1, reads)
    }
}
