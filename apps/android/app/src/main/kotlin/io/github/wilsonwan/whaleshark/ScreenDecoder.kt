package io.github.wilsonwan.whaleshark

import android.media.MediaCodec
import android.media.MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency
import android.media.MediaCodecInfo.CodecCapabilities.FEATURE_SecurePlayback
import android.media.MediaCodecInfo.CodecCapabilities.FEATURE_TunneledPlayback
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.view.Surface
import io.github.wilsonwan.whaleshark.protocol.DeviceImage
import java.io.IOException

private const val AVC = MediaFormat.MIMETYPE_VIDEO_AVC
private const val REALTIME = 0

/** A full picture of a busy screen takes far less than this for each of its pixels. */
private const val MOST_BYTES_A_PIXEL = 1
private const val LEAST_INPUT = 1024 * 1024

/** Draws pictures onto a surface, in their order. None of its calls waits for a picture. */
internal interface ScreenDecoder {
    fun decode(picture: DeviceImage.Picture)

    fun close()
}

internal fun interface ScreenDecoders {
    /**
     * A decoder that starts with a full picture, or null when the phone has none for this [size].
     * With [turned] it draws a quarter clockwise. [drew] is told of each picture on the surface and
     * [failed] of the end, both on a thread of their own.
     */
    fun open(
        surface: Surface,
        size: DeviceImage.Size,
        turned: Boolean,
        drew: () -> Unit,
        failed: () -> Unit,
    ): ScreenDecoder?
}

private val decoderThread by lazy {
    Handler(HandlerThread("screen", Process.THREAD_PRIORITY_DISPLAY).apply { start() }.looper)
}

/**
 * Which of a phone's decoders to open next. A phone can list one that takes no picture at all, so
 * the one that ended least often without a picture goes first, and then the phone's own order.
 */
internal class DecoderChoice {
    private val fruitless = mutableMapOf<String, Int>()

    @Synchronized fun of(names: List<String>) = names.minByOrNull { fruitless[it] ?: 0 }

    @Synchronized
    fun drew(name: String) {
        fruitless.remove(name)
    }

    @Synchronized
    fun drewNothing(name: String) {
        fruitless.merge(name, 1, Int::plus)
    }
}

private val choice = DecoderChoice()

private val decoderNames by lazy {
    MediaCodecList(MediaCodecList.REGULAR_CODECS)
        .codecInfos
        .filter { !it.isEncoder && !it.isAlias && AVC in it.supportedTypes }
        .filterNot { codec ->
            val abilities = codec.getCapabilitiesForType(AVC)
            abilities.isFeatureRequired(FEATURE_SecurePlayback) ||
                abilities.isFeatureRequired(FEATURE_TunneledPlayback)
        }
        .map { it.name }
}

/** The decoders of the phone itself. */
internal val phoneDecoders = ScreenDecoders { surface, size, turned, drew, failed ->
    choice.of(decoderNames)?.let { name ->
        try {
                openDecoder(name, drew, failed) { start(surface, size, turned) }
            } catch (_: IOException) {
                null
            } catch (_: IllegalStateException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }
            .also { if (it == null) choice.drewNothing(name) }
    }
}

private fun openDecoder(
    name: String,
    drew: () -> Unit,
    failed: () -> Unit,
    start: CodecDecoder.() -> Unit,
): ScreenDecoder {
    val codec = MediaCodec.createByCodecName(name)
    var started = false
    try {
        return CodecDecoder(name, codec, drew, failed).also {
            it.start()
            started = true
        }
    } finally {
        if (!started) codec.release()
    }
}

private class CodecDecoder(
    private val name: String,
    private val codec: MediaCodec,
    private val drew: () -> Unit,
    private val failed: () -> Unit,
) : MediaCodec.Callback(), ScreenDecoder {
    private val waiting = ArrayDeque<DeviceImage.Picture>()
    private val inputs = ArrayDeque<Int>()
    private var ended = false
    private var hasDrawn = false

    fun start(surface: Surface, size: DeviceImage.Size, turned: Boolean) {
        val format = MediaFormat.createVideoFormat(AVC, size.width, size.height)
        format.setInteger(MediaFormat.KEY_PRIORITY, REALTIME)
        format.setInteger(
            MediaFormat.KEY_MAX_INPUT_SIZE,
            maxOf(LEAST_INPUT, size.width * size.height * MOST_BYTES_A_PIXEL),
        )
        if (codec.codecInfo.getCapabilitiesForType(AVC).isFeatureSupported(FEATURE_LowLatency))
            format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
        if (turned) format.setInteger(MediaFormat.KEY_ROTATION, 90)
        codec.setCallback(this, decoderThread)
        codec.configure(format, surface, null, 0)
        codec.start()
    }

    @Synchronized
    override fun decode(picture: DeviceImage.Picture) {
        waiting += picture
        work { feed() }
    }

    private fun feed() {
        while (waiting.isNotEmpty() && inputs.isNotEmpty()) {
            val index = inputs.removeFirst()
            val picture = waiting.removeFirst()
            val input = checkNotNull(codec.getInputBuffer(index))
            check(picture.bytes.size <= input.capacity()) { "The picture is too large" }
            input.put(picture.bytes)
            val flags = if (picture.isFull) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
            codec.queueInputBuffer(index, 0, picture.bytes.size, picture.time * 1000, flags)
        }
    }

    private fun work(step: () -> Unit) {
        if (ended) return
        try {
            step()
        } catch (_: IllegalStateException) {
            fail()
        }
    }

    private fun fail() {
        if (ended) return
        ended = true
        if (!hasDrawn) choice.drewNothing(name)
        decoderThread.post(failed)
    }

    @Synchronized
    override fun onInputBufferAvailable(codec: MediaCodec, index: Int) {
        inputs += index
        work { feed() }
    }

    override fun onOutputBufferAvailable(
        codec: MediaCodec,
        index: Int,
        info: MediaCodec.BufferInfo,
    ) {
        synchronized(this) {
            if (ended) return
            work { codec.releaseOutputBuffer(index, System.nanoTime()) }
            if (!hasDrawn && !ended) {
                hasDrawn = true
                choice.drew(name)
            }
        }
        drew()
    }

    @Synchronized
    override fun onError(codec: MediaCodec, problem: MediaCodec.CodecException) = fail()

    override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) = Unit

    @Synchronized
    override fun close() {
        ended = true
        codec.release()
    }
}
