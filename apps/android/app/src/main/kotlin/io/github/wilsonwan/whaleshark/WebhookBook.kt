package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal class WebhookBook(private val machine: MachineSessions) {
    var status by mutableStateOf<WebhookStatus?>(null)
        private set

    var hooks by mutableStateOf<List<Webhook>?>(null)
        private set

    var deliveries by mutableStateOf<List<WebhookDelivery>?>(null)
        private set

    var inspecting by mutableStateOf<String?>(null)
        private set

    var detail by mutableStateOf<WebhookDetail?>(null)
        private set

    var sampling by mutableStateOf(false)
        private set

    var preview by mutableStateOf<WebhookPreview?>(null)
        private set

    var selected by mutableStateOf<String?>(null)
        private set

    var editing by mutableStateOf(false)
        private set

    var made by mutableStateOf<MadeWebhook?>(null)
        private set

    var busy by mutableStateOf(false)
        private set

    var revision by mutableIntStateOf(0)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    var readFailure by mutableStateOf<String?>(null)
        private set

    val hook
        get() = hooks?.find { it.id == selected }

    fun inspect(id: String? = null, sample: Boolean = false) {
        inspecting = id
        detail = null
        sampling = sample
        clearSample()
        readFailure = null
        revision++
    }

    fun clearSample() {
        failure = null
        preview = null
    }

    fun trySample(id: String, event: String?, body: String) {
        if (Webhooks.DELIVERIES !in machine.connection?.features.orEmpty()) return
        clearSample()
        write(Webhooks.preview(id, event, body)) { preview = it }
    }

    fun open(id: String?) {
        inspect()
        failure = null
        made = null
        editing = false
        if (selected != id) deliveries = null
        selected = id
    }

    fun edit() {
        failure = null
        editing = true
        revision++
    }

    fun refresh() {
        failure = null
        revision++
    }

    suspend fun read(connection: Connected) {
        val version = revision
        suspend fun <T> load(call: SessionCall<T>): T? {
            val result = machine.actions.webhooks(connection, call)
            if (version != revision || machine.connection !== connection) return null
            return when (result) {
                is SessionResult.Success -> result.value
                is SessionResult.Failure -> {
                    readFailure = result.displayMessage()
                    null
                }
            }
        }
        status = load(Webhooks.status()) ?: return
        hooks = load(Webhooks.list()) ?: return
        if (Webhooks.DELIVERIES !in connection.features && (sampling || inspecting != null)) {
            inspect()
            return
        }
        hook?.let { value ->
            deliveries = load(Webhooks.deliveries(value.id)) ?: return
            inspecting?.let { detail = load(Webhooks.delivery(value.id, it)) ?: return }
        }
        readFailure = null
    }

    private fun <T> write(call: SessionCall<T>, done: (T) -> Unit) {
        val connection = machine.connection ?: return
        if (busy || Webhooks.FEATURE !in connection.features) return
        busy = true
        revision++
        failure = null
        machine.scope.launch {
            try {
                when (val result = machine.actions.webhooks(connection, call)) {
                    is SessionResult.Success -> done(result.value)
                    is SessionResult.Failure -> failure = result.displayMessage()
                }
            } finally {
                busy = false
                revision++
            }
        }
    }

    fun set(on: Boolean, to: GuestAudience, name: String? = null) =
        write(Webhooks.set(on, to, name)) { status = it }

    private fun keep(value: Webhook) {
        hooks = hooks.orEmpty().filterNot { it.id == value.id } + value
    }

    private fun show(value: MadeWebhook) {
        keep(value.webhook)
        open(value.webhook.id)
        made = value
    }

    fun save(before: Webhook?, plan: WebhookPlan) {
        if (before == null) write(Webhooks.create(plan), ::show)
        else if (before.plan == plan) open(before.id)
        else
            write(Webhooks.update(before, plan)) {
                keep(it)
                editing = false
            }
    }

    fun rotate(value: Webhook) = write(Webhooks.newSecret(value.id), ::show)

    fun delete(value: Webhook) =
        write(Webhooks.delete(value.id)) {
            hooks = hooks?.filterNot { it.id == value.id }
            open(null)
        }

    fun again(value: Webhook, delivery: WebhookDelivery) {
        if (delivery.kept && delivery.outcome != DeliveryOutcome.WAITING)
            write(Webhooks.again(value.id, delivery.id)) { fresh ->
                deliveries = listOf(fresh) + deliveries.orEmpty().filterNot { it.id == fresh.id }
            }
    }
}
