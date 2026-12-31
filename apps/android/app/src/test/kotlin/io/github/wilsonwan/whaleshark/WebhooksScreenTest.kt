package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedSchedules.Companion.id
import java.io.File
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

private const val WEBHOOK_HOST = "shelf.kite.ts.net"
private const val WEBHOOK_SECRET = "sample-only-R5RJ5mK9x0eT2v7w"
private const val REPLACEMENT_SECRET = "sample-only-new-7E3g2h9wR4tV"
private val first = "Qb9xN5rVt2kM8eL6zT14Hw"
private val address = "https://$WEBHOOK_HOST:8443/hook/$first"

class WebhooksScreenTest : ShellFixture() {
    private var on = true
    private var to = "here"
    private var confirmed = false
    private var git = true
    private var hooks =
        listOf(hook(first, "Review new issues"), hook(id("builds"), "Check failed builds", false))

    private fun hook(key: String, name: String, enabled: Boolean = true) = buildJsonObject {
        put("id", key)
        put("name", name)
        put("enabled", enabled)
        put("project", "p")
        put("agent", "fake")
        put("model", JsonNull)
        put("thinkingLevel", JsonNull)
        put("mode", "ask")
        put("sender", if (enabled) "github" else "other")
        put("filter", JsonNull)
        put("prompt", "Read the issue and suggest a fix with a test.")
        put("perHour", 10)
        put("createdAt", 1)
        put("updatedAt", 2)
        put("address", address)
        put("wrongSignatures", 2)
    }

    private fun status(notice: String? = null) = buildJsonObject {
        val waiting = hooks.none { it.getValue("enabled").jsonPrimitive.boolean }
        put("on", on && !waiting && (to == "here" || confirmed))
        putJsonObject("outside") {
            if (notice != null) put("text", notice)
            put("to", to)
            put("signedIn", to != "here")
            putJsonArray("notes") {}
            when {
                !on -> put("is", "off")
                waiting -> put("is", "ready")
                to == "here" -> put("is", "off")
                confirmed -> {
                    put("is", "on")
                    put("name", WEBHOOK_HOST)
                }
                else -> {
                    put("is", "step")
                    put("confirm", WEBHOOK_HOST)
                }
            }
        }
    }

    private fun delivery(outcome: DeliveryOutcome) = buildJsonObject {
        put("id", id(outcome.wire))
        put("outcome", outcome.wire)
        put("event", "issues")
        put("bytes", 1288)
        put("deliveryId", "issue-1${8 - outcome.ordinal}")
        put("at", 1797000000000L - outcome.ordinal * 60000)
        put("kept", outcome != DeliveryOutcome.TOO_LARGE)
        if (outcome == DeliveryOutcome.WAITING) put("dueAt", 1797000100000L)
        if (outcome == DeliveryOutcome.SUPERSEDED) put("replacedBy", id("waiting"))
        if (outcome == DeliveryOutcome.STARTED) put("session", "s1")
        if (outcome == DeliveryOutcome.FAILED) put("reason", "Folder missing")
    }

    private fun made(secret: String) = buildJsonObject {
        put("webhook", hooks.first())
        put("secret", secret)
    }

