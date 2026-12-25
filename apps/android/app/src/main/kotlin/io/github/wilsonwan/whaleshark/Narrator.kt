package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.plus

/** Says single sentences with the [voice]. Use it on the main thread, which [scope] runs on too. */
@Stable
internal class Narrator(
    private val voice: Voice,
    private val output: SoundOutput,
    private val scope: CoroutineScope,
    speed: Double,
) {
    private val making = scope + SupervisorJob(scope.coroutineContext.job)
    private val parts = mutableMapOf<String, SpokenPart>()
    private val begun = mutableSetOf<String>()

    /** Why the voice stopped. After that it says nothing more. */
    var problem by mutableStateOf<String?>(null)
        private set

    init {
        output.speed(speed)
    }

    private fun part(text: String) = parts.getOrPut(text) { SpokenPart(text, voice, making) }

    private inline fun trying(work: () -> Unit) {
        if (problem != null) return
        try {
            work()
        } catch (failure: ReadingFailed) {
            problem = failure.message
        }
    }

    /** Whether [say] would begin at once. */
    fun ready(text: String) = problem != null || text in begun

    /** Returns once the voice can begin with [text], or cannot speak. */
    suspend fun prepare(text: String) = trying {
        part(text).piece(0)
        begun += text
    }

    /** Returns once [text] was heard, or cannot be said. */
    suspend fun say(text: String) {
        trying {
            var index = 0
            while (true) output.play(part(text).piece(index++) ?: break)
            output.finish()
        }
        begun -= text
        parts.remove(text)?.close(scope)
    }

    fun pause() = output.pause()

    fun resume() = output.resume()

    /** Drops what was not heard yet. */
    fun stop() = output.flush()

    fun close() {
        for (part in parts.values) part.close(scope)
        parts.clear()
        making.cancel()
        output.close()
        voice.close()
    }
}
