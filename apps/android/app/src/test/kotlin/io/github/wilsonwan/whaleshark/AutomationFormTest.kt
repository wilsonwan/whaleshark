package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedSchedules
import io.github.wilsonwan.whaleshark.theme.automationTemplates
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AutomationFormTest : ShellFixture() {
    private fun id(name: String) = ScriptedSchedules.id(name)

    private fun TestScope.settle() = repeat(4) { flush() }

    private fun press(name: String) {
        tag(name).performScrollTo().performClick()
        compose.waitForIdle()
    }

    private fun type(name: String, text: String) =
        tag(name).performScrollTo().performTextReplacement(text)

    private suspend fun TestScope.open(prepare: FakeMachine.() -> Unit = {}): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.project("q"),
                    FakeMachine.session("s"),
                ),
            )
        fake.automations(
            fake.schedules.add("report", "Nightly report", script = "exit 1"),
            fake.schedules.add("off", "Old check", enabled = false),
        )
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        tap("place-AUTOMATIONS")
        settle()
        return fake
    }

    private fun TestScope.edit(name: String) {
        tap("automation-${id(name)}")
        settle()
        tap("automation-edit")
        settle()
    }

    private val forms
        get() = compose.runOnIdle { app.drafts.automations }

    @Test
    fun editingTheMessageKeepsTheNextHourlyRun() = runTest {
        val now = System.currentTimeMillis()
        val due = now + 10 * 60_000
        val hourly = buildJsonObject {
            put("kind", "every")
            put("minutes", 60)
        }
        open { automations(schedules.add("hourly", nextDueAt = due, time = hourly)) }
        edit("hourly")
        type("automation-message", "Count the open issues")
        fun expected(hours24: Boolean) =
            hasText("Next: ${TimeWords(ZoneId.systemDefault(), hours24).next(due, now)}")
        tag("automation-next").assert(expected(true) or expected(false))
        press("automation-repeats")
        tap("automation-every-30")
        tag("automation-next").assertExists().assert(!(expected(true) or expected(false)))
    }

    @Test
    fun aBlankOneSaysWhatIsMissingAndIsSaved() = runTest {
        val fake = open()
        tap("automation-new")
        press("automation-blank")
        settle()
        tap("automation-save")
        tag("automation-problem").assertTextEquals("Enter a message.")
        type("automation-message", "Count the open issues")
        press("automation-repeats")
        tap("automation-every-15")
        tag("automation-day-sun").assertDoesNotExist()
        press("automation-repeats")
        tap("automation-daily")
        press("automation-day-sun")
        tag("automation-next").assertExists()
        press("automation-permissions")
        tap("automation-mode-auto")
        settle()
        tap("automation-save")
        settle()
        val sent = fake.params("schedules.create").single()
        assertEquals("Count the open issues", sent.getValue("name").jsonPrimitive.content)
        assertEquals("Count the open issues", sent.getValue("prompt").jsonPrimitive.content)
        assertEquals(JsonPrimitive(true), sent["enabled"])
        assertEquals(
            listOf("mon", "tue", "wed", "thu", "fri", "sat"),
            sent
                .getValue("trigger")
                .jsonObject
                .getValue("time")
                .jsonObject
                .getValue("days")
                .jsonArray
                .map {
                    it.jsonPrimitive.content
                },
        )
        val target = sent.getValue("target").jsonObject
        assertEquals("p", target.getValue("project").jsonPrimitive.content)
        assertEquals("fake", target.getValue("agent").jsonPrimitive.content)
        assertEquals("auto", target.getValue("mode").jsonPrimitive.content)
        assertNull(target["worktree"])
        tag("automation-form").assertDoesNotExist()
        tag("automation-page").assertExists()
        tag("automation-prompt").assertTextEquals("Count the open issues")
        assertNull(forms.fresh)
    }

    @Test
    fun aSentenceSetsTheDaysAndTheTimeAndSaysSo() = runTest {
        val fake = open()
        tap("automation-new")
        press("automation-blank")
        settle()
        tag("automation-written").assertDoesNotExist()
        type("automation-message", "Every weekday at 8:30, tell me what changed")
        settle()
        tag("automation-written").assertTextEquals(" · from what you wrote")
        tag("automation-at-08:30").performScrollTo().assertExists()
        tag("automation-day-fri").assertIsOn()
        tag("automation-day-sat").assertIsOff()
        press("automation-day-fri")
        tag("automation-written").assertTextEquals(" · time from what you wrote")
        type("automation-message", "Every weekday at 10:00, tell me what changed")
        tag("automation-day-fri").assertIsOff()
        tag("automation-at-10:00").assertExists()
        tap("automation-save")
        settle()
        val sent = fake.params("schedules.create").single()
        assertEquals("Tell me what changed", sent.getValue("name").jsonPrimitive.content)
        assertEquals(JsonPrimitive(true), sent["enabled"])
    }

    @Test
    fun timesDatesAndZonesAreChosenInTheirDialogs() = runTest {
        open()
        tap("automation-new")
        press("template-${automationTemplates.first().id}")
        settle()
        fun time() = checkNotNull(forms.fresh?.let(forms::get)?.time)
        val old = time().times.single()
        press("automation-at-$old")
        tag("remove-time").assertDoesNotExist()
        tap("confirm")
        assertEquals(listOf(old), time().times)
        press("automation-more")
        press("automation-add-time")
        tap("confirm")
        assertEquals(setOf(old, "09:00"), time().times.toSet())
        press("automation-at-$old")
        tap("remove-time")
        assertEquals(listOf("09:00"), time().times)
        press("automation-zone")
        tag("zone-search").performTextInput("new york")
        tap("zone-America/New_York")
        assertEquals("America/New_York", time().zone)
        press("automation-repeats")
        tag("automation-once").performScrollTo()
        tap("automation-once")
        val day = LocalDate.now().plusDays(300)
        press("automation-date")
        tag("dates").performScrollToNode(hasTestTag("date-$day"))
        tap("date-$day")
        press("automation-time")
        for (part in listOf("hour-7", "minute-45")) {
            tag(part.substringBefore('-') + "s").performScrollToNode(hasTestTag(part))
            tap(part)
        }
        tap("confirm")
        val at = Instant.ofEpochMilli(checkNotNull(time().at)).atZone(ZoneId.systemDefault())
        assertEquals(day.atTime(7, 45), at.toLocalDateTime())
    }

    @Test
    fun theTemplateThatContinuesAsksForTheSession() = runTest {
        val fake = open()
        tap("automation-new")
        press("template-${automationTemplates.first { it.continues }.id}")
        settle()
        tag("form-create-with-agent").assertDoesNotExist()
        tap("automation-save")
        tag("automation-problem").assertTextEquals("Choose a session.")
        press("automation-where")
        tap("automation-continues-s")
        tap("automation-save")
        settle()
        assertEquals(
            ScriptedSchedules.continues("s"),
            fake.params("schedules.create").single()["target"],
        )
    }

    @Test
    fun anEditSendsOnlyWhatChanged() = runTest {
        val fake = open()
        edit("report")
        tag("automation-message").assertTextContains("Look at the open issues.")
        type("automation-name", "Evening report")
        settle()
        tap("automation-save")
        settle()
        val sent = fake.params("schedules.update").single()
        assertEquals(setOf("id", "name", "ifUpdatedAt"), sent.keys)
        tag("automation-page").assertExists()
        assertNull(forms[AutomationKey("m", id("report"))])
    }

    @Test
    fun aChangeMadeElsewhereIsSaidAndNotOverwritten() = runTest {
        val fake = open()
        edit("report")
        type("automation-name", "Mine")
        fake.change(fake.schedules.edit("report", mapOf("prompt" to JsonPrimitive("Theirs"))))
        settle()
        tag("automation-changed").assertExists()
        tag("automation-save").assertIsNotEnabled()
        tag("automation-message").assertTextContains("Theirs")
        press("automation-keep")
        settle()
        tag("automation-changed").assertDoesNotExist()
        tap("automation-save")
        settle()
        val now = checkNotNull(fake.schedules.detail(id("report")))
        assertEquals("Mine", now.getValue("name").jsonPrimitive.content)
        assertEquals("Theirs", now.getValue("prompt").jsonPrimitive.content)
    }

    @Test
    fun aChangeThatTheListHasNotShownYetIsFoundWhenSaving() = runTest {
        val fake = open()
        edit("report")
        type("automation-name", "Mine")
        fake.schedules.edit("report", mapOf("name" to JsonPrimitive("Theirs")))
        tap("automation-save")
        settle()
        assertTrue(fake.params("schedules.update").isEmpty())
        tag("automation-changed").assertExists()
        press("automation-take")
        settle()
        tag("automation-name").assertTextContains("Theirs")
        assertNull(forms[AutomationKey("m", id("report"))])
    }

    @Test
    fun theSwitchDoesNotHideAnUnseenRename() = runTest {
        val fake = open()
        edit("report")
        type("automation-name", "Mine")
        systemBack()
        settle()
        fake.schedules.edit("report", mapOf("name" to JsonPrimitive("Theirs")))
        press("automation-on")
        settle()
        tap("automation-unsaved")
        settle()
        tag("automation-changed").assertExists()
        tag("automation-save").assertIsNotEnabled()
        tag("automation-name").assertTextContains("Mine")
        tag("automation-form-on").performScrollTo().assertIsOff()
        press("automation-take")
        settle()
        tag("automation-name").assertTextContains("Theirs")
    }

    @Test
    fun theSwitchOnThePageIsNoChangeMadeElsewhere() = runTest {
        open()
        edit("report")
        type("automation-name", "Mine")
        systemBack()
        settle()
        tag("automation-unsaved").assertExists()
        press("automation-on")
        settle()
        tap("automation-unsaved")
        settle()
        tag("automation-changed").assertDoesNotExist()
        tag("automation-name").assertTextContains("Mine")
        tag("automation-form-on").performScrollTo().assertIsOff()
    }

    @Test
    fun whatWasTypedStaysWithoutTheConnectionAndAfterATurn() = runTest {
        val fake = open()
        tap("automation-new")
        press("automation-blank")
        settle()
        type("automation-message", "Half a thought")
        fake.drop()
        settle()
        tag("automation-save").assertIsNotEnabled()
        type("automation-name", "Typed offline")
        compose.activityRule.scenario.recreate()
        settle()
        tag("automation-message").assertTextContains("Half a thought")
        systemBack()
        settle()
        fake.connect()
        settle()
        tap("automation-new")
        press("automation-continue-draft")
        settle()
        tag("automation-name").assertTextContains("Typed offline")
        tag("menu-New automation").performClick()
        tap("automation-discard")
        tap("confirm")
        settle()
        assertNull(forms.fresh)
        tag("automations").assertExists()
    }

    @Test
    fun anotherOneAsksBeforeItReplacesTheOneThatWasBegun() = runTest {
        open()
        tap("automation-new")
        press("automation-blank")
        settle()
        type("automation-name", "Begun")
        systemBack()
        settle()
        tap("automation-new")
        press("template-${automationTemplates.first().id}")
        text("Replace the new automation").assertExists()
        tap("cancel")
        assertEquals("Begun", forms.fresh?.let(forms::get)?.name)
        tap("automation-new")
        press("template-${automationTemplates.first().id}")
        tap("confirm")
        settle()
        tag("automation-name").assertTextContains(automationTemplates.first().name)
    }

    @Test
    fun duplicateOpensTheFormOfANewOneThatIsOff() = runTest {
        val fake = open()
        tap("automation-${id("report")}")
        settle()
        tag("menu-Nightly report").performClick()
        tap("automation-duplicate")
        settle()
        assertTrue(fake.params("schedules.create").isEmpty())
        tag("automation-name").assertTextContains("Nightly report (copy)")
        tag("automation-form-on").performScrollTo().assertIsOff()
        type("automation-name", "Second report")
        tap("automation-save")
        settle()
        val old = checkNotNull(fake.schedules.detail(id("report")))
        val sent = fake.params("schedules.create").single()
        assertEquals("Second report", sent.getValue("name").jsonPrimitive.content)
        assertEquals(JsonPrimitive(false), sent["enabled"])
        assertEquals(JsonPrimitive("exit 1"), sent["script"])
        for (part in listOf("prompt", "trigger", "target")) assertEquals(old[part], sent[part])
        assertTrue(fake.params("schedules.update").isEmpty())
    }

    @Test
    fun duplicateAsksBeforeItReplacesTheOneThatWasBegun() = runTest {
        open()
        tap("automation-new")
        press("automation-blank")
        settle()
        type("automation-name", "Begun")
        systemBack()
        settle()
        tap("automation-${id("report")}")
        settle()
        tag("menu-Nightly report").performClick()
        tap("automation-duplicate")
        text("Replace the new automation").assertExists()
        tap("cancel")
        assertEquals("Begun", forms.fresh?.let(forms::get)?.name)
        tag("menu-Nightly report").performClick()
        tap("automation-duplicate")
        tap("confirm")
        settle()
        tag("automation-name").assertTextContains("Nightly report (copy)")
        systemBack()
        settle()
        tag("automation-page").assertExists()
        assertNull(forms.fresh)
    }

    @Test
    fun theServersRefusalIsShownAndTheFormStays() = runTest {
        val fake = open()
        edit("off")
        type("automation-name", "Again")
        fake.failNext("schedules.update", "invalid_params", "Choose another name.")
        tap("automation-save")
        settle()
        tag("automation-problem").assertTextEquals("Choose another name.")
        tag("automation-name").assertTextContains("Again")
        assertControls()
    }

    @Test
    fun oneThatAnAgentMadeKeepsToItsProjectAndHasNoPermissions() = runTest {
        open { automations(schedules.add("agents", madeBy = "s")) }
        edit("agents")
        tag("automation-permissions").assertDoesNotExist()
        text("An agent made this automation.").assertExists()
        press("automation-where")
        tag("automation-in-p").assertExists()
        tag("automation-in-q").assertDoesNotExist()
    }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)
}
