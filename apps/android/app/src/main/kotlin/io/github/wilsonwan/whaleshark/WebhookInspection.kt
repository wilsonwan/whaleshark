package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.serialization.json.Json

@Composable
private fun RequestText(title: String, value: String?) {
    Group(title)
    if (value == null) {
        HubWords(
            "Unavailable. The hub did not keep this data or the delivery predates this feature."
        )
        return
    }
    SelectionContainer {
        Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
            var start = 0
            while (start < value.length) {
                var end = minOf(start + 2048, value.length)
                if (end < value.length && value[end].isLowSurrogate()) end--
                Text(
                    value.substring(start, end),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodyMedium,
                )
                start = end
            }
        }
    }
}

@Composable
internal fun WebhookInspection(
    book: WebhookBook,
    hook: Webhook,
    enabled: Boolean,
    now: Long,
    open: (String) -> Unit,
) {
    val detail = book.detail
    if (detail == null) {
        if (enabled && book.readFailure == null) HubWords("Loading delivery…")
        return
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        DeliverySummary(book, hook, detail.delivery, enabled, now, Modifier, open)
        when (detail.delivery.outcome) {
            DeliveryOutcome.STARTED -> RequestText("Message sent to the agent", detail.prompt)
            DeliveryOutcome.WAITING -> HubWords("Work has not started yet.")
            else -> HubWords("No session started.")
        }
        RequestText(
            "Request headers",
            detail.headers
                ?.entries
                ?.joinToString("\n") { (key, value) -> "$key: $value" }
                ?.ifEmpty { "No event, delivery or timestamp headers." },
        )
        RequestText("Received body", detail.body)
    }
}

private fun problem(event: String?, body: String): String? {
    if (event != null && !event.within(256)) return "Use an event of up to 256 characters."
    if (body.encodeToByteArray().size > Webhooks.MAX_BODY_BYTES) return "Use a body up to 256 KiB."
    val parsed =
        try {
            if (jsonTextProblem(body) == null) Json.parseToJsonElement(body) else null
        } catch (_: IllegalArgumentException) {
            null
        }
    return if (parsed == null) "The body is not valid JSON." else null
}

@Composable
internal fun WebhookSample(book: WebhookBook, hook: Webhook, enabled: Boolean) {
    var event by retain(hook.id) { mutableStateOf("") }
    var body by retain(hook.id) { mutableStateOf("{}") }
    var invalid by remember { mutableStateOf<String?>(null) }
    fun clear() {
        book.clearSample()
        invalid = null
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        HubWords("No session will start. The sample stays out of delivery history.")
        FormText(
            "Event (optional)",
            "sample-event",
            event,
            false,
            enabled,
            keyboard = KeyboardOptions.Default,
        ) {
            clear()
            event = it
        }
        FormText(
            "JSON body",
            "sample-body",
            body,
            false,
            enabled,
            lines = 5,
            keyboard = KeyboardOptions.Default,
        ) {
            clear()
            body = it
        }
        Action(
            "Preview",
            "sample-preview",
            Modifier.padding(horizontal = 20.dp),
            enabled,
            Look.FILLED,
        ) {
            val name = event.ifEmpty { null }
            invalid = problem(name, body)
            if (invalid == null) book.trySample(hook.id, name, body)
        }
        invalid?.let { HubProblem(it, "sample-invalid") }
        book.preview?.let {
            when {
                !it.matches -> HubWords("Does not match. " + it.reason.orEmpty())
                it.group == null -> HubWords("Matches. Would start immediately.")
                else ->
                    HubWords(
                        "Matches. Would wait for the ${hook.plan.coalesce?.seconds}-second window for ${it.group}."
                    )
            }
            if (it.matches) RequestText("Proposed message", it.prompt)
        }
    }
}
