package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ORDER
import io.github.wilsonwan.whaleshark.protocol.KeptSetting
import io.github.wilsonwan.whaleshark.protocol.NewestSetting
import io.github.wilsonwan.whaleshark.protocol.RefusedSetting
import io.github.wilsonwan.whaleshark.protocol.SavedSetting
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.protocol.ServerSettingName
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.SettingStamp
import io.github.wilsonwan.whaleshark.protocol.newestSetting
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A change waits this long for the next, so that several quick ones go out as one. */
internal val QUIET = 500.milliseconds
private val FIRST_RETRY = 5.seconds
private val LONGEST_RETRY = 10.minutes

private enum class Problem {
    CLOCK,
    FAILED,
}

/** What a [Link] works with, the same for every computer. */
internal interface Exchange {
    val kept: Kept
    val joined: Joined
    val meetings: Meetings
    val on: Boolean

    /** When the settings here and on a computer were the same, or null when they never were. */
    fun last(computer: String): Long?

    fun inStepNow(computer: String)

    /** Tells that what [Link.inStep] gives may have changed. */
    fun publish()
}

/** Keeps the settings here and on the [computer] behind [server] the same while it is connected. */
internal class Link(
    private val computer: String,
    private val server: MachineLink,
    private val scope: CoroutineScope,
    private val exchange: Exchange,
) {
    private val kept = exchange.kept
    private var connection: MachineState.Connected? = null
    private var heard = false

    /** The newest stamp the server is known to have, or was offered on this connection. */
    private val has = mutableMapOf<String, SettingStamp>()
    private val waiting = linkedSetOf<String>()
    private var sending = false
    private var problem: Problem? = null
    private val noRoom = mutableSetOf<String>()

    /** The call that runs, whose answer is dropped when it is cancelled. */
    private var call: Job? = null
    private var timer: Job? = null
    private var retry = FIRST_RETRY

    private val watching =
        listOf(
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                server.events.collect(::receive)
            },
            scope.launch(start = CoroutineStart.UNDISPATCHED) { server.state.collect(::follow) },
        )

    private val shares
        get() = connection?.features?.contains(SavedSettings.FEATURE) == true

    private fun supports(name: String) =
        when (name) {
            Settings.sessionPinOrder.name ->
                connection?.features?.contains(SavedSettings.SESSION_PIN_ORDER) == true
            Settings.folderOrder.name,
            Settings.folderOrderMode.name -> connection?.features?.contains(FOLDER_ORDER) == true
            else -> true
        }

    val inStep: InStep
        get() {
            val last = exchange.last(computer)
            return when {
                !exchange.on -> InStep.Off
                connection == null -> InStep.NotConnected(last)
                !shares -> InStep.OldServer
                problem == Problem.CLOCK -> InStep.Clock
                problem == Problem.FAILED -> InStep.Failed(last)
                !heard || sending || waiting.isNotEmpty() -> InStep.Exchanging
                noRoom.isNotEmpty() -> InStep.Refused(noRoom.size)
                else -> InStep.Same
            }
        }

    private fun follow(state: MachineState) {
        val next = state as? MachineState.Connected
        if (next === connection) return
        leave()
        connection = next
        retry = FIRST_RETRY
        start()
        exchange.publish()
    }

    private fun leave() {
        if (inStep == InStep.Same) exchange.inStepNow(computer)
        pause()
    }

    private fun pause() {
        timer?.cancel()
        call?.cancel()
        heard = false
        sending = false
        waiting.clear()
    }

    fun start() {
        pause()
        has.clear()
        noRoom.clear()
        problem = null
        if (!shares || !exchange.on) return
        call =
            request(SavedSettings.subscribe()) { received ->
                val settings = received.filter { supports(it.name) }
                retry = FIRST_RETRY
                meet(settings)
                hear(settings)
                heard = true
                kept.names.forEach(::offer)
                send()
            }
    }

    private fun <T> request(call: SessionCall<T>, answer: (T) -> Unit): Job {
        val on = checkNotNull(connection)
        return scope.launch {
            val result =
                try {
                    call.method.result(server.callOn(on, call.method.name, call.params))
                } catch (_: NotConnectedException) {
                    return@launch pause()
                } catch (_: ConnectionEndedException) {
                    return@launch pause()
                } catch (e: CallException) {
                    return@launch if (e.failure is CallFailure.Ended) pause() else fail()
                }
            answer(result)
        }
    }

    private fun fail() {
        heard = false
        sending = false
        waiting.clear()
        problem = Problem.FAILED
        after(retry) {
            start()
            exchange.publish()
        }
        retry = minOf(retry * 2, LONGEST_RETRY)
        exchange.publish()
    }

    private fun after(wait: Duration, act: () -> Unit) {
        timer?.cancel()
        timer = scope.launch {
            delay(wait)
            timer = null
            act()
        }
    }

    private fun receive(event: Event) {
        if (event.name != SavedSettings.CHANGED || !exchange.on || !shares) return
        val settings = SavedSettings.changed(event)
        if (settings == null) start() else hear(settings.filter { supports(it.name) })
    }

    private fun isNewer(theirs: SavedSetting) =
        newestSetting(
            kept[theirs.name],
            KeptSetting(theirs.value, theirs.stamp),
            kept.now(),
        ) == NewestSetting.THEIRS

    /** Joins what the computer has from before it met any other with what the others have. */
    private fun meet(settings: List<SavedSetting>) {
        val first = exchange.last(computer) == null && isUnmet(settings)
        fun isMet(one: SavedSetting) =
            first || one.stamp.lowest || one.stamp.undated && kept[one.name]?.stamp?.undated == true
        exchange.meetings.note(computer, settings, ::isMet, ::isNewer)
        for (setting in settings) {
            val mine = kept[setting.name]?.value ?: continue
            if (!isMet(setting)) continue
            val word =
                if (isNewer(setting)) joinedWord(setting.name, setting.value, mine)
                else joinedWord(setting.name, mine, setting.value)
            if (word != null) kept.change(setting.name, word)
        }
    }

    private fun knownStamp(name: String) = has[name]?.takeUnless { it.tooFarAhead(kept.now()) }

    private fun hear(settings: List<SavedSetting>) {
        val joining = exchange.last(computer) == null
        for (setting in settings) {
            val (name, value, stamp) = Triple(setting.name, setting.value, setting.stamp)
            if (stamp.tooFarAhead(kept.now())) {
                problem = Problem.CLOCK
                continue
            }
            val known = knownStamp(name)
            if (known == null || stamp > known) has[name] = stamp
            if (!isForEveryDevice(name, value) || !isNewer(setting)) continue
            val ofServer = ServerSettingName.of(name) != null
            val taken = KeptSetting(value, if (ofServer && stamp.lowest) kept.firstMet() else stamp)
            val choice = !ofServer && Computers.ofSetting(name) == null
            if (joining && choice) exchange.joined.takes(name, taken, stamp)
            kept.write(name, taken)
        }
        if (joining) exchange.joined.finish()
    }

    /** Lets a setting go out with the next message when the server does not have it as it is. */
    fun offer(name: String) {
        if (!heard || !supports(name)) return
        val mine = kept[name] ?: return
        if (!isForEveryDevice(name, mine.value)) return
        val known = knownStamp(name)
        val stamp = mine.stamp
        if (stamp == null || stamp.tooFarAhead(kept.now())) {
            if (known == null && (stamp != null || !isDefault(name, mine.value)))
                kept.write(name, KeptSetting(mine.value, kept.lowest()))
        } else if (known == null || stamp > known) waiting += name
    }

    fun sendSoon() {
        if (waiting.isEmpty()) return
        after(QUIET, ::send)
        exchange.publish()
    }

    private fun send() {
        timer?.cancel()
        timer = null
        if (sending) return
        val settings = takeWaiting()
        if (settings.isEmpty()) {
            if (inStep == InStep.Same) exchange.inStepNow(computer)
            exchange.publish()
            return
        }
        sending = true
        exchange.publish()
        call =
            request(SavedSettings.put(settings)) { refused ->
                sending = false
                noRoom -= settings.map { it.name }.toSet()
                for ((name, reason) in refused) when (reason) {
                    RefusedSetting.AHEAD -> problem = Problem.CLOCK
                    RefusedSetting.OLDER -> Unit
                    else -> noRoom += name
                }
                send()
            }
    }

    private fun takeWaiting(): List<SavedSetting> {
        val names = waiting.take(SavedSettings.MAX_PUT)
        waiting -= names.toSet()
        return names.mapNotNull { name ->
            val mine = kept[name] ?: return@mapNotNull null
            val stamp = mine.stamp ?: return@mapNotNull null
            if (!isForEveryDevice(name, mine.value)) return@mapNotNull null
            has[name] = stamp
            SavedSetting(name, mine.value, stamp)
        }
    }

    fun close() {
        leave()
        watching.forEach { it.cancel() }
    }
}
