package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MAX_PHONE_ADDRESS_LENGTH
import io.github.wilsonwan.whaleshark.protocol.PHONE_CODE_LENGTH
import io.github.wilsonwan.whaleshark.protocol.PhonePairing
import io.github.wilsonwan.whaleshark.protocol.isPhoneAddress
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.launch

/** What the sheet holds that connects a real phone. */
internal class PhoneForm(val session: String) {
    /** How far it is, or null while the computer looks for the phone by the code alone. */
    var step by mutableStateOf<PhonePairing?>(null)
    var code by mutableStateOf("")
    var address by mutableStateOf("")
    var isBusy by mutableStateOf(false)
    var problem by mutableStateOf<String?>(null)

    val canSend
        get() =
            !isBusy &&
                isPhoneAddress(address.trim()) &&
                (step == PhonePairing.PAIRED || code.length == PHONE_CODE_LENGTH)
}

/** Connects real phones to a computer. */
internal class PhoneDesk(private val machine: MachineSessions) {
    private val calls = machine.actions.devices

    var form by mutableStateOf<PhoneForm?>(null)
        private set

    fun open(session: String) {
        form = PhoneForm(session)
    }

    fun close() {
        form = null
    }

    /** Takes the digits of [text], and pairs by itself once the code is whole. */
    fun type(form: PhoneForm, text: String) {
        val code = text.filter { it in '0'..'9' }.take(PHONE_CODE_LENGTH)
        if (form.isBusy || code == form.code) return
        form.code = code
        form.problem = null
        if (form.step == null && code.length == PHONE_CODE_LENGTH) pair(form, null)
    }

    fun typeAddress(form: PhoneForm, text: String) {
        if (form.isBusy) return
        form.address = text.take(MAX_PHONE_ADDRESS_LENGTH)
        form.problem = null
    }

    /** Goes on with the address that the person typed. */
    fun send(form: PhoneForm) {
        if (!form.canSend) return
        val address = form.address.trim()
        if (form.step != PhonePairing.PAIRED) pair(form, address)
        else work(form, { calls.connect(it, address) }) { finish(form) }
    }

    private fun pair(form: PhoneForm, address: String?) =
        work(form, { calls.pair(it, form.code, address) }) { state ->
            if (state == PhonePairing.CONNECTED) finish(form)
            else {
                form.step = state
                form.address = ""
            }
        }

    private fun finish(form: PhoneForm) {
        if (this.form === form) close()
    }

    private fun <T> work(
        form: PhoneForm,
        act: suspend (Connected) -> SessionResult<T>,
        done: (T) -> Unit,
    ) {
        val connection = machine.connection ?: return
        form.problem = null
        form.isBusy = true
        machine.scope.launch {
            val result = act(connection)
            form.isBusy = false
            when (result) {
                is Success -> done(result.value)
                is Failure -> {
                    form.problem = result.message
                    if (form.step == null) form.code = ""
                }
            }
        }
    }
}
