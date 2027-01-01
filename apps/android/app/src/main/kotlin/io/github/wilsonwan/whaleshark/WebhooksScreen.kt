package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

private val edge = Modifier.padding(horizontal = 20.dp)
private val WebhookStatus.switchedOn
    get() = on || (outside?.way ?: GuestWay.OFF) != GuestWay.OFF

private const val OFFLINE = "Without a connection to the hub, nothing can be changed."

@Composable
internal fun WebhooksScreen(
    sources: List<HomeSource>,
    openSession: (String, String) -> Unit,
    refresh: Refresh?,
    leave: () -> Unit,
) {
    val hub = LocalHub.current?.choice?.state?.collectAsState()?.value?.used
    val source = sources.find { hub != null && it.computer == hub }
    val connection = source?.connected
    val sessions = source?.sessions
    val problem =
        when {
            hub == null -> "Only the hub receives webhooks. Choose a hub on this phone first."
            source == null || sessions == null -> "Only the hub receives webhooks. $OFFLINE"
            connection != null && Webhooks.FEATURE !in connection.features ->
                "The server on the hub is too old for webhooks."
            else -> null
        }
    if (problem != null || source == null || sessions == null) {
        BackHandler(onBack = leave)
        Page("Webhooks", leave) { HubWords(problem ?: OFFLINE, "webhook-unavailable") }
        return
    }
    key(hub, sessions) {
        val scope = rememberCoroutineScope()
        val book = retain(sessions) { WebhookBook(sessions) }
        val revision = source.directory.entities[EntityKey("webhooks", "machine")]?.data
        LifecycleResumeEffect(connection, book.revision, revision) {
            val job = scope.launch {
                if (connection == null || book.busy || book.editing || book.made != null)
                    return@launch
                book.read(connection)
            }
            onPauseOrDispose { job.cancel() }
        }
        val made = book.made
        val hook = book.hook
        val enabled = connection != null && !book.busy
        val extended = Webhooks.DELIVERIES in connection?.features.orEmpty()
        val list = key(book.selected) { rememberLazyListState() }
        val now = clock(60_000)
        val open: (String) -> Unit = { openSession(source.id, it) }
        fun back() {
            if (book.busy) return
            when {
                book.inspecting != null || book.sampling -> book.inspect()
                made != null || book.editing -> book.open(book.selected)
                book.selected != null -> book.open(null)
                else -> leave()
            }
        }
        BackHandler(onBack = ::back)
        val title =
            when {
                book.inspecting != null -> "Delivery"
                book.sampling -> "Try sample"
                made != null -> "Address and secret"
                book.editing -> if (hook == null) "New webhook" else "Edit webhook"
                else -> hook?.plan?.name ?: "Webhooks"
            }
        val actions = buildList {
            if (!book.editing && made == null)
                add(
                    HeaderAction(LineIcons.refreshCw, "Refresh", "webhook-refresh", enabled) {
                        book.refresh()
                    }
                )
        }
        Page(title, ::back, actions = actions) {
            if (connection == null) HubWords(OFFLINE, "webhook-offline")
            (book.failure ?: book.readFailure)?.let { HubProblem(it, "webhook-error") }
            if (connection == null || book.readFailure != null) {
                Action("Retry", "webhook-read-retry", edge, !book.busy && refresh?.going != true) {
                    if (connection == null) refresh?.start?.invoke()
                    book.refresh()
                }
            }
            when {
                made != null -> Secret(made, ::back)
                book.editing -> WebhookForm(source, sessions, hook, enabled, book::save)
                hook != null && book.sampling -> WebhookSample(book, hook, enabled && extended)
                hook != null && book.inspecting != null ->
                    WebhookInspection(book, hook, enabled && extended, now, open)
                hook != null -> WebhookPage(book, hook, enabled, extended, now, list, open)
                book.selected != null -> HubWords("This webhook was removed.")
                else -> WebhookList(source, book, enabled)
            }
        }
    }
}

