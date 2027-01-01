package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AttachedTerminal
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import io.github.wilsonwan.whaleshark.protocol.TerminalRecord
import io.github.wilsonwan.whaleshark.protocol.TerminalSize
import io.github.wilsonwan.whaleshark.protocol.TerminalState
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private const val INTERRUPTED =
    "Terminal output was interrupted. Reattach to get the current screen."
internal const val TOO_MUCH_PASTE = "That is too much to paste into a terminal (over 1 MiB)"

/** What waits to be drawn, in bytes, before the phone gives up on keeping pace. */
private const val MOST_UNDRAWN = 8 * 1024 * 1024
private val patience = 30.seconds

/** A keyboard that slides in or out changes the size many times. */
private val settling = 150.milliseconds

/** Ends what was half read, leaves the alternate screen, and forgets modes, text and history. */
private val forget = "\u0018\u001b[?1049l\u001bc\u001b[3J".encodeToByteArray()

/** The terminal on the page. Its text stays while the connection is away. */
internal class ShownTerminal(
    private val machine: MachineSessions,
    record: TerminalRecord,
    private val report: (Failure) -> Unit,
    private val type: (String, String) -> Unit,
) {
    var record by mutableStateOf(record)
        private set

    val held = HeldKeys()

    /** The size to keep to where that is not the one that fits, or null. */
    var kept by mutableStateOf(record.size.takeIf { record.state != TerminalState.RUNNING })
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    /** Whether all of the earlier output is drawn, so that keys go to the terminal. */
    var ready by mutableStateOf(false)
        private set

    /** What waits for a yes to be pasted. */
    var pasting by mutableStateOf<String?>(null)

    val drawing =
        machine.terminalDrawings.create(record.size, held, machine.worker, ::typed, ::sized)

    val typing
        get() = record.state == TerminalState.RUNNING

    private val calls = machine.actions.terminals
    private var fits: TerminalSize? = null
    private var tight = false
    private var resizing = false
    private val sizedElsewhere
        get() = kept != null && kept != fits

    /** The columns that the drawn lines were wrapped to. */
    private var wrapped = 0
    private val wanted =
        MutableSharedFlow<TerminalSize>(replay = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    private var source: Connected? = null
    private var following: Job? = null
    private val agreed = ArrayDeque<TerminalPaste>()
    private var pageTransfer: Long? = null

    fun shows(connection: Connected, transfer: Long) =
        source === connection && following?.isActive == true && pageTransfer == transfer

    fun attach(connection: Connected?) {
        if (connection === source) return
        leave()
        if (connection == null) return
        source = connection
        failure = null
        if (typing) kept = fits?.takeIf { tight }
        startFollowing(connection)
    }

    private fun startFollowing(connection: Connected) {
        pageTransfer = null
        following?.cancel()
        ready = false
        following = machine.scope.launch(start = CoroutineStart.UNDISPATCHED) { follow(connection) }
    }

    /** The library cuts lines off where it gets narrower. The server's snapshot wraps them. */
    private fun wrapAgain() {
        val connection = source ?: return
        if (ready && record.size.cols != wrapped) startFollowing(connection)
    }

    private fun leave() {
        source = null
        ready = false
        agreed.clear()
        following?.cancel()
        following = null
    }

    fun retry() {
        val connection = source ?: return
        leave()
        attach(connection)
    }

    fun close() {
        leave()
        drawing.close()
    }

    private fun typed(bytes: ByteArray) {
        if (!ready || !typing || bytes.isEmpty()) return
        val pending = agreed.firstOrNull()
        if (pending != null && pending.take(bytes, ::key)) {
            val text = pending.result ?: return
            agreed.removeFirst()
            type(record.id, text)
        } else key(bytes.decodeToString())
    }

    private fun key(text: String) {
        val lines = text.keyboardPaste()
        if (lines == null) type(record.id, text) else paste(lines)
    }

    private fun sized(size: TerminalSize) {
        if (kept != null) return
        val fitting = size.fitting()
        fits = fitting
        tight = size != fitting
        if (tight) kept = fitting
        wanted.tryEmit(fitting)
    }

    /** The room on the page changed, so a size that did not fit into it may do now. */
    fun roomChanged() {
        if (tight && kept == fits) kept = null
    }

    /** Gives the terminal the size that fits here again, after another device chose its own. */
    fun take() {
        val size = fits ?: return
        if (!typing || kept == null || kept == size) return
        kept = size.takeIf { tight }
        wanted.tryEmit(size)
    }

    /** Presses [sign] with Ctrl, whatever is held. */
    fun command(sign: Char) {
        take()
        held.alt = false
        held.ctrl = true
        drawing.press(sign)
    }

    fun changed(next: TerminalRecord) {
        record = next
        when {
            !typing -> {
                kept = next.size
                pasting = null
                agreed.clear()
            }
            !ready || resizing || fits == null -> Unit
            next.size != fits -> kept = next.size
            else -> kept = next.size.takeIf { tight }
        }
        if (!resizing) wrapAgain()
    }

    /** Text of more than one line waits for a yes in [pasting] unless it is [sure]. */
    fun paste(text: String, sure: Boolean = false) {
        pasting = null
        if (!ready || !typing) return
        val clean =
            text.replace("\r\n", "\r").replace('\n', '\r').filter {
                it == '\r' || it == '\t' || !it.isISOControl()
            }
        val size = utf8Size(clean)
        when {
            clean.isEmpty() -> Unit
            size > MOST_INPUT -> report(Failure(TOO_MUCH_PASTE))
            '\r' in clean && !sure -> pasting = text
            size > MOST_INPUT - agreed.sumOf { it.size } -> report(Failure(INPUT_FULL))
            else -> {
                agreed.addLast(TerminalPaste(clean))
                drawing.paste(clean)
            }
        }
    }

    private suspend fun follow(connection: Connected) = coroutineScope {
        val transfer = calls.transfer()
        val arrived = Channel<TerminalOutput>(Channel.UNLIMITED)
        val undrawn = Undrawn()
        val reading =
            launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.terminalOutput.collect { output ->
                    val mine =
                        when (output) {
                            is TerminalOutput.Bytes -> output.transfer == transfer
                            is TerminalOutput.Snapshot -> output.transfer == transfer
                            TerminalOutput.Unreadable -> true
                        }
                    if (mine)
                        arrived.trySend(
                            if (undrawn.hold(output)) output else TerminalOutput.Unreadable
                        )
                }
            }
        try {
            if (typing && !sizedElsewhere) resize(connection, wanted.first())
            when (val reply = calls.attach(connection, record.id, transfer)) {
                is Failure -> {
                    failure = reply.message
                    report(reply)
                }
                is Success ->
                    if (!reply.value.terminal.sameAs(record))
                        failure = "The server returned a different terminal."
                    else {
                        val sizes = launch { wanted.collectLatest { settle(connection, it) } }
                        pageTransfer = transfer
                        draw(reply.value, arrived, undrawn)
                        failure = INTERRUPTED
                        sizes.cancel()
                    }
            }
        } finally {
            ready = false
            if (pageTransfer == transfer) pageTransfer = null
            reading.cancel()
            machine.scope.launch { calls.detach(connection, transfer) }
        }
        reading.cancel()
    }

    private suspend fun settle(connection: Connected, size: TerminalSize) {
        if (typing && !sizedElsewhere && size != record.size) {
            resizing = true
            delay(settling)
            resize(connection, size)
        }
        resizing = false
        wrapAgain()
    }

    private suspend fun resize(connection: Connected, size: TerminalSize) {
        if (size == record.size) return
        when (val reply = calls.resize(connection, record.id, size)) {
            is Success -> record = reply.value
            is Failure -> report(reply)
        }
    }

    private class Undrawn {
        private var bytes = 0

        fun hold(output: TerminalOutput): Boolean {
            if (output is TerminalOutput.Bytes) bytes += output.bytes.size
            return bytes <= MOST_UNDRAWN
        }

        fun drew(output: TerminalOutput.Bytes) {
            bytes -= output.bytes.size
        }
    }

    /** Returns when the output can no longer be followed. */
    private suspend fun draw(
        attached: AttachedTerminal,
        arrived: Channel<TerminalOutput>,
        undrawn: Undrawn,
    ) {
        record = attached.terminal
        if (!typing) kept = record.size
        var left = startOver(attached.snapshotSize)
        var fresh = left > 0
        while (true) {
            val output =
                if (left == 0) arrived.receive()
                else withTimeoutOrNull(patience) { arrived.receive() }
            when (output) {
                null,
                TerminalOutput.Unreadable -> return
                is TerminalOutput.Snapshot -> {
                    left = startOver(output.size)
                    fresh = left > 0
                }
                is TerminalOutput.Bytes -> {
                    val earlier = minOf(left, output.bytes.size)
                    if (earlier > 0) {
                        val piece = output.bytes.copyOf(earlier)
                        drawing.write(if (fresh) forget + piece else piece)
                        fresh = false
                        left -= earlier
                        if (left == 0) ready = true
                    }
                    if (earlier < output.bytes.size)
                        drawing.write(output.bytes.copyOfRange(earlier, output.bytes.size))
                    undrawn.drew(output)
                }
            }
        }
    }

    private suspend fun startOver(snapshotSize: Int): Int {
        ready = false
        agreed.clear()
        wrapped = record.size.cols
        drawing.resize(record.size)
        if (snapshotSize == 0) {
            drawing.write(forget)
            ready = true
        }
        return snapshotSize
    }
}
