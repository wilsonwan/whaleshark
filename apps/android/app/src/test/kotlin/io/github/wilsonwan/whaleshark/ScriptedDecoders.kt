package io.github.wilsonwan.whaleshark

import android.view.Surface
import io.github.wilsonwan.whaleshark.protocol.DeviceImage

/** Decoders that note what they get and draw it when the test says so. */
internal class ScriptedDecoders : ScreenDecoders {
    val made = mutableListOf<ScriptedDecoder>()

    /** Whether each picture is drawn as soon as it comes. */
    var quick = true
    var missing = false

    val open
        get() = made.filter { !it.closed }

    override fun open(
        surface: Surface,
        size: DeviceImage.Size,
        turned: Boolean,
        drew: () -> Unit,
        failed: () -> Unit,
    ): ScreenDecoder? {
        if (missing) return null
        return ScriptedDecoder(surface, size, turned, drew, failed) { quick }.also { made += it }
    }
}

internal class ScriptedDecoder(
    val surface: Surface,
    val size: DeviceImage.Size,
    val turned: Boolean,
    val drew: () -> Unit,
    val fail: () -> Unit,
    private val quick: () -> Boolean,
) : ScreenDecoder {
    val pictures = mutableListOf<String>()
    var closed = false
        private set

    override fun decode(picture: DeviceImage.Picture) {
        check(!closed)
        pictures += picture.bytes.decodeToString()
        if (quick()) drew()
    }

    override fun close() {
        closed = true
    }
}
