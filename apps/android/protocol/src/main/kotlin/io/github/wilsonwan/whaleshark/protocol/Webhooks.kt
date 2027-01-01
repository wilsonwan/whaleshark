package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

enum class WebhookSender(val wire: String) {
    GITHUB("github"),
    OTHER("other"),
}

enum class WebhookOp(val wire: String) {
    IS("is"),
    IS_NOT("is-not"),
    CONTAINS("contains"),
    EXISTS("exists"),
}

data class WebhookCondition(val path: String, val op: WebhookOp, val text: String)

data class WebhookFilter(val events: List<String>, val conditions: List<WebhookCondition>)

data class WebhookGroup(val path: String, val seconds: Int = 120)

data class WebhookPlan(
    val name: String,
    val project: String,
    val prompt: String,
    val agent: String,
    val mode: PermissionMode,
    val sender: WebhookSender,
    val enabled: Boolean = false,
    val model: String? = null,
    val thinkingLevel: String? = null,
    val filter: WebhookFilter? = null,
    val perHour: Int = Webhooks.DEFAULT_RUNS,
    val coalesce: WebhookGroup? = null,
)

data class Webhook(
    val id: String,
    val plan: WebhookPlan,
    val createdAt: Long,
    val updatedAt: Long,
    val address: String?,
    val wrongSignatures: Long,
)

class MadeWebhook(val webhook: Webhook, val secret: String)

data class WebhookStatus(val on: Boolean, val closed: String?, val outside: GuestsOutside?)

enum class DeliveryOutcome(val wire: String) {
    STARTED("started"),
    FAILED("failed"),
    FILTERED("filtered"),
    TOO_OLD("too-old"),
    SEEN("seen"),
    OVER_LIMIT("over-limit"),
    TOO_LARGE("too-large"),
    OFF("off"),
    WAITING("waiting"),
    SUPERSEDED("superseded"),
}

data class WebhookDelivery(
    val id: String,
    val at: Long,
    val deliveryId: String?,
    val event: String?,
    val bytes: Long,
    val kept: Boolean,
    val outcome: DeliveryOutcome,
    val session: String?,
    val reason: String?,
    val dueAt: Long? = null,
    val replacedBy: String? = null,
)

data class WebhookDetail(
    val delivery: WebhookDelivery,
    val headers: Map<String, String>?,
    val body: String?,
    val prompt: String?,
)

data class WebhookPreview(
    val matches: Boolean,
    val reason: String?,
    val group: String?,
    val prompt: String?,
)

object Webhooks {
    const val FEATURE = "webhooks"
    const val DELIVERIES = "webhook-deliveries"
    const val MAX_BODY_BYTES = 256 * 1024
    private val headers =
        setOf(
            "x-github-event",
            "x-github-delivery",
            "x-webhook-event",
            "x-webhook-id",
            "x-webhook-timestamp",
        )
    const val MAX_WEBHOOKS = 20
    const val MAX_NAME = 60
    const val MAX_PROMPT = 8000
    const val MAX_EVENTS = 10
    const val MAX_CONDITIONS = 10
    const val MAX_RUNS = 60
    const val DEFAULT_RUNS = 10
    const val MAX_DELIVERIES = 100
    const val MAX_KEPT_BYTES = 64 * 1024
    const val DAYS = 30
    private val part = Regex("[A-Za-z_][A-Za-z0-9_-]*|0|[1-9][0-9]*")

    fun validPath(path: String) = path.length in 1..256 && path.split('.').all(part::matches)

    private fun Fields.id() = matching("id", randomId)

    private fun readStatus(f: Fields) =
        WebhookStatus(
            f.boolean("on"),
            f.optional("closed") { v, p -> readText(v, p, 300) },
            f.optional("outside") { _, _ -> Guests.readOutside(f.fields("outside")) },
        )

    private fun readFilter(f: Fields): WebhookFilter {
        val events = f.array("events")
        if (events.size > MAX_EVENTS) invalid(f.at("events"), "too many events")
        return WebhookFilter(
            events.map { readText(it, f.at("events"), 256) },
            f.list("conditions", max = MAX_CONDITIONS) {
                val path = it.string("path")
                if (!validPath(path)) invalid(it.at("path"), "invalid path")
                val op = it.string("op")
                val text = it.string("text")
                if (text.length > 1024) invalid(it.at("text"), "too long")
                WebhookCondition(
                    path,
                    WebhookOp.entries.find { value -> value.wire == op }
                        ?: invalid(it.at("op"), "unknown operator"),
                    text,
                )
            },
        )
    }