    private suspend fun TestScope.open(
        hub: Boolean = true,
        old: Boolean = false,
        extended: Boolean = false,
    ): FakeMachine {
        val fake = shelfMachine(Hub.FEATURE)
        fake.automations()
        if (!old) fake.features += Webhooks.FEATURE
        if (extended) fake.features += Webhooks.DELIVERIES
        if (git) fake.bases["p"] = PlaceSheetTest.bases(byDefault = false)
        fake.answers("webhooks.status") { status() }
        fake.answers("webhooks.list") { buildJsonObject { put("webhooks", JsonArray(hooks)) } }
        fake.answers("webhooks.set") {
            on = it.getValue("on").jsonPrimitive.boolean
            to = it.getValue("to").jsonPrimitive.content
            confirmed = "name" in it
            status()
        }
        fake.answers("webhooks.create") {
            hooks = listOf(JsonObject(hook(first, "New") + it))
            made(WEBHOOK_SECRET)
        }
        fake.answers("webhooks.update") {
            val changed = JsonObject(hooks.first() + (it - "ifUpdatedAt"))
            hooks = listOf(changed) + hooks.drop(1)
            buildJsonObject { put("webhook", changed) }
        }
        fake.answers("webhooks.newSecret") { made(REPLACEMENT_SECRET) }
        fake.answers("webhooks.delete") {
            hooks = hooks.drop(1)
            JsonObject(emptyMap())
        }
        fake.answers("webhooks.deliveries") {
            buildJsonObject {
                put(
                    "deliveries",
                    JsonArray(
                        DeliveryOutcome.entries
                            .takeWhile { extended || it != DeliveryOutcome.WAITING }
                            .map(::delivery)
                    ),
                )
            }
        }
        fake.answers("webhooks.again") {
            buildJsonObject {
                putJsonObject("delivery") {
                    for ((key, value) in delivery(DeliveryOutcome.STARTED)) put(key, value)
                    put("id", id("replay"))
                    put("session", "s2")
                    put("at", 1797000060000L)
                }
            }
        }
        openList(fake)
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shell.machines.value?.single()?.serverId == SHELF_SERVER
        }
        if (hub) compose.runOnIdle { app.hub.choice.choose(SHELF_SERVER) }
        flush()
        tap("place-AUTOMATIONS")
        flush()
        press("webhooks")
        return fake
    }

    private fun TestScope.press(name: String) {
        tag(name).reach().performClick()
        repeat(3) { flush() }
    }

    private fun type(name: String, value: String) = tag(name).reach().performTextReplacement(value)

    @Test
    fun onlyTheHubReceives() = runTest {
        val fake = open(hub = false)
        tag("webhook-unavailable").assertTextContains("Only the hub", substring = true)
        assertTrue(fake.params("webhooks.status").isEmpty())
    }

    @Test
    fun anOldServerGetsNoCalls() = runTest {
        val fake = open(old = true)
        tag("webhook-unavailable").assertTextContains("too old", substring = true)
        assertTrue(fake.params("webhooks.status").isEmpty())
    }

    @Test
    fun signOutAllowsLocalReceiving() = runTest {
        val fake = open()
        val text = "Webhooks stopped because this device left Tailscale."
        for (legacy in listOf(true, false)) {
            press("back")
            on = false
            fake.answers("webhooks.status") {
                when {
                    on -> status()
                    legacy ->
                        buildJsonObject {
                            put("on", false)
                            put("closed", text)
                        }
                    else -> status(text)
                }
            }
            press("webhooks")
            compose.onNodeWithText(text).assertExists()
            tag("webhooks-on").assertIsOff().assertIsEnabled()
            press("webhooks-on")
            assertEquals(JsonPrimitive("here"), fake.params("webhooks.set").last()["to"])
            tag("webhooks-on").assertIsOn()
            compose.onNodeWithText(text).assertDoesNotExist()
        }
    }

    @Test
    fun switchingAndConfirmingTheNameUseOnlyWebhooks() = runTest {
        val fake = open()
        press("webhooks-on")
        tag("webhooks-on").assertIsOff()
        press("webhooks-on")
        press("guests-to-anyone")
        assertEquals(2, fake.params("webhooks.set").size)
        press("guests-go-on")
        tag("webhooks-on").assertIsOn()
        tag("guests-name").assertTextEquals(WEBHOOK_HOST)
        assertNull(fake.params("webhooks.set").last()["name"])
        press("guests-use-name")
        assertEquals(JsonPrimitive(WEBHOOK_HOST), fake.params("webhooks.set").last()["name"])
        press("guests-to-network")
        assertEquals(JsonPrimitive("network"), fake.params("webhooks.set").last()["to"])
        assertTrue(fake.params("guests.outside").isEmpty())
        press("webhook-$first")
        press("webhook-on")
        tag("webhook-on").assertIsOff()
        tag("webhook-try").assertDoesNotExist()
        assertEquals(JsonPrimitive(false), fake.params("webhooks.update").single()["enabled"])
        fake.drop()
        flush()
        tag("webhook-offline").assertExists()
        tag("webhook-on").assertIsNotEnabled()
        tag("webhook-edit").assertIsNotEnabled()
        press("back")
        tag("webhooks-on").assertIsNotEnabled()
        tag("webhook-new").assertIsNotEnabled()
    }

    @Test
    fun aDirectoryRevisionRefreshesTheListStatusAndOpenHistory() = runTest {
        val fake = open()
        press("webhook-$first")
        val reads = fake.params("webhooks.deliveries").size
        on = false
        hooks = listOf(hook(first, "Updated elsewhere", false))
        fake.change(
            buildJsonObject {
                put("kind", "webhooks")
                put("id", "machine")
                putJsonObject("data") { put("revision", 1) }
            }
        )
        repeat(4) { flush() }
        compose.onNodeWithText("All webhooks are off.").assertExists()
        tag("webhook-on").assertIsOff()
        assertTrue(fake.params("webhooks.deliveries").size > reads)
    }

    @Test
    fun deliveriesShowTheirOutcomesAndOnlyKeptOnesCanRunAgain() = runTest {
        val fake = open()
        press("webhook-$first")
        fake.change(FakeMachine.session("s2"))
        fun find(value: String) = tag("webhook-page").performScrollToNode(hasText(value))
        for (word in
            listOf(
                "Could not start. Folder missing",
                "Filtered out",
                "Too old",
                "Seen before",
                "Over the limit",
                "Too large",
                "Webhook off",
            )) find(word)
        find("Too large")
        tag("webhook-again-${id("too-large")}").assertDoesNotExist()
        find("Filtered out")
        val refresh = fake.hold("webhooks.deliveries")
        press("webhook-again-${id("filtered")}")
        assertEquals(
            JsonPrimitive(id("filtered")),
            fake.params("webhooks.again").single()["delivery"],
        )
        val replay = "webhook-session-${id("replay")}"
        tag("webhook-page").performScrollToNode(hasTestTag(replay))
        press(replay)
        refresh.complete(Unit)
        assertEquals(
            "s2",
            compose.runOnIdle { shell.machines.value!!.single().sessions!!.selected.value },
        )
    }

    @Test
    fun turningThePhoneKeepsTheDraftAndTheOneTimeSecret() = runTest {
        val fake = open()
        press("webhook-new")
        type("webhook-name", "Watch")
        type("webhook-prompt", "Review this issue")
        compose.activityRule.scenario.recreate()
        repeat(3) { flush() }
        tag("webhook-prompt").assertTextContains("Review this issue")
        press("webhook-save")
        tag("secret").assertTextEquals(WEBHOOK_SECRET)
        compose.activityRule.scenario.recreate()
        repeat(3) { flush() }
        tag("secret").assertTextEquals(WEBHOOK_SECRET)
        assertEquals(1, fake.params("webhooks.create").size)
        press("webhook-done")
        press("webhook-rotate")
        press("confirm")
        tag("secret").assertTextEquals(REPLACEMENT_SECRET)
    }

    @Test
    fun promptsAndEventsCountAnEmojiOnce() = runTest {
        val fake = open()
        press("webhook-new")
        type("webhook-name", "Review")
        val prompt = "a".repeat(7999) + "🐳"
        val event = "b".repeat(255) + "🐳"
        type("webhook-prompt", prompt)
        press("add-event")
        type("event-0", event)
        press("webhook-save")
        val sent = fake.params("webhooks.create").single()
        assertEquals(JsonPrimitive(prompt), sent["prompt"])
        assertEquals(
            JsonPrimitive(event),
            sent.getValue("filter").jsonObject.getValue("events").jsonArray.single(),
        )
    }

    @Test
    fun aFailedFolderCheckCanBeRetriedWithoutLosingTheEdit() = runTest {
        val fake = open()
        press("webhook-$first")
        fake.failNext("worktrees.bases", "timed_out", "Folder check timed out.")
        press("webhook-edit")
        tag("webhook-group").assertDoesNotExist()
        type("webhook-name", "Retry")
        press("webhook-save")
        tag("webhook-invalid").assertTextEquals("Folder check timed out.")
        press("webhook-retry")
        press("webhook-save")
        assertEquals(JsonPrimitive("Retry"), fake.params("webhooks.update").single()["name"])
    }

    @Test
    fun aFolderWithoutGitCannotBeSaved() = runTest {
        git = false
        val fake = open()
        press("webhook-$first")
        press("webhook-edit")
        type("webhook-name", "Try another folder")
        press("webhook-save")
        tag("webhook-invalid").assertTextContains("Git repository", substring = true)
        assertTrue(fake.params("webhooks.update").isEmpty())
    }

    @Test
    fun theListStopsAtTwenty() = runTest {
        hooks = List(Webhooks.MAX_WEBHOOKS) { hook(id("hook$it"), "Check $it") }
        open()
        tag("webhook-new").assertDoesNotExist()
        compose.onNodeWithText("You can have up to 20 webhooks.").assertExists()
    }

    @Test
    fun aConflictKeepsTheEditAndNeverOverwritesTheNewVersion() = runTest {
        val fake = open()
        press("webhook-$first")
        press("webhook-edit")
        type("webhook-name", "My edit")
        fake.failNext("webhooks.update", "conflict", "The webhook changed.")
        press("webhook-save")
        tag("webhook-error").assertTextEquals("The webhook changed.")
        tag("webhook-name").assertTextContains("My edit")
        assertEquals(1, fake.params("webhooks.update").size)
    }

    @Test
    fun aFullFilterCanBeShortenedAndAnExistsConditionNeedsNoText() = runTest {
        val filter = buildJsonObject {
            putJsonArray("events") { repeat(10) { add("event$it") } }
            putJsonArray("conditions") {
                repeat(10) {
                    addJsonObject {
                        put("path", "changes.$it")
                        put("op", "exists")
                        put("text", "")
                    }
                }
            }
        }
        hooks = listOf(JsonObject(hooks.first() + ("filter" to filter)))
        val fake = open()
        press("webhook-$first")
        press("webhook-edit")
        tag("add-event").assertDoesNotExist()
        tag("add-condition").assertDoesNotExist()
        tag("text-0").assertDoesNotExist()
        press("remove-event-0")
        press("remove-condition-0")
        tag("add-event").assertExists()
        tag("add-condition").assertExists()
        press("webhook-save")
        val changed = fake.params("webhooks.update").single().getValue("filter").jsonObject
        for (key in filter.keys) assertEquals(
            filter.getValue(key).jsonArray.drop(1),
            changed.getValue(key).jsonArray,
        )
    }

    @Test
    fun makingOneChecksTheFieldsAndOnlyShowsTheSecretOnce() = runTest {
        hooks = emptyList()
        val fake = open()
        tag("webhooks-on").assertIsOn()
        tag("guests-to-here").assertIsSelected()
        tag("webhook-warning").assertTextContains("mislead", substring = true)
        press("webhook-new")
        press("webhook-save")
        tag("webhook-invalid").assertExists()
        type("webhook-name", "Builds")
        type("webhook-prompt", "Check {{job.name}}")
        press("sender-other")
        press("automation-permissions")
        tag("automation-mode-default").assertDoesNotExist()
        tag("automation-mode-full-access").assertDoesNotExist()
        press("automation-mode-auto")
        press("automation-where")
        tag("automation-continue").assertDoesNotExist()
        press("automation-in-p")
        press("add-event")
        type("event-0", "build")
        press("add-condition")
        type("path-0", "job..name")
        press("webhook-save")
        tag("webhook-invalid").assertTextContains("path", substring = true)
        type("path-0", "job.name")
        press("op-0-contains")
        type("text-0", "test")
        type("webhook-limit", "61")
        press("webhook-save")
        assertTrue(fake.params("webhooks.create").isEmpty())
        type("webhook-limit", "10")
        press("webhook-save")
        val sent = fake.params("webhooks.create").single()
        assertEquals(JsonPrimitive(false), sent["enabled"])
        assertEquals(JsonPrimitive("other"), sent["sender"])
        assertEquals(JsonPrimitive("auto"), sent["mode"])
        val filter = sent.getValue("filter").jsonObject
        assertEquals(JsonPrimitive("build"), filter.getValue("events").jsonArray.single())
        assertEquals(
            JsonPrimitive("contains"),
            filter.getValue("conditions").jsonArray.single().jsonObject["op"],
        )
        for ((key, value) in mapOf("secret" to WEBHOOK_SECRET, "address" to address)) {
            press("$key-copy")
            assertEquals(
                value,
                app.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text,
            )
            press("$key-share")
            val chooser = shadowOf(app).nextStartedActivity
            val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            assertEquals(value, send?.getStringExtra(Intent.EXTRA_TEXT))
        }
        press("webhook-done")
        tag("secret").assertDoesNotExist()
        press("webhook-edit")
        type("webhook-name", "Build failures")
        press("webhook-save")
        val edit = fake.params("webhooks.update").single()
        assertEquals(setOf("id", "ifUpdatedAt", "name"), edit.keys)
        assertEquals(JsonPrimitive(2), edit["ifUpdatedAt"])
        press("webhook-delete")
        press("confirm")
        tag("webhook-warning").assertExists()
    }

    @Test
    fun groupAndPreviewThenClearTheGroupWithoutChangingThePrompt() = runTest {
        hooks = emptyList()
        val fake = open(extended = true)
        fake.answers("webhooks.preview") {
            buildJsonObject {
                put("matches", true)
                put("reason", JsonNull)
                put("group", "42")
                put("prompt", "Review issue 42")
            }
        }
        press("webhook-new")
        type("webhook-name", "Issues")
        type("webhook-prompt", "Review {{issue.id}}")
        tag("webhook-wait").reach().assertTextContains("120")
        type("webhook-group", "issue..id")
        press("webhook-save")
        tag("webhook-invalid").assertTextContains("path", substring = true)
        type("webhook-group", "issue.id")
        type("webhook-wait", "9")
        press("webhook-save")
        tag("webhook-invalid").assertTextContains("seconds", substring = true)
        type("webhook-wait", "10")
        press("webhook-save")
        val group = fake.params("webhooks.create").single().getValue("coalesce").jsonObject
        assertEquals(JsonPrimitive(10), group["seconds"])
        assertEquals(JsonPrimitive("issue.id"), group["path"])
        press("webhook-done")
        press("webhook-try")
        type("sample-body", "{")
        press("sample-preview")
        tag("sample-invalid").assertExists()
        assertTrue(fake.params("webhooks.preview").isEmpty())
        type("sample-body", """{"issue":{"id":42}}""")
        type("sample-event", "issues")
        press("sample-preview")
        assertEquals(JsonPrimitive("issues"), fake.params("webhooks.preview").single()["event"])
        compose.onNodeWithText("Would wait", substring = true).assertExists()
        compose.onNodeWithText("Review issue 42").assertExists()
        systemBack()
        flush()
        press("webhook-edit")
        type("webhook-group", "")
        press("webhook-save")
        val edit = fake.params("webhooks.update").single()
        assertEquals(JsonNull, edit["coalesce"])
        assertFalse("prompt" in edit)
    }

    @Test
    fun opensOnlyTheChosenReceiptAndRefreshesTheSentMessageWhenWorkStarts() = runTest {
        val fake = open(extended = true)
        val filtered =
            JsonObject(
                delivery(DeliveryOutcome.FILTERED) +
                    ("reason" to JsonPrimitive("Expected action opened"))
            )
        var latest = delivery(DeliveryOutcome.WAITING)
        fake.answers("webhooks.deliveries") {
            buildJsonObject { put("deliveries", JsonArray(listOf(latest, filtered))) }
        }
        fake.answers("webhooks.delivery") {
            val chosen = if (it["delivery"] == filtered["id"]) filtered else latest
            buildJsonObject {
                put("delivery", chosen)
                putJsonObject("headers") { put("x-github-event", "issues") }
                put("body", "<b>outside</b>")
                if ("session" in chosen) put("prompt", "Exact sent message")
                else put("prompt", JsonNull)
            }
        }
        press("webhook-$first")
        assertTrue(fake.params("webhooks.delivery").isEmpty())
        fun scrollTo(key: String) = tag("webhook-page").performScrollToNode(hasTestTag(key))
        val skipped = "webhook-delivery-${id("filtered")}"
        scrollTo(skipped)
        press(skipped)
        compose.onNodeWithText("Expected action opened", substring = true).assertExists()
        compose.onNodeWithText("No session started.").assertExists()
        compose.onNodeWithText("<b>outside</b>").assertExists()
        systemBack()
        flush()
        val waiting = "webhook-delivery-${id("waiting")}"
        scrollTo(waiting)
        press(waiting)
        compose.onNodeWithText("Work has not started yet.").assertExists()
        val replay = "webhook-again-${id("waiting")}"
        tag(replay).assertDoesNotExist()
        latest =
            JsonObject(delivery(DeliveryOutcome.STARTED) + ("id" to JsonPrimitive(id("waiting"))))
        fake.change(
            buildJsonObject {
                put("kind", "webhooks")
                put("id", "machine")
                putJsonObject("data") { put("revision", 1) }
            }
        )
        repeat(5) { flush() }
        compose.onNodeWithText("Exact sent message").assertExists()
        systemBack()
        flush()
        scrollTo(replay)
        press(replay)
        assertEquals(
            JsonPrimitive(id("waiting")),
            fake.params("webhooks.again").single()["delivery"],
        )
    }

    private suspend fun TestScope.pictures(theme: String) {
        fun draw(screen: String) {
            compose.waitForIdle()
            val pixels = compose.onRoot().captureToImage().asAndroidBitmap()
            val folder = File("../../../proof").apply { mkdirs() }
            File(folder, "$screen-$theme.png").outputStream().use {
                assertTrue(pixels.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        }
        confirmed = true
        to = "anyone"
        val fake = open()
        tag("webhook-$first").assertIsDisplayed()
        draw("list")
        press("webhook-$first")
        tag("webhook-page").assertIsDisplayed()
        draw("webhook")
        press("webhook-edit")
        tag("webhook-name").assertIsDisplayed()
        draw("form")
        press("back")
        press("webhook-rotate")
        assertTrue(fake.params("webhooks.newSecret").isEmpty())
        press("confirm")
        tag("secret").assertTextEquals(REPLACEMENT_SECRET)
        draw("secret")
        systemBack()
        flush()
        tag("secret").assertDoesNotExist()
    }

    @Test
    @Config(
        qualifiers = "w412dp-h916dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun light() = runTest { pictures("light") }

    @Test
    @Config(
        qualifiers = "w412dp-h916dp-night-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun dark() = runTest { pictures("dark") }
}
