package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.view.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.unit.IntSize
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DESKTOP_CONTROL
import io.github.wilsonwan.whaleshark.protocol.DEVICE_PAUSE_FRAME
import io.github.wilsonwan.whaleshark.protocol.DeviceAnswers
import io.github.wilsonwan.whaleshark.protocol.DeviceChange
import io.github.wilsonwan.whaleshark.protocol.DeviceEnding
import io.github.wilsonwan.whaleshark.protocol.DeviceImage
import io.github.wilsonwan.whaleshark.protocol.DeviceImages
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceQuality
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import io.github.wilsonwan.whaleshark.protocol.readDeviceChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val STOPPED = "The picture of this device stopped."

/** How often a picture that stopped is asked for again before the person has to. */
private const val MOST_TRIES = 3
private val pause = 1.seconds
private val steady = 30.seconds

/** A page that folds or turns with the phone is put up again well within this. */
private val lingering = 2.seconds

/** So many troubles in [troubleTime] make the picture simpler. */
private const val MOST_TROUBLES = 3
private val troubleTime = 1.minutes

/** The screen of one device, for the pages that show it. */
internal class ShownDevice(private val machine: MachineSessions, val id: String) {
    /** The size of the device's screen as it is held now, once it is known. */
    var size by mutableStateOf<DeviceImage.Size?>(null)
        private set

    /** The last single image, where there is no video. */
    var still by mutableStateOf<Bitmap?>(null)
        private set

    /** Whether there is a picture of the device to see. */
    var showing by mutableStateOf(false)
        private set

    var paused by mutableStateOf(false)
        private set

    var gone by mutableStateOf(false)
        private set

    /** Why there is no picture, and none comes until [retry]. */
    var failure by mutableStateOf<String?>(null)
        private set

    /** Counts what the person asked for again. */
    var attempt by mutableStateOf(0)
        private set

    private sealed interface Word {
        class Frame(val bytes: ByteArray) : Word {
            val suspended =
                if (bytes.firstOrNull()?.toInt() == DEVICE_PAUSE_FRAME) CompletableDeferred<Unit>()
                else null
        }

        class Note(val note: PlayerNote) : Word

        data object NewSurface : Word
    }

    private enum class End {
        QUALITY,
        STOPPED,
        REFUSED,
    }

    private val desktop
        get() = machine.devices.isDesktop(id)

    private val calls = machine.actions.devices
    private val best = MutableStateFlow(DeviceQuality.HIGH)
    private val quality: Flow<DeviceQuality> =
        best.combine(machine.costly) { best, costly ->
            if (costly) maxOf(best, DeviceQuality.LOW) else best
        }
    private val troubles = ArrayDeque<TimeMark>()
    private val place = MutableStateFlow<IntSize?>(null)

    class DesktopControl(val connection: Connected, val transfer: Long) {
        var pending by mutableStateOf(false)
        var message by mutableStateOf<String?>(null)
    }

    var control by mutableStateOf<DesktopControl?>(null)
        private set

    var conditionTransfer by mutableStateOf<Pair<Connected, Long>?>(null)
        private set

    private var followers = 0
    private var followed: Connected? = null
    private var streaming: Job? = null
    private var leaving: Job? = null

    @Volatile private var words = Channel<Word>(Channel.UNLIMITED)
    private val player =
        ScreenPlayer(machine.screenDecoders, machine.clock) { words.trySend(Word.Note(it)) }

    /** Sends what the person does, while a stream runs. */
    @Volatile private var input: Pair<Connected, Long>? = null

    private val fingers = DeviceInputs.Fingers()

    @Synchronized
    fun act(frame: ByteArray) {
        val (connection, transfer) = input ?: return
        if (!paused && fingers.accept(frame)) machine.link.sendData(connection, transfer, frame)
    }

    @Synchronized
    private fun pauseInput() {
        paused = true
        val lifted = fingers.cancel()
        val (connection, transfer) = input ?: return
        for (frame in lifted) machine.link.sendData(connection, transfer, frame)
    }

