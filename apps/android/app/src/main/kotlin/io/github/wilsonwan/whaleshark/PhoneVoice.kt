package io.github.wilsonwan.whaleshark

import android.content.Context
import android.media.AudioFormat
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice as InstalledVoice
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeoutOrNull

internal const val NO_PHONE_VOICE = "This device has no voice."
internal const val ONLY_ONLINE_VOICES =
    "No voice on this device works without the network. Choose a voice in Settings."
private const val NOT_SAID = "This device could not say it."
private const val ENGINE_START_MS = 10_000L

/** The longest text the voice makes at once, so that the first words come soon. */
private const val SPOKEN_AT_ONCE = 400

/** A voice of this phone. [name] is Android's name for it. */
internal data class PhoneVoiceChoice(val name: String, val label: String, val online: Boolean)

/**
 * The [voices] to choose from: those in the phone's [language] first, then by language. Several in
 * one language are told apart by a number, since Android has no name for them that says anything.
 */
internal fun phoneVoices(
    voices: Collection<InstalledVoice>,
    language: Locale,
): List<PhoneVoiceChoice> =
    voices
        .filter { TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
        .groupBy { it.locale }
        .toList()
        .sortedWith(
            compareBy(
                { (locale, _) -> locale != language },
                { (locale, _) -> locale.language != language.language },
                { (locale, _) -> locale.getDisplayName(language) },
            )
        )
        .flatMap { (locale, same) ->
            val name = locale.getDisplayName(language)
            same
                .sortedWith(compareBy({ it.isNetworkConnectionRequired }, { it.name }))
                .mapIndexed { index, voice ->
                    PhoneVoiceChoice(
                        voice.name,
                        if (same.size == 1) name else "$name ${index + 1}",
                        voice.isNetworkConnectionRequired,
                    )
                }
        }

/** The voice to use: the [chosen] one, else the first in the phone's language without network. */
internal fun phoneVoice(
    voices: Collection<InstalledVoice>,
    language: Locale,
    chosen: String?,
): String? {
    val all = phoneVoices(voices, language)
    all.find { it.name == chosen }
        ?.let {
            return it.name
        }
    val offline = all.filter { !it.online }
    val spoken = voices.filter { it.locale.language == language.language }.map { it.name }.toSet()
    return (offline.find { it.name in spoken } ?: offline.firstOrNull())?.name
}

/** Android's own speech, started once. */
internal class PhoneSpeech(private val context: Context) {
    private val started = CompletableDeferred<Boolean>()
    val engine =
        TextToSpeech(context.applicationContext) { status ->
            started.complete(status == TextToSpeech.SUCCESS)
        }

    /** Every voice of the phone, or none when it has no speech. */
    suspend fun voices(): Collection<InstalledVoice> =
        if (withTimeoutOrNull(ENGINE_START_MS) { started.await() } != true) emptyList()
        else
            try {
                engine.voices.orEmpty()
            } catch (_: RuntimeException) {
                emptyList()
            }

    /** Says why when the phone has no voice to use. */
    suspend fun voice(chosen: String?): Voice {
        val voices = voices()
        val name = phoneVoice(voices, Locale.getDefault(), chosen)
        val voice = voices.find { it.name == name }
        if (voice == null) {
            engine.shutdown()
            throw ReadingFailed(if (voices.isEmpty()) NO_PHONE_VOICE else ONLY_ONLINE_VOICES)
        }
        engine.voice = voice
        return PhoneVoice(engine, context.cacheDir)
    }
}

private sealed interface Made {
    class Piece(val sound: Sound) : Made

    data object Done : Made

    data object Failed : Made
}

/** The phone's own voice. It gives its sound to the player, which can then pause it and go back. */
internal class PhoneVoice(private val engine: TextToSpeech, private val folder: File) : Voice {
    private val running = mutableMapOf<String, Channel<Made>>()
    private val formats = mutableMapOf<String, Pair<Int, Int>>()
    private var count = 0

    init {
        engine.setOnUtteranceProgressListener(
            object : UtteranceProgressListener() {
                override fun onStart(id: String) = Unit

                override fun onBeginSynthesis(id: String, rate: Int, format: Int, channels: Int) {
                    synchronized(running) { formats[id] = rate to format }
                }

                override fun onAudioAvailable(id: String, audio: ByteArray) {
                    val (rate, format) = synchronized(running) { formats[id] } ?: return
                    give(id, Made.Piece(Sound(samples(audio, format), rate)))
                }

                override fun onDone(id: String) = give(id, Made.Done)

                override fun onStop(id: String, interrupted: Boolean) = give(id, Made.Failed)

                @Deprecated("Deprecated in Java")
                override fun onError(id: String) = give(id, Made.Failed)

                override fun onError(id: String, code: Int) = give(id, Made.Failed)
            }
        )
    }

    private fun give(id: String, made: Made) {
        synchronized(running) { running[id] }?.trySend(made)
    }

    override fun say(text: String): Utterance =
        object : Utterance {
            private val rest = ArrayDeque(speechParts(text, minOf(SPOKEN_AT_ONCE, maxLength())))
            private var id: String? = null
            private var file: File? = null

            /** What came after the pieces that [joined] took. */
            private var after: Made? = null

            override suspend fun next(): Sound? {
                while (true) {
                    val now = id ?: begin() ?: return null
                    val from = synchronized(running) { running.getValue(now) }
                    when (val made = after ?: from.receive()) {
                        is Made.Piece ->
                            if (made.sound.samples.isNotEmpty()) return joined(from, made.sound)
                        Made.Done -> {
                            rest.removeFirst()
                            end()
                        }
                        Made.Failed -> {
                            end()
                            throw ReadingFailed(NOT_SAID)
                        }
                    }
                }
            }

            /** Takes in what else is ready, as Android gives the sound in very small pieces. */
            private fun joined(from: Channel<Made>, first: Sound): Sound {
                val all = mutableListOf(first.samples)
                while (true) {
                    val more = from.tryReceive().getOrNull() ?: break
                    if (more !is Made.Piece) {
                        after = more
                        break
                    }
                    all += more.sound.samples
                }
                return Sound(all.flatten(), first.rate)
            }

            private fun begin(): String? {
                val part = rest.firstOrNull() ?: return null
                val name = "read-${++count}"
                val to =
                    try {
                        File.createTempFile("read", ".wav", folder)
                    } catch (_: IOException) {
                        throw ReadingFailed(NOT_SAID)
                    }
                synchronized(running) { running[name] = Channel(Channel.UNLIMITED) }
                id = name
                file = to
                if (engine.synthesizeToFile(part, Bundle(), to, name) != TextToSpeech.SUCCESS)
                    give(name, Made.Failed)
                return name
            }

            private fun end() {
                synchronized(running) {
                    running.remove(id)
                    formats.remove(id)
                }
                file?.delete()
                id = null
                file = null
                after = null
            }

            override suspend fun close() = end()
        }

    override fun close() = engine.shutdown()
}

private fun maxLength() = TextToSpeech.getMaxSpeechInputLength()

private fun List<ShortArray>.flatten(): ShortArray {
    val all = ShortArray(sumOf { it.size })
    var at = 0
    for (part in this) {
        part.copyInto(all, at)
        at += part.size
    }
    return all
}

/** Turns what Android's voice makes into 16-bit samples. */
internal fun samples(audio: ByteArray, format: Int): ShortArray {
    val bytes = ByteBuffer.wrap(audio).order(ByteOrder.nativeOrder())
    return when (format) {
        AudioFormat.ENCODING_PCM_8BIT ->
            ShortArray(audio.size) { (((audio[it].toInt() and 0xff) - 128) shl 8).toShort() }
        AudioFormat.ENCODING_PCM_FLOAT ->
            ShortArray(audio.size / 4) {
                (bytes.getFloat(it * 4).coerceIn(-1f, 1f) * Short.MAX_VALUE).toInt().toShort()
            }
        else -> ShortArray(audio.size / 2) { bytes.getShort(it * 2) }
    }
}
