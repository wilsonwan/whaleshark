package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class WebhooksTest {
    private val methods = ExportedExamples.table("methods")

    private fun <T> check(call: SessionCall<T>, index: Int = 0): List<T> {
        val examples = methods.obj(call.method.name)
        assertEquals(examples.objects("params")[index], call.params)
        return examples.objects("result").map(call.method::result)
    }

    private val hook by lazy { check(Webhooks.list()).single().single() }

    @Test
    fun readsTheSwitchAndConfirmsTheNameShownByTheHub() {
        assertEquals("webhooks", Webhooks.FEATURE)
        val (closed, open) = check(Webhooks.status())
        assertEquals("Only the hub receives webhooks.", closed.closed)
        assertEquals(open, check(Webhooks.set(true, GuestAudience.ANYONE)).first())
        val name = open.outside!!.confirm
        check(Webhooks.set(true, GuestAudience.ANYONE, name), 1)
        assertFalse(check(Webhooks.set(false, GuestAudience.HERE), 2).last().on)
        assertThrows(IllegalArgumentException::class.java) {
            Webhooks.set(true, GuestAudience.HERE, name)
        }
        val change =
            ExportedExamples.table("events").objects("directory.changed").single {
                it.objects("entities").any { entity -> entity.str("kind") == "webhooks" }
            }
        assertEquals(
            EntityData.Webhooks(1),
            readDirectoryChange(Fields(change, "")).entities.single().data,
        )
    }

    @Test
    fun sendsThePlanAndGuardsEditsWithTheVersionRead() {
        assertEquals(2L, hook.wrongSignatures)
        assertEquals(WebhookOp.entries, hook.plan.filter!!.conditions.map { it.op })
        val made = check(Webhooks.create(hook.plan)).single()
        assertEquals(hook, made.webhook)
        assertEquals("first-example", made.secret)
        assertFalse(made.toString().contains(made.secret))
        assertEquals("second-example", check(Webhooks.newSecret(hook.id)).single().secret)
        assertFalse(
            check(Webhooks.update(hook, hook.plan.copy(enabled = false))).single().plan.enabled
        )
        val cleared = Webhooks.update(hook, hook.plan.copy(filter = null, thinkingLevel = null))
        assertEquals(JsonNull, cleared.params["filter"])
        assertEquals(JsonNull, cleared.params["thinkingLevel"])
        check(Webhooks.delete(hook.id))
    }

    @Test
    fun readsEachOutcomeAndAsksToRunTheKeptDeliveryAgain() {
        val deliveries = check(Webhooks.deliveries(hook.id)).single()
        assertEquals(DeliveryOutcome.entries, deliveries.map { it.outcome })
        assertEquals("Folder missing", deliveries[1].reason)
        val started = deliveries.first()
        assertTrue(started.kept)
        assertEquals(started.session, check(Webhooks.again(hook.id, started.id)).single().session)
        val raw = methods.obj("webhooks.deliveries").objects("result").single()
        val first = raw.objects("deliveries").first()
        for (bad in
            listOf(
                first.with("outcome", "wrong-signature"),
                first.with("bytes", JsonPrimitive(65537)),
            )) {
            assertThrows(JsonReadException::class.java) {
                Webhooks.deliveries(hook.id)
                    .method
                    .result(raw.with("deliveries", JsonArray(listOf(bad))))
            }
        }
    }

    @Test
    fun checksPathsModesAndLimitsBeforeSendingOrReading() {
        assertTrue(Webhooks.validPath("issue.labels.0.name"))
        for (path in
            listOf("", "a.", ".a", "a..b", "a.01", "a[1]", "*", "a".repeat(257))) assertFalse(
            Webhooks.validPath(path)
        )
        val plan = hook.plan
        val defaults =
            WebhookPlan(
                "Build",
                plan.project,
                "Fix",
                "codex",
                PermissionMode.AUTO,
                WebhookSender.OTHER,
            )
        val params = Webhooks.create(defaults).params
        assertEquals(JsonPrimitive(false), params["enabled"])
        assertEquals(JsonPrimitive(10), params["perHour"])
        assertEquals(JsonNull, params["filter"])
        for (bad in
            listOf(
                plan.copy(mode = PermissionMode.FULL_ACCESS),
                plan.copy(project = "no-folder"),
                plan.copy(model = null),
                plan.copy(name = "x".repeat(61)),
                plan.copy(prompt = "x".repeat(8001)),
                plan.copy(perHour = 0),
                plan.copy(perHour = 61),
                plan.copy(filter = WebhookFilter(List(11) { "push" }, emptyList())),
                plan.copy(
                    filter =
                        WebhookFilter(emptyList(), List(11) { plan.filter!!.conditions.first() })
                ),
            )) assertThrows(IllegalArgumentException::class.java) { Webhooks.create(bad) }
        val list = methods.obj("webhooks.list").objects("result").single()
        val item = list.objects("webhooks").single()
        assertThrows(JsonReadException::class.java) {
            Webhooks.list()
                .method
                .result(list.with("webhooks", JsonArray(listOf(item.with("mode", "full-access")))))
        }
    }
}