    fun paste(text: String, failed: (String) -> Unit) {
        val (connection, transfer) = input ?: return failed("Could not paste on the desktop.")
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val reply = calls.paste(connection, transfer, text)
            if (reply is Failure) failed(reply.message)
        }
    }

    /** Tells how large the whole screen is shown, in pixels of the phone. */
    fun showAt(size: IntSize) {
        place.value = size
    }

    fun show(surface: Surface, turned: Boolean) {
        player.show(surface, turned)
        words.trySend(Word.NewSurface)
    }

    /** Nothing draws on [surface] any more once this returns. */
    fun hide(surface: Surface) {
        if (player.hide(surface) && still == null) {
            if (!desktop) pauseInput()
            showing = false
        }
    }

    fun retry() {
        failure = null
        attempt++
    }

    /**
     * Shows the device until it is cancelled or there is a [failure]. The picture goes on for a
     * moment after that, for a page that takes over. Called on the main thread.
     */
    suspend fun follow(connection: Connected) {
        leaving?.cancel()
        followers++
        try {
            val current = streaming?.takeIf { it.isActive && followed === connection }
            (current ?: start(connection)).join()
        } finally {
            if (--followers == 0 && desktop) {
                streaming?.cancel()
                still = null
                showing = false
                if (machine.devices.taken == id) machine.devices.giveBack(id, connection)
            } else if (followers == 0)
                leaving =
                    machine.scope.launch {
                        delay(lingering)
                        streaming?.cancelAndJoin()
                        still = null
                        showing = false
                        machine.devices.letGo(id)
                    }
        }
    }

    private fun start(connection: Connected): Job {
        val before = streaming
        failure = null
        gone = false
        troubles.clear()
        best.value = DeviceQuality.HIGH
        followed = connection
        return machine.scope
            .launch {
                before?.cancelAndJoin()
                stream(connection)
            }
            .also { streaming = it }
    }

    private suspend fun stream(connection: Connected) =
        withContext(machine.worker) {
            var tries = 0
            while (true) {
                val since = machine.clock.markNow()
                val end = stream(connection, quality.first())
                if (end == End.REFUSED) break
                if (end == End.QUALITY) continue
                if (since.elapsedNow() > steady) tries = 0
                if (++tries == MOST_TRIES) {
                    failure = STOPPED
                    break
                }
                delay(pause)
                if (machine.devices.ready(connection).none { it.id == id }) break
            }
        }

    private suspend fun stream(connection: Connected, wanted: DeviceQuality): End {
        val transfer = calls.transfer()
        val arrived = Channel<Word>(Channel.UNLIMITED)
        val end = CompletableDeferred<End>()
        words = arrived
        player.startOver()
        return coroutineScope {
            launch(start = CoroutineStart.UNDISPATCHED) {
                var received = 0L
                machine.link.terminalOutput.collect { output ->
                    if (output == TerminalOutput.Unreadable) end.complete(End.STOPPED)
                    if (output !is TerminalOutput.Bytes || output.transfer != transfer)
                        return@collect
                    val frame = Word.Frame(output.bytes)
                    if (frame.suspended != null) {
                        arrived.send(frame)
                        frame.suspended.await()
                    }
                    received += output.bytes.size
                    machine.link.sendData(connection, transfer, DeviceAnswers.confirm(received))
                    if (frame.suspended == null) arrived.send(frame)
                }
            }
            launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.events.collect {
                    val change = readDeviceChange(it)
                    if (change is DeviceChange.Ended && change.transfer == transfer) {
                        gone = desktop && change.ending == DeviceEnding.GONE
                        end.complete(if (gone) End.REFUSED else End.STOPPED)
                    }
                }
            }
            var pictures: Job? = null
            try {
                when (val reply = calls.attach(connection, id, transfer, wanted)) {
                    is Failure -> {
                        failure = reply.message
                        End.REFUSED
                    }
                    is Success -> {
                        if (desktop && DESKTOP_CONTROL in connection.features)
                            control = DesktopControl(connection, transfer)
                        input = connection to transfer
                        if (!desktop) conditionTransfer = input
                        launch {
                            place.filterNotNull().collect {
                                val answer = DeviceAnswers.shown(it.width, it.height)
                                machine.link.sendData(connection, transfer, answer)
                            }
                        }
                        launch {
                            quality.first { it != wanted }
                            end.complete(End.QUALITY)
                        }
                        pictures = launch {
                            val images = DeviceImages()
                            fun answer(data: ByteArray) =
                                machine.link.sendData(connection, transfer, data)
                            for (word in arrived) when (word) {
                                is Word.Frame ->
                                    try {
                                        images.receive(word.bytes)?.let(::draw)
                                        word.suspended?.complete(Unit)
                                    } catch (_: IllegalStateException) {
                                        end.complete(End.STOPPED)
                                    }
                                is Word.NewSurface -> player.catchUp()
                                is Word.Note -> heed(word.note, ::answer)
                            }
                        }
                        end.await()
                    }
                }
            } finally {
                conditionTransfer = null
                input = null
                coroutineContext.cancelChildren()
                if (!desktop && size != null) pauseInput()
                if (desktop) {
                    withContext(NonCancellable) { pictures?.join() }
                    showing = false
                    still = null
                    if (control != null) {
                        control = null
                        machine.devices.letGo(id)
                    }
                }
                machine.scope.launch { calls.detach(connection, transfer) }
            }
        }
    }

    private fun draw(image: DeviceImage) {
        when (image) {
            DeviceImage.Pause -> {
                pauseInput()
                showing = false
                player.startOver()
            }
            is DeviceImage.Size -> {
                val next = image.screen ?: image
                if (!desktop && size != null && size != next) {
                    pauseInput()
                    showing = false
                }
                size = next
                player.resize(image)
            }
            is DeviceImage.Picture ->
                if (!image.isFile) player.receive(image)
                else
                    decodePicture(image.bytes, fullRoom)?.let {
                        still = it.bitmap
                        paused = false
                        showing = true
                    }
        }
    }

    private fun heed(note: PlayerNote, answer: (ByteArray) -> Unit) {
        when (note) {
            PlayerNote.DREW ->
                if (player.hasDrawn) {
                    paused = false
                    still = null
                    showing = true
                }
            PlayerNote.RENEW -> answer(DeviceAnswers.renew())
            PlayerNote.TROUBLE -> {
                if (!desktop) pauseInput()
                simplify()
            }
        }
    }

    private fun simplify() {
        troubles += machine.clock.markNow()
        while (troubles.first().elapsedNow() > troubleTime) troubles.removeFirst()
        if (troubles.size < MOST_TROUBLES) return
        troubles.clear()
        best.value = DeviceQuality.entries.getOrElse(best.value.ordinal + 1) { DeviceQuality.STILL }
    }
}
