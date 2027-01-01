package io.github.wilsonwan.whaleshark

import android.app.Application
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.theme.color
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

internal class NewestFirst : CoroutineDispatcher() {
    private val waiting = ArrayDeque<Runnable>()

    override fun dispatch(context: CoroutineContext, block: Runnable) = waiting.addLast(block)

    fun runAll() {
        while (waiting.isNotEmpty()) waiting.removeLast().run()
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class OrderedPreferencesTest {
    private val app
        get() = RuntimeEnvironment.getApplication()

    private val storage = NewestFirst()

    @Test
    fun onlyANewInstallationWithRecognitionDefaultsToThePhoneAndKeepsItsChoice() = runTest {
        val recognition = TestRecognition()
        val first = PhoneSettings(null, app, recognition = recognition)
        first.load()
        assertTrue(first.dictateOnPhone)
        val shared = app.getSharedPreferences("saved-settings", 0)
        val writes = NewestFirst()
        val phone = PhoneSettings(backgroundScope, app, writes, recognition = recognition)
        phone.dictateOnPhone(false)
        writes.runAll()
        val remote = PhoneSettings(null, app, recognition = recognition)
        remote.load()
        assertFalse(remote.dictateOnPhone)
        phone.dictateOnPhone(true)
        writes.runAll()
        recognition.installed = false
        val again = PhoneSettings(null, app, recognition = recognition)
        again.load()
        assertTrue(again.dictateOnPhone)
        assertFalse(shared.contains("setting.dictation.with"))
    }

    @Test
    fun anExistingSharedDestinationWinsOnUpgrade() = runTest {
        val shared = sharedSettings()
        shared.load()
        shared[Settings.dictationWith] = "cloud"
        shared[Settings.dictationService] = "groq"
        val phone = PhoneSettings(null, app, shared = shared, recognition = TestRecognition())
        phone.load()
        assertFalse(phone.dictateOnPhone)
        assertEquals("cloud", shared[Settings.dictationWith])
        assertEquals("groq", shared[Settings.dictationService])
    }

    @Test
    fun noRecognitionOnANewInstallationLeavesTheComputerSelected() = runTest {
        val phone = PhoneSettings(null, app, recognition = TestRecognition(installed = false))
        phone.load()
        assertFalse(phone.dictateOnPhone)
    }

    @Test
    fun wallpaperKeepsOnlyTwoPhoneSwitchesAndLeavesBothSharedThemesAlone() = runTest {
        val phone = PhoneSettings(backgroundScope, app, storage)
        assertFalse(phone.wallpaper(false).selected)
        assertFalse(phone.wallpaper(true).selected)
        phone.chooseColour(false, "Paper")
        phone.chooseColour(true, "Midnight")
        storage.runAll()
        val shared = app.getSharedPreferences("saved-settings", 0)
        val before = shared.all.toMap()
        phone.chooseWallpaper(false)
        phone.chooseWallpaper(true)
        phone.chooseColour(false, "Paper")
        phone.chooseColour(true, "Midnight")
        phone.chooseWallpaper(true)
        phone.chooseWallpaper(false)
        storage.runAll()
        val local = app.getSharedPreferences("phone", 0)
        assertEquals(mapOf("wallpaper-light" to true, "wallpaper-dark" to true), local.all)
        assertEquals(before, shared.all)
        val both = PhoneSettings(null, app)
        both.load()
        assertTrue(both.wallpaper(false).selected)
        assertTrue(both.wallpaper(true).selected)
        assertEquals("Paper", both.colours.light)
        assertEquals("Midnight", both.colours.dark)

        phone.chooseColour(false, "Mist")
        storage.runAll()
        val again = PhoneSettings(null, app)
        again.load()
        assertFalse(again.wallpaper(false).selected)
        assertTrue(again.wallpaper(true).selected)
        assertEquals("Mist", again.colours.chosen(false).name)
        assertEquals("Midnight", again.colours.dark)
        assertEquals(before - "setting.theme.light", shared.all - "setting.theme.light")
    }

    @Test
    fun aChoiceDuringLoadWinsOnlyOnItsOwnSide() = runTest {
        val shared = sharedSettings()
        shared.load()
        fun loading(choose: (PhoneSettings) -> Unit): PhoneSettings {
            val phone = PhoneSettings(backgroundScope, app, storage, shared)
            val read = launch { phone.load() }
            testScheduler.runCurrent()
            storage.runAll()
            assertFalse(read.isCompleted)
            choose(phone)
            testScheduler.runCurrent()
            storage.runAll()
            assertTrue(read.isCompleted)
            return phone
        }
        app.getSharedPreferences("phone", 0).edit().putBoolean("wallpaper-dark", true).commit()
        val both = loading { it.chooseWallpaper(false) }
        assertTrue(both.wallpaper(false).selected)
        assertTrue(both.wallpaper(true).selected)
        val one = loading { it.chooseColour(true, "Black") }
        assertTrue(one.wallpaper(false).selected)
        assertFalse(one.wallpaper(true).selected)
        assertEquals("Black", one.colours.chosen(true).name)
        val again = PhoneSettings(null, app)
        again.load()
        assertTrue(again.wallpaper(false).selected)
        assertFalse(again.wallpaper(true).selected)
    }

    @Test
    fun theFirstPaletteUsesTheSavedIdAndDefinition() = runTest {
        val saved = app.getSharedPreferences("saved-settings", 0)
        saved
            .edit()
            .putString(
                "setting.colourTheme/bay/terminal",
                """{"value":["#123456",null,null,null,null,null,null,null,null,null,null,null,null,null,null,null]}""",
            )
            .putString(
                "setting.colourTheme/bay/syntax",
                """{"value":{"comment":"#341144","italicComments":true,"keyword":"#142434"}}""",
            )
            .putString("setting.theme.light", """{"value":"bay"}""")
            .putString("setting.theme.dark", """{"value":"Ember"}""")
            .putString(
                "setting.colourTheme/bay",
                """{"value":{"name":"Gull Bay","scheme":"light","background":"#eefafa","surface":"#ffffff","text":"#123456","accent":"#236369","border":"#dddddd"}}""",
            )
            .commit()
        val phone = PhoneSettings(null, app)
        phone.load()
        assertEquals("Gull Bay", phone.colours.chosen(false).name)
        assertEquals(0x123456, phone.colours[false].terminal.first())
        assertEquals(0x142434.color(), Ink.KEYWORD.style(phone.colours[false]).color)
        assertEquals(0x341144.color(), Ink.COMMENT.style(phone.colours[false]).color)
        assertTrue(phone.colours[false].italicComments)
        assertFalse(phone.colours[true].italicComments)
        assertEquals("Ember", phone.colours.chosen(true).name)
        assertFalse(phone.colours[false].original)
        assertFalse("bay" in phone.colours.choices(true))
        saved.edit().putString("setting.colourTheme/bay", """{"value":null}""").commit()
        val again = PhoneSettings(null, app)
        again.load()
        assertEquals("bay", again.colours.light)
        assertTrue(again.colours[false].original)
    }

    @Test
    fun theLastPhoneSettingsAreKept() = runTest {
        val phone = PhoneSettings(backgroundScope, app, storage)
        phone.choose(Theme.LIGHT)
        phone.choose(Theme.DARK)
        phone.fetchBeforeWorktree(true)
        phone.fetchBeforeWorktree(false)
        phone.fullScreenSessions(false)
        phone.fullScreenSessions(true)
        phone.projectSteps(false)
        phone.projectSteps(true)
        assertTrue(phone.showSkillsInSlash)
        phone.showSkillsInSlash(false)
        assertTrue(phone.dictationEnabled)
        phone.dictationEnabled(false)
        storage.runAll()
        val again = PhoneSettings(null, app)
        runBlocking { again.load() }
        assertEquals(Theme.DARK, again.theme)
        assertFalse(again.fetchBeforeWorktree)
        assertTrue(again.fullScreenSessions)
        assertTrue(again.projectSteps)
        assertFalse(again.showSkillsInSlash)
        assertFalse(again.dictationEnabled)
    }

    @Test
    fun whatEarlierVersionsKeptMovesToTheSharedSettingsAndStaysWhereItWas() = runTest {
        val phone = app.getSharedPreferences("phone", 0)
        phone.edit().putString("theme", "DARK").putBoolean("fetch-before-worktree", false).commit()
        val reading = app.getSharedPreferences("reading", 0)
        reading
            .edit()
            .putString("order", "USAGE,BOTS,FORGE,AUTOMATIONS")
            .putString("hidden", "USAGE,BOTS")
            .commit()
        val voice = app.getSharedPreferences("voice", 0)
        voice
            .edit()
            .putString("dictation.with", "cloud")
            .putString("dictation.service", "groq")
            .putInt("conversation.pause", 1200)
            .putBoolean("conversation.first", true)
            .commit()
        val before = listOf(phone, reading, voice).map { it.all.toMap() }
        val shared = sharedSettings(backgroundScope, app, storage)
        val phones = PhoneSettings(null, app, shared = shared)
        val readings = ReadingSettings(null, app, shared = shared)
        val voices = VoiceSettings(null, app, shared = shared)
        val loading = launch {
            phones.load()
            readings.load()
            voices.load()
        }
        val end = System.currentTimeMillis() + 10_000
        while (!loading.isCompleted && System.currentTimeMillis() < end) {
            storage.runAll()
            testScheduler.runCurrent()
        }
        assertEquals(Theme.DARK, phones.theme)
        assertFalse(phones.fetchBeforeWorktree)
        assertEquals(
            listOf(Place.USAGE, Place.BOTS, Place.FORGE, Place.AUTOMATIONS, Place.MISSIONS),
            readings.order,
        )
        assertEquals(setOf(Place.USAGE, Place.BOTS), readings.hidden)
        assertEquals("groq", voices.engine("m1"))
        assertEquals(1200, voices.pauseMs)
        assertTrue(voices.firstPart)
        assertEquals(before, listOf(phone, reading, voice).map { it.all })
        assertEquals("dark", shared[Settings.theme])
        assertEquals(listOf("usage", "bots", "forge", "automations"), shared[Settings.sidebarOrder])
    }

    @Test
    fun theLastVoiceSettingsAreKept() = runTest {
        val voice = VoiceSettings(backgroundScope, app, storage)
        voice.chooseModel()
        voice.chooseCloud("groq")
        voice.chooseFirstPart(false)
        voice.chooseFirstPart(true)
        val pauses = CONVERSATION_PAUSES.filter { it != DEFAULT_PAUSE_MS }
        voice.choosePause(DEFAULT_PAUSE_MS)
        voice.choosePause(pauses.first())
        storage.runAll()
        val again = VoiceSettings(null, app)
        runBlocking { again.load() }
        assertEquals("groq", again.engine("m1"))
        assertTrue(again.firstPart)
        assertEquals(pauses.first(), again.pauseMs)
    }

    @Test
    fun theLastUsedModelsAreKeptAndARemovedConnectionStaysRemoved() = runTest {
        val models = RecentModels(backgroundScope, app, storage)
        runBlocking {
            val loading = launch { models.load() }
            yield()
            storage.runAll()
            loading.join()
        }
        val first = UsedModel("fake", "a", "A")
        val last = UsedModel("fake", "b", "B")
        models.use("kept", first)
        models.use("kept", last)
        models.use("removed", first)
        models.forget("removed")
        storage.runAll()
        val again = RecentModels(null, app)
        runBlocking { again.load() }
        assertEquals(listOf(last, first), again.on("kept"))
        assertTrue(again.on("removed").isEmpty())
    }

    @Test
    fun reopeningGettingStartedRightAfterFinishingItIsKept() = runTest {
        val start = StartSetting(backgroundScope, app, storage)
        start.finish()
        start.reopen()
        storage.runAll()
        val again = StartSetting(null, app)
        runBlocking { again.load { true } }
        assertEquals(false, again.finished)
    }
}
