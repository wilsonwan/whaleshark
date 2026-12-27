package io.github.wilsonwan.whaleshark

import android.view.Surface
import io.github.wilsonwan.whaleshark.protocol.DeviceImage
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/** A decoder may hold up to 16 pictures back by the rules of H.264. */
private const val MOST_UNDRAWN = 24
private val patience = 500.milliseconds
private const val MOST_HELD = 60
private const val MOST_HELD_BYTES = 4 * 1024 * 1024

internal enum class PlayerNote {
    /** The first picture of a decoder is on the surface. */
    DREW,

    /** Nothing more can be drawn before the next full picture. */
    RENEW,

    /** The decoder failed or fell behind. */
    TROUBLE,
}

/**
 * Brings the video of a device onto the surface there is. It can be used from every thread. [tell]
 * is called from inside its calls, so it must not call back.
 */
internal class ScreenPlayer(
    private val decoders: ScreenDecoders,
    private val clock: TimeSource,
    private val tell: (PlayerNote) -> Unit,
) {
    private var size: DeviceImage.Size? = null
    private var surface: Surface? = null
    private var turned = false
    private var decoder: ScreenDecoder? = null

    /** Which decoder is in use, as a closed one can still call back. */
    private var opened = 0
    @Volatile
    var hasDrawn = false
        private set

    private var undrawn = 0
    private var behind: TimeMark? = null

    /** What came since the last full picture while there was no surface. */
    private val kept = mutableListOf<DeviceImage.Picture>()
    private var lost = true

    /** Whether a full picture is on its way. */
    private var expected = true

    /** The next pictures belong to another transfer. */
    @Synchronized
    fun startOver() {
        stop()
        size = null
        expected = true
    }

    @Synchronized
    fun resize(next: DeviceImage.Size) {
        stop()
        size = next
        expected = true
    }

    @Synchronized
    fun show(next: Surface, turned: Boolean) {
        closeDecoder()
        surface = next
        this.turned = turned
    }

    /** Draws what came before there was a surface, or asks for a full picture. */
    @Synchronized
    fun catchUp() {
        if (surface == null || decoder != null || size == null) return
        val pictures = kept.toList()
        kept.clear()
        if (pictures.isEmpty()) lose()
        for (picture in pictures) if (!lost) draw(picture)
    }

    /** Lets go of [old] before it returns. False when another surface took its place already. */
    @Synchronized
    fun hide(old: Surface): Boolean {
        if (surface !== old) return false
        stop()
        surface = null
        expected = false
        return true
    }

    @Synchronized
    fun receive(picture: DeviceImage.Picture) {
        if (picture.isFull) {
            lost = false
            expected = false
            kept.clear()
        }
        if (lost) return
        if (surface == null || size == null) keep(picture) else draw(picture)
    }

    private fun keep(picture: DeviceImage.Picture) {
        kept += picture
        if (kept.size > MOST_HELD || kept.sumOf { it.bytes.size } > MOST_HELD_BYTES) stop()
    }

    private fun draw(picture: DeviceImage.Picture) {
        val target = surface ?: return
        val shape = size ?: return
        val current =
            decoder
                ?: decoders.openFor(target, shape).also {
                    decoder = it
                    undrawn = 0
                    behind = null
                }
                ?: return trouble()
        undrawn++
        current.decode(picture)
        val since = behind
        when {
            undrawn <= MOST_UNDRAWN -> behind = null
            since == null -> behind = clock.markNow()
            since.elapsedNow() > patience -> trouble()
        }
    }

    private fun ScreenDecoders.openFor(target: Surface, shape: DeviceImage.Size): ScreenDecoder? {
        val own = ++opened
        return open(
            target,
            shape,
            turned,
            drew = {
                synchronized(this@ScreenPlayer) {
                    if (own == opened) {
                        undrawn--
                        if (!hasDrawn) {
                            hasDrawn = true
                            tell(PlayerNote.DREW)
                        }
                    }
                }
            },
            failed = { synchronized(this@ScreenPlayer) { if (own == opened) trouble() } },
        )
    }

    private fun trouble() {
        tell(PlayerNote.TROUBLE)
        lose()
    }

    private fun lose() {
        stop()
        if (expected) return
        expected = true
        tell(PlayerNote.RENEW)
    }

    private fun stop() {
        closeDecoder()
        kept.clear()
        lost = true
    }

    private fun closeDecoder() {
        opened++
        hasDrawn = false
        decoder?.close()
        decoder = null
    }
}
