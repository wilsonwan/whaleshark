package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FOLDER_AGENTS
import io.github.wilsonwan.whaleshark.protocol.SCHEDULE_DELIVERY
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
import org.robolectric.annotation.Config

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
        fake.change(FakeMachine.session("child").sessionData { put("parent", "s") })
        settle()
        tap("automation-new")
        press("template-${automationTemplates.first { it.continues }.id}")
        settle()
        tag("form-create-with-agent").assertDoesNotExist()
        tap("automation-save")
        tag("automation-problem").assertTextEquals("Choose a session.")
        press("automation-where")
        tag("automation-continues-child").assertDoesNotExist()
        tap("automation-continues-s")
        tap("automation-save")
        settle()
        assertEquals(
            ScriptedSchedules.continues("s"),
            fake.params("schedules.create").single()["target"],
        )
    }

    private fun into(session: String, delivery: String? = null) =
        JsonObject(
            ScriptedSchedules.continues(session) +
                listOfNotNull(delivery?.let { "delivery" to JsonPrimitive(it) })
        )

    /** Opens an automation that writes to the session `s`, on a computer that offers the ways. */
    private suspend fun TestScope.editInto(
        delivery: String?,
        offers: Boolean = true,
        prepare: FakeMachine.() -> Unit = { capabilities("steer") },
    ): FakeMachine {
        val fake = open {
            if (offers) features = features + SCHEDULE_DELIVERY
            prepare()
            automations(schedules.add("talk", "Look again", target = into("s", delivery)))
        }
        edit("talk")
        return fake
    }

    private fun shows(row: String, value: String) =
        tag(row).performScrollTo().assertTextContains(value).assertHeightIsAtLeast(48.dp)

    @Test
    fun aFolderBlockKeepsOnlyTheSavedSessionByTitle() = runTest {
        val fake = editInto(null) { features = features + FOLDER_AGENTS }
        fake.change(FakeMachine.session("s").sessionData { put("title", "Report") })
        fake.change(FakeMachine.session("other"))
        val saved = buildJsonObject { putJsonObject("fake") { put("off", true) } }
        fake.change(FakeMachine.settings("agentPreferences" to saved))
        settle()
        shows("automation-where", "Report")
        press("automation-where")
        tag("automation-continues-s").assertIsEnabled()
        tag("automation-continues-other").assertIsEnabled()
        fake.change(
            FakeMachine.project().sessionData {
                putJsonObject("agentOverrides") { put("fake", false) }
            }
        )
        settle()
        tag("automation-continues-s").assertTextContains("Report (agent off)").assertIsNotEnabled()
        tag("automation-continues-other").assertDoesNotExist()
    }

    @Test
    fun eachWayIntoOneSessionIsChosenAndSent() = runTest {
        val fake = editInto(null)
        tag("automation-where").performScrollTo().assertTextContains("The same session each time")
        shows("automation-each-run", "Goes on")
        shows("automation-while-working", "Waits")
        press("automation-while-working")
        tap("automation-joins")
        shows("automation-while-working", "Joins in")
        tag("automation-deaf").assertDoesNotExist()
        press("automation-each-run")
        tap("automation-starts-fresh")
        shows("automation-each-run", "Starts fresh")
        tag("automation-while-working").assertDoesNotExist()
        press("automation-each-run")
        tap("automation-goes-on")
        shows("automation-while-working", "Joins in")
        tap("automation-save")
        settle()
        assertEquals(into("s", "steer"), fake.params("schedules.update").last()["target"])
        text("Goes on in one session and joins the running turn").assertExists()

        tap("automation-edit")
        settle()
        press("automation-each-run")
        tap("automation-starts-fresh")
        tap("automation-save")
        settle()
        assertEquals(into("s", "fresh"), fake.params("schedules.update").last()["target"])
        text("Starts fresh in one session each time").assertExists()

        tap("automation-edit")
        settle()
        press("automation-each-run")
        tap("automation-goes-on")
        shows("automation-while-working", "Waits")
        tap("automation-save")
        settle()
        assertEquals(into("s", "queue"), fake.params("schedules.update").last()["target"])
        text("Goes on in one session").assertExists()
    }

    @Test
    fun anotherNameOfOneThatJoinsSendsNoTarget() = runTest {
        val fake = editInto("steer")
        type("automation-name", "Look once more")
        tap("automation-save")
        settle()
        assertEquals(
            setOf("id", "name", "ifUpdatedAt"),
            fake.params("schedules.update").single().keys,
        )
    }

    @Test
    fun aCopyKeepsTheWayIntoTheSession() = runTest {
        val fake = editInto("fresh")
        systemBack()
        settle()
        tag("menu-Look again").performClick()
        tap("automation-duplicate")
        settle()
        shows("automation-each-run", "Starts fresh")
        tap("automation-save")
        settle()
        assertEquals(into("s", "fresh"), fake.params("schedules.create").single()["target"])
    }

    @Test
    fun keepingMyWayAfterAChangeOfTheSessionElsewhereSendsBoth() = runTest {
        val fake = editInto(null)
        fake.change(FakeMachine.session("t"))
        settle()
        press("automation-while-working")
        tap("automation-joins")
        fake.change(fake.schedules.edit("talk", mapOf("target" to into("t"))))
        settle()
        press("automation-keep")
        settle()
        tap("automation-save")
        settle()
        assertEquals(into("t", "steer"), fake.params("schedules.update").single()["target"])
    }

    @Test
    fun anAgentThatTakesNoMessagesInATurnIsNamedAndCanStillBeChosen() = runTest {
        editInto(null) { capabilities("models") }
        tag("automation-deaf").assertDoesNotExist()
        press("automation-while-working")
        val note = "takes no messages while it works"
        tag("automation-joins").assertTextContains(note, substring = true)
        tap("automation-joins")
        shows("automation-while-working", "Joins in")
        tag("automation-deaf").assertTextContains(note, substring = true)
    }

    @Test
    fun anOlderServerIsAskedForNoneOfIt() = runTest {
        val fake = editInto(null, offers = false)
        tag("automation-where").performScrollTo().assertTextContains("The same session each time")
        for (row in listOf("automation-each-run", "automation-while-working")) tag(row)
            .assertDoesNotExist()
        type("automation-name", "Look once more")
        tap("automation-save")
        settle()
        assertNull(fake.params("schedules.update").single()["target"])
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
    fun removedAutomationKeepsTheUnfinishedMessage() = runTest {
        val fake = open()
        edit("report")
        val key = AutomationKey("m", id("report"))
        val message = "Check the open issues again"
        type("automation-message", message)
        settle()
        assertEquals(message, forms[key]?.prompt)
        fake.change(fake.schedules.removed("report"))
        settle()
        text(AUTOMATION_REMOVED).assertExists()
        assertEquals(message, forms[key]?.prompt)
        val files = AutomationFormFile { app.noBackupFilesDir }
        compose.waitUntil(10000) { files.read()[key]?.prompt == message }
        val reopened = AutomationForms(files)
        reopened.load()
        assertEquals(message, reopened[key]?.prompt)
        systemBack()
        settle()
        systemBack()
        settle()
        compose.activityRule.scenario.recreate()
        settle()
        tap("automation-removed-${id("report")}")
        settle()
        tap("automation-recover")
        settle()
        tag("automation-message").assertTextContains(message)
        assertNull(forms[key])
        assertEquals(message, forms[AutomationKey("m", null)]?.prompt)
    }

    private fun TestScope.openRemovedEdit(): AutomationKey {
        val key = AutomationKey("m", id("removed"))
        val drafts = forms
        compose.runOnIdle { drafts[key] = AutomationDraft(prompt = "Keep this", typed = true) }
        settle()
        tap("automation-removed-${key.id}")
        settle()
        tag("automation-recover").assertExists()
        return key
    }

    @Test
    @Config(qualifiers = "w900dp-h700dp")
    fun listAgentCreationKeepsTheOpenEdit() = runTest {
        open()
        val key = openRemovedEdit()
        tap("automation-new")
        press("create-with-agent")
        tap("automation-project-p")
        settle()
        val sessions = compose.runOnIdle { shell.machines.value!!.single().sessions!! }
        assertEquals(FIRST_WORDS, sessions.newSession.draft.text)
        assertEquals("Keep this", forms[key]?.prompt)
    }

    @Test
    fun anEarlierSaveKeepsTheRecoveredDraft() = runTest {
        val fake = open()
        val held = fake.hold("schedules.create")
        tap("automation-new")
        press("automation-blank")
        settle()
        type("automation-message", "First message")
        tap("automation-save")
        settle()
        tag("automation-save").assertIsNotEnabled()
        systemBack()
        settle()
        openRemovedEdit()
        tap("automation-recover")
        tap("confirm")
        settle()
        tag("automation-message").assertTextContains("Keep this")
        held.complete(Unit)
        settle()
        assertEquals("Keep this", forms[AutomationKey("m", null)]?.prompt)
        tag("automation-message").assertTextContains("Keep this")
        tag("automation-save").assertIsEnabled()
    }

    private suspend fun TestScope.recoverAndAskAgent(fake: FakeMachine): String {
        fake.change(fake.schedules.removed("report"))
        settle()
        tap("automation-recover")
        settle()
        press("form-create-with-agent")
        tap("automation-project-p")
        settle()
        return compose.runOnIdle {
            shell.machines.value!!.single().sessions!!.newSession.draft.text
        }
    }

    @Test
    fun agentCreationIncludesARecoveredScriptWithoutAMessage() = runTest {
        val fake = open()
        edit("report")
        type("automation-script-field", "echo ready")
        val message = recoverAndAskAgent(fake)
        assertTrue(message, "echo ready" in message)
    }

    @Test
    fun agentCreationIncludesARecoveredTimeWithoutAMessage() = runTest {
        val fake = open()
        edit("report")
        press("automation-repeats")
        tap("automation-every-15")
        val message = recoverAndAskAgent(fake)
        assertTrue(message, "When: Every 15 minutes" in message)
    }

    @Test
    fun agentCreationWithOnlyTheOpeningWordsKeepsTheDraft() = runTest {
        val fake = open()
        edit("report")
        press("automation-form-on")
        tag("automation-form-on").assertIsOff().assertTextContains("Off")
        assertEquals(FIRST_WORDS, recoverAndAskAgent(fake))
        assertEquals(false, forms[AutomationKey("m", null)]?.enabled)
    }

    @Test
    fun recoveringAScriptAsksBeforeReplacingAnotherDraft() = runTest {
        val fake = open()
        tap("automation-new")
        press("automation-blank")
        settle()
        type("automation-name", "Begun")
        systemBack()
        settle()
        edit("report")
        type("automation-script-field", "echo ready")
        fake.change(fake.schedules.removed("report"))
        settle()
        tap("automation-recover")
        text("Replace the new automation").assertExists()
        tap("cancel")
        val key = AutomationKey("m", id("report"))
        assertEquals("echo ready", forms[key]?.script)
        tap("automation-discard")
        tap("confirm")
        settle()
        assertNull(forms[key])
        assertEquals("Begun", forms.fresh?.let(forms::get)?.name)
    }

    @Test
    fun keepingPermissionsKeepsTheFolderChosenElsewhere() = runTest {
        val fake = open()
        edit("report")
        press("automation-permissions")
        tap("automation-mode-auto")
        settle()
        fake.change(
            fake.schedules.edit("report", mapOf("target" to ScriptedSchedules.newSession("q")))
        )
        settle()
        press("automation-keep")
        settle()
        tap("automation-save")
        settle()
        val target = fake.schedules.detail(id("report"))!!.getValue("target").jsonObject
        assertEquals(JsonPrimitive("auto"), target["mode"])
        assertEquals(JsonPrimitive("q"), target["project"])
    }

    @Test
    fun aChangeMadeElsewhereIsSaidAndNotOverwritten() = runTest {
        val fake = open()
        edit("report")
        type("automation-name", "Mine")
        fake.failNext("schedules.get", "busy_now", "Try later")
        fake.change(fake.schedules.edit("report", mapOf("prompt" to JsonPrimitive("Theirs"))))
        settle()
        compose.onNodeWithText("Try later", substring = true).assertExists()
        tap("automation-retry")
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
        tag("automation-on").assertIsOn().assertTextContains("On")
        press("automation-on")
        settle()
        tag("automation-on").assertIsOff().assertTextContains("Off")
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
