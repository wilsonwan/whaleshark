package io.github.wilsonwan.whaleshark

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.PlaybackParams
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val speech: AudioAttributes =
    AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

private const val BYTES_PER_SAMPLE = 2

/** How long the speaker's buffer lasts at the highest speed, in parts of a second. */
private const val BUFFERS_PER_SECOND = 2
private const val LOOK_MS = 20L

/** How long the last samples may take when Android does not say that they were heard. */
private const val LONGEST_END_MS = 2_000L

/** The phone's speaker. Use it on one thread. */
internal class Speakers : SoundOutput {
    private var track: AudioTrack? = null
    private var written = 0
    private var speed = 1.0
    private var paused = false

    private fun track(rate: Int): AudioTrack {
        val bytes = rate * 2 / BUFFERS_PER_SECOND * BYTES_PER_SAMPLE
        val made =
            AudioTrack.Builder()
                .setAudioAttributes(speech)
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(rate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(bytes)
                .build()
        made.setStartThresholdInFrames(rate / 20)
        made.playbackParams = params()
        written = 0
        if (!paused) made.play()
        track = made
        return made
    }

    private fun params() = PlaybackParams().setSpeed(speed.toFloat()).setPitch(1f)

    override fun onNext(scope: CoroutineScope, heard: () -> Unit) {
        val output = track ?: return heard()
        val start = written
        if (output.playbackHeadPosition >= start) return heard()
        scope.launch {
            while (track === output && output.playbackHeadPosition < start) delay(LOOK_MS)
            heard()
        }
    }

    override suspend fun play(sound: Sound) {
        if (track != null && track?.sampleRate != sound.rate) {
            finish()
            release()
        }
        val to =
            try {
                track ?: track(sound.rate)
            } catch (_: RuntimeException) {
                throw ReadingFailed("This phone could not play it.")
            }
        var at = 0
        while (at < sound.samples.size) {
            val count = sound.samples.size - at
            val taken = to.write(sound.samples, at, count, AudioTrack.WRITE_NON_BLOCKING)
            if (taken < 0) {
                release()
                throw ReadingFailed("This phone could not play it.")
            }
            at += taken
            written += taken
            if (at < sound.samples.size) delay(LOOK_MS)
        }
    }

    override suspend fun finish() {
        val track = track ?: return
        var still = 0L
        var last = track.playbackHeadPosition
        while (last < written && still < LONGEST_END_MS) {
            delay(LOOK_MS)
            val head = track.playbackHeadPosition
            still = if (head == last && !paused) still + LOOK_MS else 0
            last = head
        }
    }

    override fun pause() {
        paused = true
        track?.pause()
    }

    override fun resume() {
        paused = false
        track?.play()
    }

    override fun flush() {
        val track = track ?: return
        track.pause()
        track.flush()
        written = 0
        if (!paused) track.play()
    }

    override fun speed(speed: Double) {
        this.speed = speed
        track?.playbackParams = params()
    }

    private fun release() {
        track?.release()
        track = null
    }

    override fun close() = release()
}

/** Asks Android for the sound, and gives way to calls, other apps and pulled-out headphones. */
internal class PhoneSound(private val context: Context) : SoundTurn {
    private val audio = context.getSystemService(AudioManager::class.java)
    private var held: AudioFocusRequest? = null
    private var unplugged: BroadcastReceiver? = null

    override fun take(taken: () -> Unit, back: () -> Unit): Boolean {
        leave()
        if (audio == null) return true
        var returns = false
        val request =
            AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(speech)
                .setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener { change ->
                    if (change == AudioManager.AUDIOFOCUS_GAIN) {
                        if (returns) back()
                        returns = false
                    } else {
                        returns =
                            change != AudioManager.AUDIOFOCUS_LOSS &&
                                audio.mode == AudioManager.MODE_NORMAL
                        taken()
                    }
                }
                .build()
        if (audio.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
            return false
        held = request
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    returns = false
                    taken()
                }
            }
        context.registerReceiver(
            receiver,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            Context.RECEIVER_NOT_EXPORTED,
        )
        unplugged = receiver
        return true
    }

    override fun leave() {
        held?.let { audio?.abandonAudioFocusRequest(it) }
        held = null
        unplugged?.let(context::unregisterReceiver)
        unplugged = null
    }
}