    private fun readPlan(f: Fields): WebhookPlan {
        val mode = f.string("mode")
        val sender = f.string("sender")
        val runs = f.count("perHour")
        if (runs !in 1..MAX_RUNS) invalid(f.at("perHour"), "invalid hourly limit")
        val model = f.orNull("model", ::readModelId)
        val level = f.orNull("thinkingLevel", ::readLevelId)
        if (!validChoice(model, level)) invalid(f.at("model"), "invalid model choice")
        val project = f.text("project", Limits.MAX_ENTITY_ID_LENGTH)
        if (project == "no-folder") invalid(f.at("project"), "expected a folder")
        val prompt = f.text("prompt", MAX_PROMPT)
        if (prompt.isBlank()) invalid(f.at("prompt"), "blank prompt")
        return WebhookPlan(
            f.plainName("name", MAX_NAME),
            project,
            prompt,
            f.matching("agent", agentId, Limits.MAX_AGENT_ID_LENGTH),
            PermissionMode.entries.find { it.wire == mode && it != PermissionMode.FULL_ACCESS }
                ?: invalid(f.at("mode"), "invalid webhook mode"),
            WebhookSender.entries.find { it.wire == sender }
                ?: invalid(f.at("sender"), "unknown sender"),
            f.boolean("enabled"),
            model,
            level,
            f.orNull("filter") { _, _ -> readFilter(f.fields("filter")) },
            runs.toInt(),
            f.nullable("coalesce") { _, _ ->
                val group = f.fields("coalesce")
                val path = group.string("path")
                val seconds = group.count("seconds")
                if (!validPath(path)) invalid(group.at("path"), "invalid path")
                if (seconds !in 10..3600) invalid(group.at("seconds"), "invalid wait")
                WebhookGroup(path, seconds.toInt())
            },
        )
    }

    private fun readHook(f: Fields) =
        Webhook(
            f.id(),
            readPlan(f),
            f.count("createdAt"),
            f.count("updatedAt"),
            f.orNull("address") { v, p -> readText(v, p, 500) },
            f.count("wrongSignatures"),
        )

    private fun readMade(f: Fields) =
        MadeWebhook(readHook(f.fields("webhook")), f.text("secret", 256))

    private fun readDelivery(f: Fields): WebhookDelivery {
        val word = f.string("outcome")
        val outcome =
            DeliveryOutcome.entries.find { it.wire == word }
                ?: invalid(f.at("outcome"), "unknown outcome")
        f.presentIf("session", outcome == DeliveryOutcome.STARTED)
        if (outcome != DeliveryOutcome.FILTERED)
            f.presentIf("reason", outcome == DeliveryOutcome.FAILED)
        f.presentIf("dueAt", outcome == DeliveryOutcome.WAITING)
        f.presentIf("replacedBy", outcome == DeliveryOutcome.SUPERSEDED)
        val bytes = f.count("bytes")
        val kept = f.boolean("kept")
        if (kept && (bytes > MAX_KEPT_BYTES || outcome == DeliveryOutcome.TOO_LARGE))
            invalid(f.at("bytes"), "too large to keep")
        return WebhookDelivery(
            f.id(),
            f.count("at"),
            f.orNull("deliveryId") { v, p -> readText(v, p, 256) },
            f.orNull("event") { v, p -> readText(v, p, 256) },
            bytes,
            kept,
            outcome,
            f.optional("session") { v, p -> readText(v, p, Limits.MAX_ENTITY_ID_LENGTH) },
            f.optional("reason") { v, p ->
                readText(v, p, if (outcome == DeliveryOutcome.FILTERED) 3000 else 500)
            },
            f.optional("dueAt") { _, _ -> f.count("dueAt") },
            f.optional("replacedBy") { _, _ -> f.matching("replacedBy", randomId) },
        )
    }

