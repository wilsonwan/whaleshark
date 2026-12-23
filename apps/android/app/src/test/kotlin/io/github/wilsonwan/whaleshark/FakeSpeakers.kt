package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.CompletableDeferred

/** Notes what it is given. A sound is over once [next] is called for it, unless [quick]. */
internal class FakeSpeakers(var quick: Boolean = false) : SoundOutput {
    val played = mutableListOf<Sound>()
    val said = mutableListOf<String>()
    var paused = false
    var speed = 0.0
    var closed = 0
    private var heard: CompletableDeferred<Unit>? = null

    val turn = FakeTurn()

    override suspend fun play(sound: Sound) {
        played += sound
        said += "play"
        if (quick) return
        CompletableDeferred<Unit>().also { heard = it }.await()
    }

    /** Lets the sound that plays come to its end. */
    fun next() {
        checkNotNull(heard) { "Nothing plays" }.complete(Unit)
    }

    override suspend fun finish() = Unit

    override fun pause() {
        paused = true
    }

    override fun resume() {
        paused = false
    }

    override fun flush() {
        said += "flush"
    }

    override fun speed(speed: Double) {
        this.speed = speed
    }

    override fun close() {
        closed++
    }
}

internal class FakeTurn : SoundTurn {
    var given = true
    var has = false
        private set

    lateinit var taken: () -> Unit
    lateinit var back: () -> Unit

    override fun take(taken: () -> Unit, back: () -> Unit): Boolean {
        this.taken = taken
        this.back = back
        has = given
        return given
    }

    override fun leave() {
        has = false
    }
}
