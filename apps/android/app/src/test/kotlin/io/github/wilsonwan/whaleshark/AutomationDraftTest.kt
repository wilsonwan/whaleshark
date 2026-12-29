package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.automationTemplates
import java.time.ZoneId
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AutomationDraftTest {
    @get:Rule val phone = TemporaryFolder()

    private val minute = 60_000L
    private val now = 1_800_000_000_000
    private val zone = ZoneId.of("Europe/London")
    private val saved =
        Schedule(
            "a".repeat(22),
            "Report",
            true,
            "Say what changed",
            ScheduleTime.Every(60),
            ScheduleTarget.New("p", "fake"),
            null,
            null,
            now,
            1,
            null,
        )
    private val good = AutomationDraft("Name", "Ask", TimeDraft(TimeKind.EVERY, "UTC"))

    private fun problem(draft: AutomationDraft, original: Schedule? = null) =
        automationProblem(AutomationValues(draft, original, zone.id), now)?.field

    private fun daily(vararg times: String, days: List<String> = scheduleDays) =
        good.copy(time = TimeDraft(TimeKind.DAILY, "UTC", times = times.toList(), days = days))

    private fun once(at: Long?) = good.copy(time = TimeDraft(TimeKind.ONCE, "UTC", at = at))

    private fun every(minutes: Int) =
        good.copy(time = TimeDraft(TimeKind.EVERY, "UTC", minutes = minutes))

    @Test
    fun keepingDaysTakesTheLatestZoneAndClockUnlessChosen() {
        val old = saved.copy(time = ScheduleTime.Daily(listOf("09:00"), listOf("mon"), zone.id))
        val latest = saved.copy(time = ScheduleTime.Daily(listOf("14:00"), listOf("mon"), "UTC"))
        val values = AutomationValues(AutomationDraft(), old)
        val mine = values.time.copy(days = listOf("mon", "tue"))
        val forms = load()
        forms[edit] = chooseTime(values, mine).copy(typed = true)
        saveUntil(forms) { file.exists() }
        val kept = checkNotNull(load()[edit]).keepChanges(latest)
        assertEquals(mine.copy(zone = "UTC", times = listOf("14:00")), kept.time)
        val chosen = chooseTime(values, mine.copy(zone = "Asia/Tokyo"))
        assertEquals("Asia/Tokyo", chosen.keepChanges(latest).time?.zone)
    }

    @Test
    fun retriesAfterStorageRecoversWithoutAnotherEdit() = runBlocking {
        val forms = load()
        val draft = AutomationDraft("Name", "Unsent", typed = true)
        forms[new] = draft
        assertTrue(file.mkdir())
        val saving = launch { forms.keep() }
        withTimeout(5000) { while (!forms.background.failed) delay(5) }
        assertTrue(file.delete())
        withTimeout(5000) { while (forms.background.failed) delay(5) }
        saving.cancelAndJoin()
        assertEquals(draft, load()[new])
    }

    @Test
    fun theLimitsAreThoseOfTheServer() {
        assertNull(problem(good))
        assertNull(problem(good.copy(name = "🐋".repeat(60), prompt = "🐋".repeat(8000))))
        assertNull(problem(good.copy(name = "")))
        for (name in listOf("x".repeat(61), "a\tb")) assertEquals(
            AutomationField.NAME,
            problem(good.copy(name = name)),
        )
        for (prompt in listOf("", " \n", "x".repeat(8001))) assertEquals(
            AutomationField.PROMPT,
            problem(good.copy(prompt = prompt)),
        )
        assertNull(problem(good.copy(script = "🐋".repeat(16_384))))
        for (script in listOf("x".repeat(16_385), "a\u0000", "\ud800x", "x\udc00")) assertEquals(
            AutomationField.SCRIPT,
            problem(good.copy(script = script)),
        )
        for (minutes in listOf(15, 10_080, 60)) assertNull(problem(every(minutes)))
        for (minutes in listOf(14, 10_081)) assertEquals(
            AutomationField.WHEN,
            problem(every(minutes)),
        )
        for (at in listOf(now + minute, now + 366 * 1440 * minute)) assertNull(problem(once(at)))
        for (at in listOf(null, now + minute - 1, now + 366 * 1440 * minute + 1)) assertEquals(
            AutomationField.WHEN,
            problem(once(at)),
        )
    }

    @Test
    fun daysAndTimesStayAQuarterOfAnHourApartAroundTheWeek() {
        assertNull(problem(daily("09:00", "09:15")))
        assertNull(problem(daily("23:50", "00:04", days = listOf("tue"))))
        for (bad in
            listOf(
                daily(),
                daily("09:00", days = emptyList()),
                daily("09:00", "09:14"),
                daily("23:50", "00:04"),
                daily("23:50", "00:04", days = listOf("mon", "sun")),
                good.copy(time = TimeDraft(TimeKind.DAILY, "Mars/Base")),
            )) assertEquals("$bad", AutomationField.WHEN, problem(bad))
    }

    @Test
    fun anOldTimeIsNoProblemUntilItIsTurnedOn() {
        val past = saved.copy(enabled = false, time = ScheduleTime.Once(now - minute))
        assertNull(problem(AutomationDraft(name = "Other"), past))
        assertEquals(AutomationField.WHEN, problem(AutomationDraft(enabled = true), past))
    }

    @Test
    fun whatWasNotTouchedStaysAsItWasRead() {
        val odd =
            saved.copy(
                time = ScheduleTime.Daily(listOf("18:00", "09:00"), listOf("fri", "mon"), "UTC"),
                script = ScheduleScript("a\r\nb", true),
            )
        assertEquals(odd.plan, AutomationValues(AutomationDraft(), odd).plan(null))
        val renamed = AutomationValues(AutomationDraft(name = "New"), odd).plan(null)
        assertEquals(odd.plan.copy(name = "New"), renamed)
        assertNull(AutomationValues(AutomationDraft(script = ""), odd).plan(null)?.script)
    }

    @Test
    fun aReadingIsTheSameOnlyWithTheSameContent() {
        assertEquals(saved.fingerprint(), saved.copy(updatedAt = 5, nextDueAt = 3).fingerprint())
        assertNotEquals(saved.fingerprint(), saved.copy(prompt = "Other").fingerprint())
        assertNotEquals(saved.fingerprint(), saved.copy(enabled = false).fingerprint())
    }

    @Test
    fun everyTemplateFillsTheFormWithoutAProblem() {
        for (template in automationTemplates) {
            val draft = template.draft(now, zone)
            assertNull(template.id, problem(draft))
            assertEquals(template.continues, draft.target?.continues)
            assertFalse(draft.typed)
            assertEquals(false, draft.enabled)
            assertNull(template.id, AutomationValues(draft, null).timeNote)
        }
    }

    @Test
    fun aCopyHoldsTheSameTurnedOffWithinTheNameLimit() {
        val daily =
            saved.copy(
                time = ScheduleTime.Daily(listOf("09:00"), listOf("mon"), "UTC"),
                script = ScheduleScript("exit 1", true),
            )
        val copy = AutomationValues(daily.copyDraft(zone), null).plan(daily.target)
        assertEquals(daily.plan.copy(name = "Report (copy)", enabled = false), copy)
        val long = saved.copy(name = "🐋".repeat(60)).copyDraft(zone)
        assertEquals("🐋".repeat(53) + " (copy)", long.name)
        assertNull(problem(long))
    }

    @Test
    fun theNextTimesNeedACompleteTime() {
        val words = TimeWords(zone, true)
        fun next(draft: AutomationDraft, original: Schedule? = null) =
            AutomationValues(draft, original, zone.id).nextWords(words, now)
        val hourly = saved.copy(nextDueAt = now + 10 * minute)
        assertEquals("Next: today, 08:10", next(every(60), hourly))
        assertEquals("Next: today, 08:30", next(every(30), hourly))
        assertEquals(
            "Next: today, 09:00",
            next(every(60).copy(enabled = true), hourly.copy(enabled = false)),
        )
        assertEquals("Next: today, 09:00", next(every(60)))
        assertEquals("Next: today, 09:30", next(daily("09:30", "10:00")))
        assertEquals("Next: tomorrow, 07:00", next(daily("07:00")))
        assertEquals("Next: Sunday, 09:30", next(daily("09:30", days = listOf("sun"))))
        for (draft in listOf(every(5), once(null), once(now - 1), daily())) assertNull(next(draft))
    }

    private val file
        get() = phone.root.resolve("automation-forms.json")

    private fun load() =
        AutomationForms(AutomationFormFile { phone.root }).also { runBlocking { it.load() } }

    private fun saveUntil(forms: AutomationForms, done: () -> Boolean) = runBlocking {
        val saving = launch { forms.keep() }
        withTimeout(5000) { while (!done()) delay(5) }
        saving.cancelAndJoin()
    }

    private val new = AutomationKey("office", null)
    private val edit = AutomationKey("office", "a".repeat(22))

    @Test
    fun whatWasTypedComesBackWhole() {
        val forms = load()
        val full =
            AutomationDraft(
                "Name",
                "Ask",
                TimeDraft(TimeKind.DAILY, "UTC", 5, 45, listOf("09:00"), listOf("mon")),
                setOf(TimePart.CLOCK),
                TargetDraft(
                    false,
                    "s",
                    "p",
                    "fake",
                    ModelChoice("m", "high", fast = true, ultracode = true),
                    PermissionMode.ASK,
                    true,
                    Base.Remote("origin", "main", false),
                    "fix",
                    fresh = true,
                    joins = true,
                ),
                "exit 1",
                true,
                "base",
                true,
            )
        forms[new] = full
        forms[edit] =
            AutomationDraft(
                target = TargetDraft(base = Base.Local("main")),
                typed = true,
                targetBefore = TargetDraft(project = "p", mode = PermissionMode.ASK),
            )
        saveUntil(forms) { file.exists() }
        val again = load()
        assertEquals(full, again[new])
        assertEquals(forms[edit], again[edit])
        again.removeMachine("office")
        saveUntil(again) { !file.exists() }
        assertNull(load().fresh)
    }

    @Test
    fun keepingFetchFirstUsesTheNewBranch() {
        val main = Base.Remote("origin", "main")
        val before = TargetDraft(project = "p", agent = "fake", worktree = true, base = main)
        val draft =
            AutomationDraft(
                target = before.copy(base = main.copy(fetch = false)),
                targetBefore = before,
            )
        val release = main.copy(branch = "release")
        val latest = ScheduleTarget.New("p", "fake", worktree = ScheduleWorktree(release))
        val kept = draft.keepChanges(saved.copy(target = latest))
        assertEquals(release.copy(fetch = false), kept.target?.base)
    }

    @Test
    fun keepingMyChangesKeepsWhatWasChosenHereAndTakesTheRest() {
        val before = TargetDraft(continues = true, session = "s")
        fun kept(mine: TargetDraft, latest: ScheduleDelivery?) =
            AutomationDraft(target = mine, targetBefore = before)
                .keepChanges(saved.copy(target = ScheduleTarget.Same("t", latest)))
                .target
        val moved = before.copy(session = "t")
        assertEquals(moved.copy(joins = true), kept(before.copy(joins = true), null))
        assertEquals(moved.copy(fresh = true), kept(before.copy(fresh = true), null))
        val other = before.copy(session = "mine")
        assertEquals(other.copy(joins = true), kept(other, ScheduleDelivery.STEER))
        assertEquals(other.copy(fresh = true), kept(other, ScheduleDelivery.FRESH))
    }

    @Test
    fun aFormOfAnOlderVersionWaitsAndGoesOn() {
        val forms = load()
        val mine = TargetDraft(continues = true, session = "s")
        forms[edit] = AutomationDraft(target = mine, typed = true)
        saveUntil(forms) { file.exists() }
        val text = file.readText()
        val older = text.replace(",\"fresh\":false,\"joins\":false", "")
        assertNotEquals(text, older)
        file.writeText(older)
        assertEquals(mine, load()[edit]?.target)
    }

    @Test
    fun anOlderPermissionsDraftKeepsTheFolderChangedElsewhere() {
        val forms = load()
        val mine =
            TargetDraft(project = "p", agent = "fake", mode = PermissionMode.ASK, worktree = false)
        forms[edit] = AutomationDraft(target = mine, base = saved.fingerprint(), typed = true)
        saveUntil(forms) { file.exists() }
        val latest = saved.copy(target = ScheduleTarget.New("q", "fake"))
        val kept = checkNotNull(load()[edit]).keepChanges(latest)
        assertEquals(mine.copy(project = "q"), kept.target)
    }

    @Test
    fun clearingPermissionsSurvivesTwoFolderChangesAndReopeningTheDraft() {
        val forms = load()
        val before = TargetDraft(project = "p", agent = "fake", mode = PermissionMode.ASK)
        forms[edit] =
            AutomationDraft(target = before.copy(mode = null), targetBefore = before, typed = true)
        saveUntil(forms) { file.exists() }
        var draft = checkNotNull(load()[edit])
        for (folder in listOf("q", "r")) {
            val latest = ScheduleTarget.New(folder, "fake", mode = PermissionMode.ASK)
            draft = draft.keepChanges(saved.copy(target = latest))
            assertEquals(folder, draft.target?.project)
            assertNull(draft.target?.mode)
        }
    }

    @Test
    fun aKeyIsNotWrittenAndTheRestOfAnEditIsNotTouched() {
        val key = "ghp_" + "a1B2".repeat(9)
        val forms = load()
        forms[edit] = AutomationDraft(script = "curl -H $key", typed = true)
        saveUntil(forms) { file.exists() }
        assertFalse(key in file.readText())
        val again = checkNotNull(load()[edit])
        assertTrue(again.hidden)
        assertNull(again.prompt)
    }

    @Test
    fun aDamagedFileIsNoForm() {
        for (text in listOf("{", "[{}]", "[{\"machine\":\"m\"}]", "3")) {
            file.writeText(text)
            assertNull(text, load().fresh)
        }
    }

    @Test
    fun thereIsOneNewAutomationAndGoneOnesAreDropped() {
        val forms = AutomationForms()
        forms[new] = good
        forms[AutomationKey("home", null)] = good
        assertEquals("home", forms.fresh?.machine)
        forms[edit] = good
        forms.retain("home") { false }
        assertNotNull(forms[edit])
        forms.retain("office") { false }
        assertNull(forms[edit])
        forms.leave(AutomationKey("home", null))
        assertNull(forms.fresh)
        repeat(30) { forms[AutomationKey("home", "$it")] = good.copy(typed = true) }
        assertNull(forms[AutomationKey("home", "0")])
        assertNotNull(forms[AutomationKey("home", "29")])
    }
}