@Composable
private fun WebhookList(source: HomeSource, book: WebhookBook, enabled: Boolean) {
    val state = book.status ?: return
    val hooks = book.hooks
    val blocked =
        state.closed?.takeUnless { it == "Webhooks stopped because this device left Tailscale." }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
        SwitchRow(
            "All webhooks",
            "webhooks-on",
            state.switchedOn,
            "Only the hub receives webhooks. Your hub is ${source.name}.",
            enabled && (state.switchedOn || blocked == null),
        ) {
            book.set(it, state.outside?.to ?: GuestAudience.HERE)
        }
        if (blocked != null) HubProblem(blocked)
        else if (!state.switchedOn) (state.closed ?: state.outside?.text)?.let { HubWords(it) }
        if (state.switchedOn)
            state.outside?.let { outside ->
                Audience(
                    outside,
                    source.name,
                    webhooks = true,
                    enabled = enabled,
                    retry = { book.set(true, outside.to) },
                ) { to, name ->
                    book.set(true, to, name)
                }
            }
        if (hooks == null) return@Column
        Group("Webhooks")
        if (hooks.isEmpty())
            HubWords(
                "Anyone who knows the secret can start work on this computer, and text from outside can try to mislead the agent.",
                "webhook-warning",
            )
        for (hook in hooks) {
            val plan = hook.plan
            val folder = source.directory.project(plan.project)?.name ?: "Folder missing"
            NavRow(
                plan.name,
                "webhook-${hook.id}",
                "${plan.sender.label()} · $folder",
                when {
                    !plan.enabled -> "Off"
                    !state.on -> "Paused"
                    else -> "On"
                },
                enabled = !book.busy,
            ) {
                book.open(hook.id)
            }
        }
        if (hooks.size >= Webhooks.MAX_WEBHOOKS)
            HubWords("You can have up to ${Webhooks.MAX_WEBHOOKS} webhooks.")
        else
            Action(
                "New webhook",
                "webhook-new",
                edge.padding(vertical = 12.dp),
                enabled,
                Look.FILLED,
                LineIcons.plus,
            ) {
                book.edit()
            }
    }
}

@Composable
private fun WebhookPage(
    book: WebhookBook,
    hook: Webhook,
    enabled: Boolean,
    extended: Boolean,
    now: Long,
    list: LazyListState,
    open: (String) -> Unit,
) {
    val plan = hook.plan
    var rotate by remember { mutableStateOf(false) }
    var delete by remember { mutableStateOf(false) }
    LazyColumn(
        state = list,
        contentPadding = PaddingValues(bottom = 20.dp),
        modifier = Modifier.testTag("webhook-page"),
    ) {
        item {
            SwitchRow(
                "Webhook",
                "webhook-on",
                plan.enabled,
                "${plan.sender.label()} · Up to ${plan.perHour} runs an hour",
                enabled,
            ) {
                book.save(hook, plan.copy(enabled = it))
            }
            if (book.status?.switchedOn == false) HubWords("All webhooks are off.")
            Text(
                plan.prompt,
                edge.padding(vertical = 8.dp),
                maxLines = 4,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
            )
            FlowRow(edge, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action("Edit", "webhook-edit", enabled = enabled) { book.edit() }
                if (extended)
                    Action("Try sample", "webhook-try", enabled = enabled) {
                        book.inspect(sample = true)
                    }
                Action("New secret", "webhook-rotate", enabled = enabled) { rotate = true }
                Action("Delete", "webhook-delete", enabled = enabled, look = Look.DANGER) {
                    delete = true
                }
            }
            Address(hook)
            Group("Deliveries")
            if (hook.wrongSignatures > 0) HubWords("Wrong signatures · ${hook.wrongSignatures}")
            if (book.deliveries?.isEmpty() == true) HubWords("No deliveries yet.")
        }
        items(book.deliveries.orEmpty().sortedByDescending { it.at }, { it.id }) { delivery ->
            HorizontalDivider(edge)
            val row =
                if (extended)
                    Modifier.testTag("webhook-delivery-${delivery.id}").clickable(
                        enabled = enabled,
                        onClickLabel = "Inspect delivery",
                    ) {
                        book.inspect(delivery.id)
                    }
                else Modifier
            DeliverySummary(book, hook, delivery, enabled, now, row, open)
        }
    }
    if (enabled && rotate)
        Confirm(
            "Make a new secret? The old one stops working at once.",
            "New secret",
            { rotate = false },
        ) {
            rotate = false
            book.rotate(hook)
        }
    if (enabled && delete)
        Confirm("Delete this webhook and its deliveries?", "Delete", { delete = false }) {
            delete = false
            book.delete(hook)
        }
}

