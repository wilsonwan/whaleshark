package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceList
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.EmulatorSettings
import io.github.wilsonwan.whaleshark.protocol.EmulatorSize
import io.github.wilsonwan.whaleshark.protocol.MoreVersion
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.launch

private const val MAX_SHOWN_VERSIONS = 5

/**
 * What the sheet of an emulator holds. Without a [device] it makes a new one. The computer has the
 * versions of Android in [offered], and with [hasMore] the server can install others.
 */
internal class EmulatorForm(
    val session: String,
    device: Device?,
    val offered: List<String>,
    hasMore: Boolean = false,
) {
    var device by mutableStateOf(device)
    val old = device?.settings
    val versions = (offered.take(MAX_SHOWN_VERSIONS) + listOfNotNull(old?.version)).distinct()
    var settings by
        mutableStateOf(
            old ?: EmulatorSettings(EmulatorSize.PHONE, versions.firstOrNull().orEmpty(), null)
        )
    val canInstall = hasMore && device == null
    var isChoosingVersion by mutableStateOf(false)
    var more by mutableStateOf<SessionResult<List<MoreVersion>>?>(null)
    var isDeleting by mutableStateOf(false)
    var isBusy by mutableStateOf(false)
    var problem by mutableStateOf<String?>(null)

    var restart: EmulatorSettings? = null
    val saved
        get() = restart != null && !runs && device?.settings == restart

    val runs
        get() = device?.let { it.state != DeviceState.OFF || it.isStopping } == true

    /** The version to install first, or null where the computer has it. */
    val lacking
        get() = settings.version.takeIf { canInstall && it !in offered }

    val isSame
        get() = settings == old
}

/** What the person does with the emulators of a computer. It goes on after its page closes. */
internal class EmulatorDesk(val machine: MachineSessions, private val book: DeviceBook) {
    private val calls = machine.actions.devices
    private val busy = mutableStateSetOf<String>()

    /** Why something did not work, by the id of the emulator, or [AT_ONCE]. */
    val problems = mutableStateMapOf<String, String>()

    var form by mutableStateOf<EmulatorForm?>(null)
        private set

    fun isBusy(id: String) = id in busy

    /** Starts the emulator [id], or lets it wait for room. The list of [session] then opens it. */
    fun start(session: String, id: String) =
        work(id) { connection ->
            calls.start(connection, id).also { result ->
                if (result is Success && session !in book.shown)
                    book.awaited[session] = result.value
            }
        }

    /** Stops the emulator [id], or ends its wait. */
    fun stop(id: String) {
        for ((session, awaited) in book.awaited.toMap()) if (awaited == id)
            book.awaited.remove(session)
        work(id) { calls.stop(it, id) }
    }

    fun setAtOnce(count: Int) = work(AT_ONCE) { calls.setAtOnce(it, count) }

    /** Opens the settings of [device], or of a new emulator. */
    fun edit(session: String, device: Device?) {
        val emulators = book.list?.emulators
        form =
            EmulatorForm(
                session,
                device,
                emulators?.versions.orEmpty(),
                emulators?.hasMore == true && book.list?.setup?.progress == null,
            )
    }

    fun close() {
        form = null
    }

    fun save(form: EmulatorForm) =
        finish(form) { connection ->
            val device = form.device
            if (device != null) {
                val result =
                    if (form.saved) calls.start(connection, device.id)
                    else {
                        form.restart = form.settings.takeIf { form.runs }
                        calls.change(connection, device.id, form.settings, form.old)
                    }
                if (result is Failure && !form.saved) form.restart = null
                if (result is Success && form.restart != null)
                    book.awaited[form.session] = result.value
                result
            } else
                calls.create(connection, form.settings).also { result ->
                    if (result is Success) start(form.session, result.value)
                }
        }

    /** Installs the version that is [offered], and the server makes the emulator at the end. */
    fun install(form: EmulatorForm, offered: OfferedTools) {
        problems.remove(NEW)
        offered.accept(form.settings) { refusal ->
            if (this.form !== form) refusal?.let { problems[NEW] = it.message }
            else if (refusal == null) close()
        }
    }

    fun delete(form: EmulatorForm) {
        val id = form.device?.id ?: return
        finish(form) { calls.delete(it, id) }
    }

    fun follow(list: DeviceList) {
        val open = form ?: return
        val previous = open.device ?: return
        val current = list.devices.singleOrNull { it.emulatorId == previous.emulatorId }
        if (current == null) return close()
        val wasSaved = open.saved
        open.device = current
        if (!open.saved && (wasSaved || current.settings != open.old)) close()
    }

    private fun work(id: String, act: suspend (Connected) -> SessionResult<*>) {
        val connection = machine.connection ?: return
        if (!busy.add(id)) return
        problems.remove(id)
        machine.scope.launch {
            val result = act(connection)
            busy.remove(id)
            if (result is Failure) problems[id] = result.message
        }
    }

    /** Closes the sheet once it worked. A sheet that is gone by then leaves its problem behind. */
    private fun finish(
        form: EmulatorForm,
        act: suspend (Connected) -> SessionResult<*>,
    ) {
        val connection = machine.connection ?: return
        if (this.form !== form || form.isBusy) return
        form.isBusy = true
        form.problem = null
        machine.scope.launch {
            val result = act(connection)
            form.isBusy = false
            when {
                result is Failure && this@EmulatorDesk.form === form ->
                    form.problem = result.message
                result is Failure -> problems[form.device?.id ?: NEW] = result.message
                this@EmulatorDesk.form === form -> close()
            }
        }
    }

    companion object {
        const val AT_ONCE = "at-once"
        const val NEW = "new"
    }
}
