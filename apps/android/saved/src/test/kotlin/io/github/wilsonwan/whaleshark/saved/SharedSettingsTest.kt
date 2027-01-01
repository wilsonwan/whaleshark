package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.FOLDER_ORDER
import io.github.wilsonwan.whaleshark.protocol.ForgeFilter
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.protocol.SettingStamp
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SharedSettingsTest {
    @Test
    fun disablingDictationStaysOnThisPhone() = runTest {
        val phone = phone()
        val choice = Settings.dictationEnabled
        assertEquals("dictation.enabled", choice.name)
        assertTrue(choice.name in SettingNames.device)
        assertTrue(phone[choice])
        phone[choice] = false
        val kiln = computer()
        meet(phone, "kiln", kiln)
        quiet()
        assertFalse(phone[choice])
        assertNull(kiln.savedSettings[choice.name])
    }

    @Test
    fun offlineChoiceMeetsAThemeMadeAndThenDeletedOnTheComputer() = runTest {
        val phone = phone()
        phone[Settings.lightTheme] = "Paper"
        val kiln = computer()
        val name = "colourTheme/night"
        val custom =
            Json.parseToJsonElement(
                """{"name":"Moon","scheme":"dark","background":"#000000","surface":"#101010","text":"#ffffff","accent":"#ccddee","border":"#123456"}"""
            )
        kiln.savedSettings.keep("theme.dark", text("night"), NOW)
        kiln.savedSettings.keep(name, custom, NOW)
        meet(phone, "kiln", kiln)
        quiet()
        assertEquals(text("Paper"), kiln.savedSettings["theme.light"])
        assertEquals("night", phone[Settings.darkTheme])
        assertEquals(custom, phone.colourThemes["night"])
        kiln.savedSettings.keep(name, JsonNull, NOW + 1)
        kiln.emit(kiln.savedSettings.changed(name))
        quiet()
        assertEquals(JsonNull, phone.colourThemes["night"])
    }

    private val theme = Settings.theme.name
    private val dark = text("dark")

    @Test
    fun onlyKnownRemoteWritersHaveAComputerId() = runTest {
        val phone = phone()
        val kiln = computer()
        val id = "11111111-1111-4111-8111-111111111111"
        kiln.savedSettings.keep(Settings.hub.name, text(id), NOW, by = "server-$id-process")
        kiln.savedSettings.keep(Settings.dictationCloudComputer.name, text(id), NOW, by = "other")
        meet(phone, "kiln", kiln)
        quiet()
        assertEquals(id, phone.source(Settings.hub))
        assertEquals("", phone.source(Settings.dictationCloudComputer))
        assertNull(phone.source(Settings.dictationModelComputer))
        phone[Settings.hub] = null
        assertNull(phone.source(Settings.hub))
    }

    @Test
    fun thePinOrderMustFitOneSetting() {
        assertTrue(Settings.canPin(listOf("shared:folder:" + "a".repeat(100))))
        assertFalse(Settings.canPin(List(200) { "shared:" + "a".repeat(200) + it }))
    }

    private fun TestScope.quiet() {
        advanceTimeBy(QUIET + 1.milliseconds)
        runCurrent()
    }

    @Test
    fun filtersFromDesktopKeepTheirTypesAndStayWithTheirList() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        val pulls = Settings.pullRequestFilters
        val issues = Settings.issueFilters
        val value =
            Json.parseToJsonElement(
                """[{"name":"Next","filter":{"labels":["missing"],"draft":false,"sort":"comments","query":"book"}}]"""
            )
        kiln.savedSettings.keep(pulls.name, value, NOW)
        kiln.emit(kiln.savedSettings.changed(pulls.name))
        quiet()
        val item =
            KeptFilter(
                "Next",
                ForgeFilter(
                    labels = listOf("missing"),
                    draft = false,
                    sort = "comments",
                    query = "book",
                ),
            )
        assertEquals(listOf(item), phone[pulls])
        assertNull(issues.read(value))
        val twenty = List(20) { KeptFilter("Name $it", ForgeFilter(author = "@me")) }
        for (setting in listOf(pulls, issues)) {
            assertEquals(twenty, setting.read(setting.write(twenty))?.value)
            assertNull(setting.read(setting.write(twenty + KeptFilter("More", ForgeFilter()))))
            assertNull(setting.read(setting.write(listOf(twenty.first(), twenty.first()))))
        }
        phone[issues] = twenty
        quiet()
        assertEquals(issues.write(twenty), kiln.savedSettings[issues.name])
        assertEquals(value, kiln.savedSettings[pulls.name])
    }

    @Test
    fun onlyComputersOfferingPinOrderCanChangeOrReceiveIt() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        val setting = Settings.sessionPinOrder
        val one = "10000000-0000-4000-8000-000000000001/10/a/b"
        val two = "20000000-0000-4000-8000-000000000002/20/a/b"
        val desktop = computer().apply { features = features + SavedSettings.SESSION_PIN_ORDER }
        desktop.savedSettings.keep(setting.name, texts(one, two), NOW)
        meet(phone, "desktop", desktop)
        val old = computer().apply { features = features - SavedSettings.SESSION_PIN_ORDER }
        old.savedSettings.keep(setting.name, texts(two), NOW + 1000)
        meet(phone, "old", old)
        old.emit(old.savedSettings.changed(setting.name))
        quiet()
        assertEquals(listOf(one, two), phone[setting])
        phone[setting] = listOf(two, one)
        quiet()
        assertEquals(texts(two, one), desktop.savedSettings[setting.name])
        assertTrue(old.puts().isEmpty())
        assertEquals(listOf(two, one), phone(storage)[setting])
        assertNull(setting.read(texts("local/10/a")))
        assertEquals(listOf(one, two), setting.read(texts(one, two, one))?.value)
        assertFalse(Settings.canOrderSessions(List(64) { "$one$it" + "é".repeat(256) }))
    }

    @Test
    fun manualPositionsAreDistinctAndMustFitAsOneValue() {
        val order = Settings.folderOrder
        assertEquals(listOf("b", "a"), order.read(texts("b", "a", "b"))?.value)
        assertNull(Settings.folderOrderMode.read(text("latest")))
        assertTrue(Settings.canOrder(List(1024) { "project:$it" }))
        assertFalse(Settings.canOrder(List(1025) { "project:$it" }))
        assertTrue(Settings.canOrder(listOf("x".repeat(512))))
        assertFalse(Settings.canOrder(listOf("x".repeat(513))))
        assertFalse(Settings.canOrder(List(64) { "$it" + "é".repeat(256) }))
    }

    @Test
    fun onlyServersWithFolderOrderShareManualPositionsAndMode() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        val order = Settings.folderOrder
        val mode = Settings.folderOrderMode
        val kiln = computer().apply { features = features + FOLDER_ORDER }
        val first = "project:a\nshared:folder:atlas"
        kiln.savedSettings.keep(order.name, texts(first, "project:b"), NOW)
        kiln.savedSettings.keep(mode.name, text("manual"), NOW)
        meet(phone, "kiln", kiln)
        val old = computer().apply { features = features - FOLDER_ORDER }
        old.savedSettings.keep(mode.name, text("automatic"), NOW + 1000)
        meet(phone, "old", old)
        old.savedSettings.keep(order.name, texts("project:other"), NOW + 1000)
        old.emit(old.savedSettings.changed(order.name))
        quiet()
        assertEquals("manual", phone[mode])
        assertEquals(listOf(first, "project:b"), phone[order])
        phone[order] = listOf("project:b", first)
        phone[Settings.pinnedFolders] = listOf(first)
        quiet()
        assertEquals(texts("project:b", first), kiln.savedSettings[order.name])
        assertEquals(listOf(mapOf("sidebar.pinnedFolders" to texts(first))), old.puts())
        val restarted = phone(storage)
        assertEquals("manual", restarted[mode])
        assertEquals(listOf("project:b", first), restarted[order])
    }

    @Test
    fun aBrokenOrUnknownValueReadsAsTheDefaultAndStaysKept() = runTest {
        val storage =
            MemoryStorage()
                .earlier("theme", text("a later one"))
                .earlier(
                    "sidebar.pinnedFolders",
                    texts("project:b", "project:b", "shared:folder:a"),
                )
                .earlier("sidebar.order", texts("usage", "bots"))
        storage.texts["setting.newSession.fetchFirst"] = "{"
        val phone = phone(storage)
        assertEquals("system", phone[Settings.theme])
        assertTrue(phone[Settings.fetchFirst])
        assertEquals(listOf("project:b", "shared:folder:a"), phone[Settings.pinnedFolders])
        assertEquals(
            listOf("usage", "bots", "forge", "automations"),
            phone[Settings.sidebarOrder],
        )
        assertEquals(text("a later one"), storage.value("theme"))
        assertEquals(phone[Settings.dictationWith], null)
    }

    @Test
    fun severalQuickChangesGoOutAsOneMessageAndThenNothingMore() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        for (pause in listOf(600, 1200, 1800)) {
            phone[Settings.conversationPause] = pause
            advanceTimeBy(QUIET / 2)
        }
        assertEquals(emptyList<Any>(), kiln.puts())
        assertEquals(InStep.Exchanging, phone.inStep.value["kiln"])
        quiet()
        assertEquals(listOf(mapOf("conversation.pause" to JsonPrimitive(1800))), kiln.puts())
        assertEquals(InStep.Same, phone.inStep.value["kiln"])
        val calls = kiln.calls.size
        phone[Settings.conversationPause] = 1800
        advanceTimeBy(5.hours)
        assertEquals(calls, kiln.calls.size)
    }

    @Test
    fun aChangeElsewhereShowsAtOnceAndALaterOneHereWins() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        val kiln = computer()
        meet(phone, "kiln", kiln)
        val changed = mutableListOf<String>()
        phone.onChange(changed::add)
        kiln.savedSettings.keep(theme, dark, NOW + 60_000)
        kiln.emit(kiln.savedSettings.changed(theme))
        runCurrent()
        assertEquals("dark", phone[Settings.theme])
        assertEquals(listOf(theme), changed)
        phone[Settings.theme] = "light"
        assertEquals(1L, storage.stamp(theme)?.count)
        quiet()
        assertEquals(text("light"), kiln.savedSettings[theme])
    }

    @Test
    fun thePhoneAloneCarriesSettingsBetweenTwoComputersAlsoThoseItDoesNotHave() = runTest {
        assertTrue("theme.light" in SettingNames.everywhere)
        assertTrue("theme.dark" in SettingNames.everywhere)
        assertTrue("sidebar.projectOrder" in SettingNames.everywhere)
        assertEquals("Original", Settings.all["theme.light"]?.initial)
        assertEquals("Original", Settings.all["theme.dark"]?.initial)
        val phone = phone()
        val (forge, kiln) = computer() to computer()
        meet(phone, "forge", forge)
        meet(phone, "kiln", kiln)
        val carried =
            mapOf(
                "codeFont" to text("geist-mono"),
                "theme.light" to text("Paper"),
                "theme.dark" to text("Black"),
                "server.branchPrefix" to text("feat/"),
                "sessions.waitForEnd" to JsonPrimitive(true),
                "sidebar.projectOrder" to texts("garden", "kiln"),
                "later.version" to texts("any", "thing"),
            )
        for ((name, value) in carried) forge.savedSettings.keep(name, value, NOW)
        forge.emit(forge.savedSettings.changed(*carried.keys.toTypedArray()))
        quiet()
        assertTrue(phone[Settings.waitForEnd])
        for ((name, value) in carried) assertEquals(value, kiln.savedSettings[name])
        assertEquals(listOf(carried.keys), kiln.puts().map { it.keys })
        assertEquals(emptyList<Any>(), forge.puts())
    }

    @Test
    fun returnIsSharedButOpeningAtMyMessageStaysOnThisPhone() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        phone[Settings.openAtLastMessage] = true
        phone[Settings.returnKey] = "newline"
        quiet()
        assertEquals(listOf(mapOf("composer.returnKey" to text("newline"))), kiln.puts())
        kiln.savedSettings.keep("sessions.openAtLastMessage", JsonPrimitive(false), NOW + 60_000)
        kiln.savedSettings.keep("composer.returnKey", text("send"), NOW + 60_000)
        kiln.emit(kiln.savedSettings.changed("sessions.openAtLastMessage", "composer.returnKey"))
        runCurrent()
        assertTrue(phone[Settings.openAtLastMessage])
        assertEquals("send", phone[Settings.returnKey])
    }

    @Test
    fun whatStaysWithADeviceIsNeitherTakenNorCarried() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        val (forge, kiln) = computer() to computer()
        val layout =
            Json.parseToJsonElement("""[{"id":"usage","rows":[{"id":"context","shown":true}]}]""")
        forge.savedSettings.keep("messageTextSize", JsonPrimitive(20), NOW)
        forge.savedSettings.keep("session.summaryLayout", layout, NOW)
        forge.savedSettings.keep("dictation.cloud/0123456789ab", JsonPrimitive(true), NOW)
        meet(phone, "forge", forge)
        meet(phone, "kiln", kiln)
        quiet()
        assertNull(storage.value("messageTextSize"))
        assertNull(storage.value("session.summaryLayout"))
        assertEquals(emptyList<Any>(), kiln.puts())
    }

    @Test
    fun aChangeMadeOfflineAndAComputerThatWasOffCatchUp() = runTest {
        val storage = MemoryStorage()
        val (forge, kiln) = computer() to computer()
        val phone = phone(storage)
        meet(phone, "forge", forge)
        meet(phone, "kiln", kiln)
        kiln.drop()
        runCurrent()
        val last = NOW + testScheduler.currentTime
        assertEquals(InStep.NotConnected(last), phone.inStep.value["kiln"])
        forge.drop()
        runCurrent()
        phone[Settings.theme] = "dark"
        val restarted = phone(storage)
        meet(restarted, "forge", forge)
        forge.connect()
        runCurrent()
        assertEquals(dark, forge.savedSettings[theme])
        meet(restarted, "kiln", kiln)
        kiln.connect()
        runCurrent()
        assertEquals(dark, kiln.savedSettings[theme])
    }

    @Test
    fun aChangeWhileTheConnectionIsLostGoesOutWhenItIsBack() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        kiln.drop()
        runCurrent()
        phone[Settings.theme] = "dark"
        quiet()
        kiln.connect()
        runCurrent()
        assertEquals(dark, kiln.savedSettings[theme])
    }

    @Test
    fun aChoiceTakenAwayGoesOutToo() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        val name = Settings.dictationWith.name
        phone[Settings.dictationWith] = "cloud"
        quiet()
        assertEquals(text("cloud"), kiln.savedSettings[name])
        phone[Settings.dictationWith] = null
        quiet()
        assertEquals(JsonNull, kiln.savedSettings[name])
    }

    @Test
    fun aValueFromBeforeThereWereStampsLosesToAnyOtherAndADefaultIsNotSent() = runTest {
        val storage =
            MemoryStorage()
                .earlier(theme, dark)
                .earlier("conversation.read", text("full"))
                .earlier("newSession.fetchFirst", JsonPrimitive(false))
        val phone = phone(storage)
        val kiln = computer()
        kiln.savedSettings.keep("newSession.fetchFirst", JsonPrimitive(true), 0, by = "0")
        meet(phone, "kiln", kiln)
        assertEquals(listOf(mapOf(theme to dark)), kiln.puts())
        assertTrue(checkNotNull(storage.stamp(theme)).lowest)
        assertTrue(phone[Settings.fetchFirst])
    }

    @Test
    fun aRefusedHubChangeIsReportedOnceWithoutRetrying() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        kiln.answers("savedSettings.put") {
            Json.parseToJsonElement(
                    """{"refused":[{"name":"hub.computer","reason":"Changing the hub would disconnect this device."}]}"""
                )
                .jsonObject
        }
        val hub = "11111111-0000-4000-8000-000000000000"
        phone[Settings.hub] = hub
        quiet()
        advanceTimeBy(1.hours)
        runCurrent()
        assertEquals(InStep.Refused(1), phone.inStep.value["kiln"])
        assertEquals(listOf(mapOf(Settings.hub.name to text(hub))), kiln.puts())
    }

    @Test
    fun whatAComputerRefusesIsCountedAndAFailedExchangeIsTriedAgain() = runTest {
        val phone = phone()
        val kiln = computer()
        meet(phone, "kiln", kiln)
        kiln.savedSettings.full = setOf(theme)
        phone[Settings.theme] = "dark"
        quiet()
        assertEquals(InStep.Refused(1), phone.inStep.value["kiln"])
        kiln.savedSettings.full = emptySet()
        kiln.failNext("savedSettings.put", "busy", "Later.")
        phone[Settings.theme] = "light"
        quiet()
        assertTrue(phone.inStep.value["kiln"] is InStep.Failed)
        advanceTimeBy(5.seconds + 1.milliseconds)
        runCurrent()
        assertEquals(InStep.Same, phone.inStep.value["kiln"])
        assertEquals(text("light"), kiln.savedSettings[theme])
    }

    @Test
    fun switchedOffThePhoneSendsAndTakesNothingAndOnAgainItCatchesUp() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        val kiln = computer()
        meet(phone, "kiln", kiln)
        phone.shareWithOthers(false)
        val calls = kiln.calls.size
        phone[Settings.fetchFirst] = false
        kiln.savedSettings.keep(theme, dark, NOW)
        kiln.emit(kiln.savedSettings.changed(theme))
        quiet()
        assertEquals("system", phone[Settings.theme])
        assertEquals(calls, kiln.calls.size)
        assertEquals(InStep.Off, phone.inStep.value["kiln"])
        assertFalse(phone(storage).sharing.value)
        phone.shareWithOthers(true)
        quiet()
        assertEquals("dark", phone[Settings.theme])
        assertEquals(JsonPrimitive(false), kiln.savedSettings["newSession.fetchFirst"])
    }

    @Test
    fun aServerWithoutTheFeatureIsAskedNothing() = runTest {
        val phone = phone()
        val kiln = computer(keeps = false)
        meet(phone, "kiln", kiln)
        phone[Settings.theme] = "dark"
        quiet()
        assertEquals(InStep.OldServer, phone.inStep.value["kiln"])
        assertEquals(emptyList<Any>(), kiln.calls.filter { "ettings" in it.method })
    }

    @Test
    fun aClockYearsAheadIsNamedAndItsChangeTakenNowhere() = runTest {
        val phone = phone()
        val kiln = computer()
        kiln.savedSettings.keep(theme, dark, NOW + SettingStamp.MAX_AHEAD_MS * 900)
        meet(phone, "kiln", kiln)
        assertEquals("system", phone[Settings.theme])
        assertEquals(InStep.Clock, phone.inStep.value["kiln"])
    }

    @Test
    fun joiningTellsOnceThatChoicesChangedAndUndoBringsThemBackAndStopsSharing() = runTest {
        val storage =
            MemoryStorage()
                .earlier(theme, text("light"))
                .earlier("conversation.read", text("first"))
        val phone = phone(storage)
        val kiln = computer()
        kiln.savedSettings.keep(theme, dark, NOW - 1000)
        kiln.savedSettings.keep("codeFont", text("inter"), NOW - 1000)
        kiln.savedSettings.keep("conversation.read", text("full"), NOW - 1000)
        meet(phone, "kiln", kiln)
        assertEquals("dark", phone[Settings.theme])
        assertTrue(phone.joinedToTell.value)
        assertTrue(phone(storage).joinedToTell.value)
        phone[Settings.conversationPause] = 600
        phone.undoJoined()
        assertEquals("light", phone[Settings.theme])
        assertEquals("first", phone[Settings.conversationRead])
        assertEquals(600, phone[Settings.conversationPause])
        assertNull(storage.value("codeFont"))
        assertFalse(phone.sharing.value)
        assertFalse(phone.joinedToTell.value)
    }

    @Test
    fun joiningSaysNothingWhenNoOwnChoiceChangedOrAfterItWasRead() = runTest {
        val phone = phone()
        val kiln = computer()
        kiln.savedSettings.keep(theme, dark, NOW - 1000)
        meet(phone, "kiln", kiln)
        assertFalse(phone.joinedToTell.value)
        val other = phone(MemoryStorage().earlier(theme, text("light")))
        meet(other, "kiln", kiln)
        assertTrue(other.joinedToTell.value)
        other.dismissJoined()
        val forge = computer()
        forge.savedSettings.keep(theme, text("light"), NOW + 60_000)
        meet(other, "forge", forge)
        assertEquals("light", other[Settings.theme])
        assertFalse(other.joinedToTell.value)
    }

    @Test
    fun whatAnEarlierVersionKeptMovesOnceAndGivesWayToWhatIsThere() = runTest {
        val storage = MemoryStorage().earlier(theme, dark)
        val phone = phone(storage)
        phone.moveEarlier("reading") {
            this[Settings.theme] = "light"
            this[Settings.fetchFirst] = false
            this[Settings.dictationWith] = null
        }
        assertEquals("dark", phone[Settings.theme])
        assertFalse(phone[Settings.fetchFirst])
        assertNull(storage.stamp("newSession.fetchFirst"))
        assertNull(storage.value("dictation.with"))
        phone[Settings.fetchFirst] = true
        phone(storage).moveEarlier("reading") { this[Settings.sidebarBots] = false }
        assertNull(storage.value("sidebar.bots"))
    }

    @Test
    fun aComputerChosenEarlierIsGivenToTheSettingsThatFollowIt() = runTest {
        val storage = MemoryStorage()
        val phone = phone(storage)
        phone.copyWhereMissing("dictation.computer", listOf("dictation.modelComputer"))
        assertNull(storage.value("dictation.modelComputer"))
        val kiln = computer()
        kiln.savedSettings.keep("dictation.computer", text("session"), NOW)
        kiln.savedSettings.keep("dictation.cloudComputer", JsonNull, NOW)
        meet(phone, "kiln", kiln)
        phone.copyWhereMissing(
            "dictation.computer",
            listOf("dictation.modelComputer", "dictation.cloudComputer"),
        )
        assertEquals(text("session"), storage.value("dictation.modelComputer"))
        assertEquals(JsonNull, storage.value("dictation.cloudComputer"))
    }

    @Test
    fun aChangeByAnotherDeviceIsNewUntilItIsSeen() = runTest {
        val watched = listOf(Settings.dictationWith, Settings.dictationService)
        val storage = MemoryStorage()
        val phone = phone(storage)
        val kiln = computer()
        meet(phone, "kiln", kiln)
        phone[Settings.dictationWith] = "model"
        assertFalse(phone.changedElsewhere(watched))
        phone.markSeen(watched, "the computer")
        kiln.savedSettings.keep("dictation.with", text("cloud"), NOW + 60_000)
        kiln.emit(kiln.savedSettings.changed("dictation.with"))
        runCurrent()
        assertTrue(phone.changedElsewhere(watched))
        assertEquals("the computer", phone(storage).seenBeside)
        phone.markSeen(watched, "Groq")
        assertFalse(phone.changedElsewhere(watched))
    }

    @Test
    fun whichValuesAreForEveryDeviceIsTheSameInEveryApp() {
        for (example in syncExamples.list("forEveryDevice")) {
            val name = (example.getValue("name") as JsonPrimitive).content
            assertEquals(
                name,
                example["everywhere"],
                JsonPrimitive(isForEveryDevice(name, example.getValue("value"))),
            )
        }
    }

    @Test
    fun whatWasSharedAboutAProjectThatNoComputerHasGoesForEveryDevice() = runTest {
        val old = NOW - 40.days.inWholeMilliseconds
        val names = "server.projectNames"
        val storage = MemoryStorage()
        for ((key, at) in
            listOf("a.example/atlas" to old, "a.example/maps" to old, "x" to NOW)) storage.texts[
                "setting.$names/$key"] =
            """{"value":"Atlas","stamp":{"at":$at,"count":0,"by":"d"}}"""
        val phone = phone(storage)
        phone.forgetUnusedProjects(setOf("a.example/maps"))
        runCurrent()
        assertEquals(JsonNull, storage.value("$names/a.example/atlas"))
        assertEquals(text("Atlas"), storage.value("$names/a.example/maps"))
        assertEquals(text("Atlas"), storage.value("$names/x"))
        assertTrue(checkNotNull(storage.stamp("$names/a.example/atlas")).at >= NOW)
    }

    @Test
    fun changesStillGoOutAfterCorrectingTheClock() = runTest {
        var now = NOW + 3.days.inWholeMilliseconds
        val phone = SharedSettings(MemoryStorage(), backgroundScope) { now }.apply { load() }
        val kiln = computer()
        meet(phone, "kiln", kiln)
        phone[Settings.theme] = "dark"
        quiet()
        assertEquals(dark, kiln.savedSettings[theme])
        now = NOW
        phone[Settings.theme] = "light"
        quiet()
        assertEquals(text("light"), kiln.savedSettings[theme])
    }
}
