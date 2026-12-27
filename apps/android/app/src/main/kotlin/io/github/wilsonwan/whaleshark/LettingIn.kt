package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.OneTimeKey
import io.github.wilsonwan.whaleshark.connection.PairingResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

internal sealed interface LetInStep {
    /** Android must first allow the local network. */
    data object LocalNetwork : LetInStep

    data object Connecting : LetInStep

    /** The computer asks its person, and shows the same [number]. */
    data class Waiting(val number: String) : LetInStep

    /** Every address is on the local network, and Android does not allow it. */
    data object LocalNetworkRefused : LetInStep

    data class Over(val result: PairingResult) : LetInStep
}

internal data class LetInRequest(val computer: String, val step: LetInStep)

internal typealias AskToLetIn =
    suspend (
        user: String,
        pins: Map<Address, HostKey>,
        once: OneTimeKey,
        waiting: (String) -> Unit,
    ) -> PairingResult

/** Asks for one scanned code at a time. The one-time key is never kept past its request. */
internal class LettingIn(
    private val scope: CoroutineScope,
    private val localNetworkAllowed: () -> Boolean,
    private val ask: AskToLetIn,
    private val letIn: (code: Pairing, address: Address, already: Boolean) -> Unit,
) {
    private val mutableRequest = MutableStateFlow<LetInRequest?>(null)
    val request: StateFlow<LetInRequest?> = mutableRequest.asStateFlow()

    private var held: Pairing? = null
    private var job: Job? = null

    /** [code] must hold a one-time key. */
    fun start(code: Pairing) {
        requireNotNull(code.once)
        stop()
        held = code
        if (localNetworkAllowed() || code.pins.keys.none(Address::isLan)) proceed()
        else show(code, LetInStep.LocalNetwork)
    }

    /** Goes on with the addresses that Android allows now. */
    fun proceed() {
        val code = held ?: return
        val once = code.once ?: return
        held = null
        val pins = if (localNetworkAllowed()) code.pins else code.pins.filterKeys { !it.isLan() }
        if (pins.isEmpty()) {
            once.forget()
            show(code, LetInStep.LocalNetworkRefused)
            return
        }
        show(code, LetInStep.Connecting)
        job = scope.launch {
            val result =
                try {
                    ask(code.form.user, pins, once) { show(code, LetInStep.Waiting(it)) }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    PairingResult.ConnectionFailed
                } finally {
                    once.forget()
                }
            val address =
                when (result) {
                    is PairingResult.LetIn -> result.address
                    is PairingResult.AlreadyIn -> result.address
                    else -> {
                        show(code, LetInStep.Over(result))
                        return@launch
                    }
                }
            mutableRequest.value = null
            letIn(code, address, result is PairingResult.AlreadyIn)
        }
    }

    /** Takes a request back that has no answer yet. */
    fun stop() {
        job?.cancel()
        job = null
        held?.once?.forget()
        held = null
        mutableRequest.value = null
    }

    private fun show(code: Pairing, step: LetInStep) {
        mutableRequest.value = LetInRequest(code.form.name, step)
    }
}
