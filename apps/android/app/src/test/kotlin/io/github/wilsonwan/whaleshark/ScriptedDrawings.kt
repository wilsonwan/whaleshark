package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import io.github.wilsonwan.whaleshark.protocol.TerminalSize
import kotlinx.coroutines.CoroutineDispatcher

/** Terminals without the native library, which cannot load here. They keep what is printed. */
internal class ScriptedDrawings : TerminalDrawings {
    val made = mutableListOf<ScriptedDrawing>()

    /** The size that fits on the page. */
    var room = TerminalSize(50, 30)

    override fun create(
        size: TerminalSize,
        held: HeldKeys,
        worker: CoroutineDispatcher,
        typed: (ByteArray) -> Unit,
        sized: (TerminalSize) -> Unit,
    ) = ScriptedDrawing(held, typed, sized) { room }.also { made += it }
}

internal class ScriptedDrawing(
    private val held: HeldKeys,
    private val typed: (ByteArray) -> Unit,
    private val sized: (TerminalSize) -> Unit,
    private val room: () -> TerminalSize,
) : TerminalDrawing {
    val printed = StringBuilder()
    var closed = false
        private set

    var typing = false
        private set

    var keyboard = false
        private set

    /** The size that the page asked for, or null for the one that fits. */
    var asked: TerminalSize? = null
        private set

    var resized: TerminalSize? = null
        private set

    lateinit var acts: TerminalActs
        private set

    fun type(text: String) = typed(text.encodeToByteArray())

    var onPaste: (String) -> Unit = ::type

    fun fits(size: TerminalSize) = sized(size)

    override suspend fun write(bytes: ByteArray) {
        printed.append(bytes.decodeToString())
    }

    override fun resize(size: TerminalSize) {
        resized = size
    }

    private fun press(name: String) {
        type((if (held.ctrl) "ctrl+" else "") + (if (held.alt) "alt+" else "") + name)
        held.clearTransients()
    }

    override fun press(key: TerminalKey) = press("<$key>")

    override fun press(sign: Char) = press(sign.toString())

    override fun paste(text: String) = onPaste(text)

    @Composable
    override fun Show(
        look: TerminalLook,
        size: TerminalSize?,
        typing: Boolean,
        keyboard: Boolean,
        acts: TerminalActs,
        modifier: Modifier,
    ) {
        this.typing = typing
        this.keyboard = keyboard
        this.acts = acts
        asked = size
        LaunchedEffect(size) { if (size == null) sized(room()) }
        Box(modifier)
    }

    override fun close() {
        closed = true
    }
}
