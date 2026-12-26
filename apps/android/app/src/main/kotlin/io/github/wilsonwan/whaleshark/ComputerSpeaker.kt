package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Speaks with a [voice] that a computer makes. A new text ends the one being said. */
internal class ComputerSpeaker(private val voice: Voice, private val output: SoundOutput) :
    Speaker {
    override var problem: String? = null
        private set

    private val turn = Mutex()
    private var saying: Job? = null

    override suspend fun ready() = true

    override suspend fun say(text: String): Boolean {
        stop()
        return turn.withLock {
            problem = null
            try {
                speak(text)
                true
            } catch (e: ReadingFailed) {
                problem = e.message
                false
            } catch (e: CancellationException) {
                output.flush()
                coroutineContext.ensureActive()
                true
            }
        }
    }

    private suspend fun speak(text: String) = coroutineScope {
        saying = coroutineContext.job
        for (part in speechParts(text, ProtocolLimits.MAX_READ_ALOUD_TEXT_LENGTH)) {
            ensureActive()
            speakPart(part)
        }
        output.finish()
    }

    private suspend fun speakPart(text: String) = coroutineScope {
        val sounds = Channel<Sound>(1)
        launch {
            val utterance = voice.say(text)
            try {
                while (true) sounds.send(utterance.next() ?: break)
                sounds.close()
            } finally {
                withContext(NonCancellable) { utterance.close() }
            }
        }
        for (sound in sounds) output.play(sound)
    }

    override fun stop() {
        saying?.cancel()
        saying = null
    }

    override fun close() {
        stop()
        output.close()
        voice.close()
    }
}