    private fun planJson(plan: WebhookPlan) = buildJsonObject {
        put("name", plan.name)
        put("project", plan.project)
        put("prompt", plan.prompt)
        put("agent", plan.agent)
        put("mode", plan.mode.wire)
        put("sender", plan.sender.wire)
        put("enabled", plan.enabled)
        put("model", plan.model)
        put("thinkingLevel", plan.thinkingLevel)
        put("perHour", plan.perHour)
        plan.coalesce?.let {
            putJsonObject("coalesce") {
                put("path", it.path)
                put("seconds", it.seconds)
            }
        }
        val filter = plan.filter
        if (filter == null) put("filter", JsonNull)
        else
            putJsonObject("filter") {
                putJsonArray("events") { filter.events.forEach { add(it) } }
                putJsonArray("conditions") {
                    filter.conditions.forEach {
                        addJsonObject {
                            put("path", it.path)
                            put("op", it.op.wire)
                            put("text", it.text)
                        }
                    }
                }
            }
    }
        .also {
            try {
                readPlan(Fields(it, "params"))
            } catch (e: JsonReadException) {
                throw IllegalArgumentException(e)
            }
        }

    private fun <T> call(
        name: String,
        read: (Fields) -> T,
        params: JsonObjectBuilder.() -> Unit = {},
    ) = SessionCall(SessionMethod("webhooks.$name", read), buildJsonObject(params))

    private fun JsonObjectBuilder.key(id: String) {
        require(randomId.matches(id))
        put("id", id)
    }

    fun status() = call("status", ::readStatus)

    fun set(on: Boolean, to: GuestAudience, name: String? = null) =
        call("set", ::readStatus) {
            put("on", on)
            put("to", to.wire)
            if (name != null) {
                require(
                    on &&
                        to != GuestAudience.HERE &&
                        name.length <= 253 &&
                        Guests.publicName.matches(name)
                )
                put("name", name)
            }
        }

    fun list() = call("list", { it.list("webhooks", max = MAX_WEBHOOKS, read = ::readHook) })

    fun create(plan: WebhookPlan) =
        SessionCall(SessionMethod("webhooks.create", ::readMade), planJson(plan))

    fun update(hook: Webhook, plan: WebhookPlan) =
        call("update", { readHook(it.fields("webhook")) }) {
            key(hook.id)
            put("ifUpdatedAt", hook.updatedAt)
            val old = planJson(hook.plan)
            require(plan != hook.plan)
            if (hook.plan.coalesce != null && plan.coalesce == null) put("coalesce", JsonNull)
            for ((key, value) in planJson(plan)) {
                if (
                    old[key] != value ||
                        (key == "model" && plan.thinkingLevel != hook.plan.thinkingLevel)
                )
                    put(key, value)
            }
        }

    fun delete(id: String) = call("delete", { Unit }) { key(id) }

    fun newSecret(id: String) = call("newSecret", ::readMade) { key(id) }

    fun deliveries(id: String) =
        call("deliveries", { it.list("deliveries", max = MAX_DELIVERIES, read = ::readDelivery) }) {
            key(id)
        }

    private fun Fields.message() =
        orNull("prompt") { v, p -> readText(v, p, MAX_PROMPT + 32768 + 256) }

    fun delivery(id: String, delivery: String) =
        call(
            "delivery",
            { f ->
                WebhookDetail(
                    readDelivery(f.fields("delivery")),
                    f.orNull("headers") { _, path ->
                        f.obj("headers").mapValues { (name, value) ->
                            if (name !in headers) invalid(path, "unknown header")
                            readString(value, path).also {
                                if (it.length > 16384) invalid(path, "header too long")
                            }
                        }
                    },
                    f.orNull("body") { v, p ->
                        readString(v, p).also {
                            if (it.encodeToByteArray().size > MAX_KEPT_BYTES)
                                invalid(p, "body too large")
                        }
                    },
                    f.message(),
                )
            },
        ) {
            key(id)
            require(randomId.matches(delivery))
            put("delivery", delivery)
        }

    fun preview(id: String, event: String?, body: String) =
        call(
            "preview",
            { f ->
                WebhookPreview(
                    f.boolean("matches"),
                    f.orNull("reason") { v, p -> readText(v, p, 3000) },
                    f.orNull("group") { v, p -> readText(v, p, MAX_BODY_BYTES) },
                    f.message(),
                )
            },
        ) {
            key(id)
            require(event == null || event.codePointCount(0, event.length) in 1..256)
            require(body.encodeToByteArray().size <= MAX_BODY_BYTES)
            put("event", event)
            put("body", body)
        }

    fun again(id: String, delivery: String) =
        call("again", { readDelivery(it.fields("delivery")) }) {
            key(id)
            require(randomId.matches(delivery))
            put("delivery", delivery)
        }
}
