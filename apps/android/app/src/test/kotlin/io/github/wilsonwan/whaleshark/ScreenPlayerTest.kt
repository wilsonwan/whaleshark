package io.github.wilsonwan.whaleshark

import android.graphics.SurfaceTexture
import android.media.MediaCodec
import android.view.Surface
import io.github.wilsonwan.whaleshark.PlayerNote.DREW
import io.github.wilsonwan.whaleshark.PlayerNote.RENEW
import io.github.wilsonwan.whaleshark.PlayerNote.TROUBLE
import io.github.wilsonwan.whaleshark.protocol.DeviceImage
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TestTimeSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow

@RunWith(RobolectricTestRunner::class)
class ScreenPlayerTest {
    private val decoders = ScriptedDecoders()
    private val clock = TestTimeSource()
    private val notes = mutableListOf<PlayerNote>()
    private val player = ScreenPlayer(decoders, clock) { notes += it }
    private val surface = Surface(SurfaceTexture(0))
    private val size = DeviceImage.Size(1080, 2400)

    @Implements(MediaCodec::class)
    class BrokenOutput {
        @Implementation
        fun releaseOutputBuffer(index: Int, renderTimestampNs: Long) {
            error("Cannot draw buffer $index at $renderTimestampNs")
        }
    }

    @Test
    @Config(shadows = [BrokenOutput::class])
    fun aFailedOutputBufferDoesNotCountAsDrawn() {
        val codec = Shadow.newInstanceOf(MediaCodec::class.java)
        val decoder = CodecDecoder("broken", codec, { notes += DREW }, {})
        decoder.onOutputBufferAvailable(codec, 0, MediaCodec.BufferInfo())
        assertTrue(notes.isEmpty())
    }

    private fun picture(name: String, full: Boolean = false) =
        DeviceImage.Picture(full, isFile = false, time = 0, bytes = name.encodeToByteArray())

    private fun begin() {
        player.show(surface, turned = false)
        player.resize(size)
        player.receive(picture("full", full = true))
    }

    private fun ScriptedDecoders.drawn() = made.map { it.pictures.joinToString(" ") }

    @Test
    fun picturesAreDrawnFromTheFirstFullOne() {
        player.show(surface, turned = true)
        player.catchUp()
        player.resize(size)
        player.receive(picture("early"))
        player.receive(picture("full", full = true))
        player.receive(picture("next"))
        assertEquals(listOf("full next"), decoders.drawn())
        assertEquals(size, decoders.made.single().size)
        assertTrue(decoders.made.single().turned)
        assertEquals(listOf(DREW), notes)
    }

    @Test
    fun picturesWaitForASurface() {
        player.resize(size)
        player.receive(picture("old", full = true))
        player.receive(picture("full", full = true))
        player.receive(picture("next"))
        player.show(surface, turned = false)
        player.catchUp()
        assertEquals(listOf("full next"), decoders.drawn())
        assertEquals(listOf(DREW), notes)
    }

    @Test
    fun aNewSizeGetsANewDecoder() {
        begin()
        player.resize(DeviceImage.Size(2400, 1080))
        assertTrue(decoders.open.isEmpty())
        player.receive(picture("sideways", full = true))
        assertEquals(listOf("full", "sideways"), decoders.drawn())
        assertEquals(DeviceImage.Size(2400, 1080), decoders.open.single().size)
        assertEquals(listOf(DREW, DREW), notes)
    }

    @Test
    fun aSurfaceThatGoesIsLeftAtOnce() {
        begin()
        val other = Surface(SurfaceTexture(1))
        player.hide(other)
        assertEquals(1, decoders.open.size)
        player.hide(surface)
        assertTrue(decoders.open.isEmpty())
        player.receive(picture("unseen"))
        player.show(other, turned = false)
        player.catchUp()
        player.receive(picture("lost"))
        player.receive(picture("again", full = true))
        assertEquals(listOf("full", "again"), decoders.drawn())
        assertEquals(listOf(DREW, RENEW, DREW), notes)
    }

    @Test
    fun aDecoderThatFailsIsReplacedOnce() {
        begin()
        val first = decoders.made.single()
        first.fail()
        first.fail()
        first.drew()
        player.receive(picture("lost"))
        assertEquals(listOf(DREW, TROUBLE, RENEW), notes)
        player.receive(picture("again", full = true))
        assertEquals(listOf("full", "again"), decoders.drawn())
        assertTrue(first.closed)
    }

    @Test
    fun aPhoneWithoutADecoderSaysSo() {
        decoders.missing = true
        begin()
        player.receive(picture("next"))
        assertEquals(listOf(TROUBLE, RENEW), notes)
    }

    @Test
    fun aBurstIsDrawnButAStandstillEndsTheDecoder() {
        begin()
        decoders.quick = false
        repeat(30) { player.receive(picture("$it")) }
        repeat(30) { decoders.made.single().drew() }
        clock += 1.seconds
        repeat(30) { player.receive(picture("$it")) }
        assertEquals(listOf(DREW), notes)
        clock += 1.seconds
        player.receive(picture("late"))
        assertEquals(listOf(DREW, TROUBLE, RENEW), notes)
        assertTrue(decoders.open.isEmpty())
    }

    @Test
    fun picturesOfAnotherTransferStartOver() {
        begin()
        player.startOver()
        player.receive(picture("left"))
        assertTrue(decoders.open.isEmpty())
        player.resize(size)
        player.receive(picture("new", full = true))
        assertEquals(listOf("full", "new"), decoders.drawn())
        assertEquals(listOf(DREW, DREW), notes)
    }
}
