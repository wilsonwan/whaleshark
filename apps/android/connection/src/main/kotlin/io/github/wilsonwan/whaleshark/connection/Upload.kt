package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.DATA_KIND
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.encodeFrame
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.JsonObject

class UploadQueue(private val state: StateFlow<MachineState>) {
    private val slots = Semaphore(2)

    suspend fun run(
        expected: MachineState.Connected,
        send: suspend () -> JsonObject,
    ): JsonObject = slots.withPermit {
        if (state.value !== expected) throw NotConnectedException()
        send()
    }
}

class Upload(
    val name: String,
    val size: Long,
    private val openSource: () -> InputStream,
    /** See [io.github.wilsonwan.whaleshark.protocol.uploadAttachment]. */
    val asFile: Boolean = false,
    val progress: (Long) -> Unit,
) {
    suspend fun <T> withSource(block: suspend (InputStream) -> T): T = coroutineScope {
        val opened = AtomicReference<InputStream>()
        val closer =
            launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    awaitCancellation()
                } finally {
                    opened.getAndSet(null)?.close()
                }
            }
        try {
            val context = coroutineContext
            val source = runInterruptible {
                openSource().also {
                    opened.set(it)
                    context.ensureActive()
                    if (size == 0L && it.read() != -1) throw IOException()
                }
            }
            coroutineContext.ensureActive()
            block(source)
        } finally {
            closer.cancel()
            opened.getAndSet(null)?.close()
        }
    }

    suspend fun stream(
        source: InputStream,
        transfer: Int,
        write: suspend (ByteArray, Boolean) -> Unit,
    ) {
        var sent = 0L
        while (sent < size) {
            val count = minOf(size - sent, ProtocolLimits.MAX_DATA_BYTES.toLong()).toInt()
            val last = sent + count == size
            val context = coroutineContext
            val frame = runInterruptible {
                val body = ByteArray(4 + count)
                ByteBuffer.wrap(body).putInt(transfer)
                var offset = 4
                while (offset < body.size) {
                    context.ensureActive()
                    val read = source.read(body, offset, body.size - offset)
                    if (read <= 0) throw IOException()
                    offset += read
                }
                context.ensureActive()
                if (last && source.read() != -1) throw IOException()
                encodeFrame(DATA_KIND, body)
            }
            coroutineContext.ensureActive()
            write(frame, last)
            sent += count
            progress(sent)
        }
    }
}