@Composable
internal fun DeliverySummary(
    book: WebhookBook,
    hook: Webhook,
    delivery: WebhookDelivery,
    enabled: Boolean,
    now: Long,
    modifier: Modifier,
    open: (String) -> Unit,
) {
    val words = rememberTimeWords()
    val received = if (now - delivery.at < 60000) "Just received" else words.dated(delivery.at)
    val color =
        when (delivery.outcome) {
            DeliveryOutcome.STARTED -> MaterialTheme.colorScheme.primary
            DeliveryOutcome.FAILED -> MaterialTheme.colorScheme.error
            DeliveryOutcome.WAITING -> MaterialTheme.colorScheme.tertiary
            else -> MaterialTheme.colorScheme.onSurfaceVariant
        }
    Column(
        modifier.fillMaxWidth().then(edge).padding(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(delivery.event ?: "Delivery", style = MaterialTheme.typography.titleMedium)
        Caption("$received · ${delivery.bytes} bytes")
        delivery.deliveryId?.let { Caption(it) }
        Text(delivery.result(), color = color, style = MaterialTheme.typography.bodyMedium)
        delivery.dueAt?.let {
            val end = java.time.Instant.ofEpochMilli(it).atZone(words.zone)
            Caption(
                "Window closes " +
                    end.format(
                        java.time.format.DateTimeFormatter.ofLocalizedDateTime(
                            java.time.format.FormatStyle.MEDIUM
                        )
                    )
            )
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            delivery.session?.let {
                Action(
                    "Open session",
                    "webhook-session-${delivery.id}",
                    look = Look.TONAL,
                ) {
                    open(it)
                }
            }
            if (delivery.kept && delivery.outcome != DeliveryOutcome.WAITING)
                Action("Start again", "webhook-again-${delivery.id}", enabled = enabled) {
                    book.again(hook, delivery)
                }
        }
    }
}

internal fun WebhookDelivery.result() =
    when (outcome) {
        DeliveryOutcome.STARTED -> "Started"
        DeliveryOutcome.FAILED -> "Could not start. $reason"
        DeliveryOutcome.FILTERED -> reason?.let { "Filtered out. $it" } ?: "Filtered out"
        DeliveryOutcome.WAITING -> "Waiting"
        DeliveryOutcome.SUPERSEDED -> "A newer update took its place."
        DeliveryOutcome.TOO_OLD -> "Too old"
        DeliveryOutcome.SEEN -> "Seen before"
        DeliveryOutcome.OVER_LIMIT -> "Over the limit"
        DeliveryOutcome.TOO_LARGE -> "Too large"
        DeliveryOutcome.OFF -> "Webhook off"
    }

@Composable
private fun Secret(made: MadeWebhook, done: () -> Unit) {
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Group(made.webhook.plan.name)
        HubWords("Copy the secret now. You won’t see it again.")
        Address(made.webhook)
        Give("Secret", "secret", made.secret)
        Action(
            "Done",
            "webhook-done",
            edge.padding(vertical = 20.dp),
            look = Look.FILLED,
            onClick = done,
        )
    }
}

@Composable
private fun Address(hook: Webhook) {
    val address = hook.address
    if (address == null) HubWords("No address yet. Check that webhooks are on.")
    else Give("Address", "address", address)
}

@Composable
private fun Give(title: String, tag: String, value: String) {
    val context = LocalContext.current
    Group(title)
    Column(edge, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            value,
            Modifier.testTag(tag),
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.bodyMedium,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Action("Copy", "$tag-copy") { context.copyText(value) }
            Action("Share", "$tag-share") { context.shareText(value) }
        }
    }
}
