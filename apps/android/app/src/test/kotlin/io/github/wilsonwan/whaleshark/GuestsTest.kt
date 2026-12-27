package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Guests
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

internal const val SHELF_SERVER = "11111111-1111-4111-8111-111111111111"
private const val FIRST = "AAAAAAAAAAAAAAAA"
private const val SECOND = "BBBBBBBBBBBBBBBB"
private const val PUBLIC_NAME = "whaleshark-guests.kite.ts.net"
private const val DAY = 24 * 60 * 60_000L

class GuestsTest : ShellFixture() {
    private var on = true
    private var links = emptyList<JsonObject>()
    private var outside: JsonObject? = outside()

    private fun outside(
        to: String = "here",
        state: String = "off",
        signedIn: Boolean = false,
        more: JsonObjectBuilder.() -> Unit = {},
    ) = buildJsonObject {
        put("to", to)
        put("is", state)
        putJsonArray("notes") {}
        put("signedIn", signedIn)
        more()
    }

    private fun link(name: String, id: String = FIRST, session: String = "s1", watching: Int = 0) =
        buildJsonObject {
            put("id", id)
            put("session", session)
            put("name", name)
            put("scope", "new")
            put("lasts", "day")
            put("suggest", false)
            put("madeAt", 1)
            put("until", System.currentTimeMillis() + DAY)
            put("openedAt", JsonNull)
            put("lastSeenAt", JsonNull)
            put("watching", watching)
        }

    private fun state() = buildJsonObject {
        put("on", on)
        put("links", JsonArray(links))
        outside?.let { put("outside", it) }
    }

    private fun made(id: String) = buildJsonObject {
        put("link", link("Maren", id))
        put("address", "http://127.0.0.1:43117/#$id.word")
    }

    private suspend fun TestScope.open(
        vararg features: String = arrayOf(Hub.FEATURE, Guests.FEATURE, Guests.LOANS),
        hub: Boolean = true,
    ): FakeMachine {
        val fake = shelfMachine(*features)
        val nothing = JsonObject(emptyMap())
        fake.answers("guests.subscribe") { state() }
        for (method in listOf("switch", "outside", "lookAgain", "stop")) fake.answers(
            "guests.$method"
        ) {
            nothing
        }
        fake.answers("guests.make") { made(FIRST) }
        fake.answers("guests.renew") { made(SECOND) }
        openList(fake)
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shell.machines.value?.single()?.serverId == SHELF_SERVER
        }
        if (hub) compose.runOnIdle { app.hub.choice.choose(SHELF_SERVER) }
        flush()
        return fake
    }

    private suspend fun TestScope.tells(fake: FakeMachine) {
        fake.emit(Event(Guests.CHANGED, state()))
        flush()
    }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun FakeMachine.sent(method: String) =
        calls.filter { it.method == "guests.$method" }.map { it.params.jsonObject }

    private fun TestScope.press(name: String) {
        tag(name).reach().performClick()
        flush()
    }

    private fun TestScope.share() {
        more("s1")
        press("menu-share")
    }

    @Test
    fun aLinkIsMadeInTheSheetAndGivenOn() = runTest {
        val fake = open()
        share()
        text("Opens on shelf only").assertExists()
        text("They cannot write, answer or open files.").assertExists()
        text(Guests.HIDING).assertExists()
        press("share-guide")
        awaitTag("guide-guests.md")
        leaveGuide("guests.md")
        press("share-make")
        text("Give a name, so that you know later whose link it is.").assertExists()
        assertEquals(0, fake.sent("make").size)
        tag("share-name").performTextInput(" Maren ")
        text("Give a name").assertDoesNotExist()
        press("share-ALL")
        press("share-WEEK")
        val held = fake.hold("guests.make")
        press("share-make")
        text("Making the link…").assertIsNotEnabled()
        held.complete(Unit)
        flush()
        val sent = fake.sent("make").single()
        assertEquals(
            listOf("s1", "Maren", "all", "week"),
            listOf("session", "name", "scope", "lasts").map { sent[it]?.jsonPrimitive?.content },
        )
        text("Link for Maren").assertExists()
        val address = "http://127.0.0.1:43117/#$FIRST.word"
        tag("made-link").assertTextEquals(address)
        press("made-copy")
        val board = app.getSystemService(ClipboardManager::class.java)
        assertEquals(address, board.primaryClip?.getItemAt(0)?.text)
        press("made-share")
        val chooser = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        assertEquals(address, send?.getStringExtra(Intent.EXTRA_TEXT))
        dismissSheet()
        share()
        tag("made-link").assertDoesNotExist()
        press("share-name-Maren")
        tag("share-name").assertTextContains("Maren")
        assertControls()
    }

    private fun assertEnded() {
        tag("made-link").assertDoesNotExist()
        tag("made-copy").assertDoesNotExist()
        tag("made-share").assertDoesNotExist()
        text("This link has ended.").assertExists()
    }

    @Test
    fun aLinkTakenBackElsewhereDisappearsFromTheOpenSheet() = runTest {
        val fake = open()
        share()
        tag("share-name").performTextInput("Maren")
        press("share-make")
        links = listOf(link("Maren"))
        tells(fake)
        tag("made-link").assertTextContains("#$FIRST.word", substring = true)
        links = listOf(link("Maren", SECOND))
        tells(fake)
        assertEnded()
    }

    @Test
    fun aMadeLinkOutlivesTurningThePhone() = runTest {
        open()
        share()
        tag("share-name").performTextInput("Maren")
        press("share-make")
        compose.activityRule.scenario.recreate()
        awaitTag("made-link")
        tag("made-link").assertTextContains("#$FIRST.word", substring = true)
    }

    @Test
    fun aRefusalIsSaidAndTheFormStays() = runTest {
        val fake = open()
        fake.failNext("guests.make", "conflict", "Maren has a link already.")
        share()
        tag("share-name").performTextInput("Maren")
        press("share-make")
        text("Maren has a link already.").assertExists()
        tag("share-name").assertTextContains("Maren")
        assertTrue(app.hub.desk.names.used.isEmpty())
    }

    @Test
    fun theLinksAreSwitchedOnRightInTheSheet() = runTest {
        on = false
        val fake = open()
        share()
        text("Guest links are switched off.").assertExists()
        press("share-help")
        assertEquals(JsonPrimitive(true), fake.sent("switch").single()["on"])
        on = true
        tells(fake)
        tag("share-name").assertExists()
    }

    @Test
    fun aStepOfTailscaleLeadsToTheSettings() = runTest {
        outside = outside("anyone", "step") { put("text", "Sign in to Tailscale.") }
        open()
        share()
        text("Sign in to Tailscale.").assertExists()
        press("share-help")
        tag("share-help").assertDoesNotExist()
        tag("guests-way").assertIsDisplayed().assertTextEquals("Sign in to Tailscale.")
    }

    @Test
    fun theSheetOffersTheHubReportedByTheComputer() = runTest {
        open(hub = false)
        share()
        text("You have not chosen one yet.").assertExists()
        press("share-help")
        tag("hub-use").assertIsOff()
        text("shelf · Reached").assertExists()
        tag("guests").assertDoesNotExist()
    }

    @Test
    fun anOlderServerShowsNothingOfGuests() = runTest {
        open(Hub.FEATURE)
        more("s1")
        tag("menu-Details").assertExists()
        tag("menu-share").assertDoesNotExist()
        dismissSheet()
        openSettings("hub-guests")
        flush()
        tag("guests").assertDoesNotExist()
    }

    @Test
    fun theEyeListsTheGuestsAndTakesALinkBack() = runTest {
        val fake = open()
        tap("session-s1")
        flush()
        tag("session-guests").assertDoesNotExist()
        links = listOf(link("Maren"), link("Ada", SECOND, watching = 1), link("Kim", session = "s"))
        tells(fake)
        tag("session-guests").assert(hasContentDescription("2 guests can look in, watching now"))
        press("session-guests")
        text("Who can look in").assertExists()
        tag("guest-$FIRST").assert(hasAnyDescendant(hasText("Not opened yet", substring = true)))
        tag("guest-$SECOND").assert(hasAnyDescendant(hasText("Watching now", substring = true)))
        text("Kim").assertDoesNotExist()
        assertControls()
        tag("guest-take-$SECOND").assert(hasContentDescription("Take back the link of Ada"))
        press("guest-take-$SECOND")
        tag("confirm").assertDoesNotExist()
        assertEquals(JsonPrimitive(SECOND), fake.sent("stop").single()["link"])
        links = listOf(link("Maren"))
        tells(fake)
        tag("guest-$SECOND").assertDoesNotExist()
        press("guest-renew-$FIRST")
        tag("made-link").assertTextContains("#$SECOND.word", substring = true)
        links = listOf(link("Maren", SECOND))
        tells(fake)
        text("tap New link again").assertExists()
        links = emptyList()
        tells(fake)
        assertEnded()
        text("Nobody can look in now.").assertExists()
        dismissSheet()
        tag("session-guests").assertDoesNotExist()
    }

    @Test
    fun theListMarksOnlyASessionThatIsWatchedNow() = runTest {
        val fake = open()
        links = listOf(link("Maren"))
        tells(fake)
        tag("session-s1")
            .assert(hasContentDescription("a guest watches now", substring = true).not())
        links = listOf(link("Maren", watching = 2))
        tells(fake)
        tag("session-s1").assert(hasContentDescription("a guest watches now", substring = true))
    }

    @Test
    @Config(
        qualifiers = "w412dp-h860dp-mdpi",
        shadows = [org.robolectric.shadows.ShadowNativeHardwareRenderer::class],
    )
    fun tailscaleShowsTheHubAndFollowsSignInEvenWhenLinksAreOff() = runTest {
        val fake = open()
        openSettings("hub-tailscale")
        flush()
        text("Signed out on shelf").assertExists()
        hubPicture("tailscale")
        press("tailscale-sign-in")
        tag("guests-first").assertExists()
        press("guests-go-on")
        assertEquals(JsonPrimitive("network"), fake.sent("outside").single()["to"])
        on = false
        outside = outside(signedIn = true)
        tells(fake)
        text("Signed in on shelf").assertExists()
        tag("guests-sign-out").assertExists()
        tag("tailscale-guests").assertExists()
        outside = null
        tells(fake)
        text("Update the server on shelf for Tailscale").assertExists()
        tag("guests-sign-out").assertDoesNotExist()
    }

    private suspend fun TestScope.renewInSettings(): FakeMachine {
        links = listOf(link("Maren"))
        val fake = open()
        openSettings("hub-guests")
        flush()
        press("guest-renew-$FIRST")
        links = listOf(link("Maren", SECOND))
        tells(fake)
        tag("made-link").assertTextContains("#$SECOND.word", substring = true)
        return fake
    }

    @Test
    fun settingsShowWhenTheLastRenewedLinkEnds() = runTest {
        val fake = renewInSettings()
        links = emptyList()
        tells(fake)
        assertEnded()
    }

    @Test
    fun switchingOffElsewhereEndsTheRenewedLinkInSettings() = runTest {
        val fake = renewInSettings()
        on = false
        tells(fake)
        assertEnded()
        tag("guest-$SECOND").assertDoesNotExist()
        tag("guests-to-here").assertDoesNotExist()
        links = emptyList()
        tells(fake)
        assertEnded()
    }

    @Test
    fun theSettingsLeadThroughTheFirstChoice() = runTest {
        on = false
        val fake = open()
        openSettings("hub-guests")
        flush()
        tag("guests-to-here").assertDoesNotExist()
        press("guests-on")
        assertEquals(JsonPrimitive(true), fake.sent("switch").single()["on"])
        on = true
        tells(fake)
        tag("guests-to-here").reach().assertIsSelected().assertTextContains("On shelf")
        press("guests-to-network")
        tag("guests-first").assert(hasText("Strangers", substring = true).not())
        press("guests-to-anyone")
        tag("guests-first").assertTextContains("Strangers can then reach", substring = true)
        assertEquals("nothing is sent before the person goes on", 0, fake.sent("outside").size)
        press("guests-go-on")
        assertEquals(JsonPrimitive("anyone"), fake.sent("outside").single()["to"])
        tag("guests-first").assertDoesNotExist()
        outside = outside("anyone", "busy") { put("text", "Fetching the program…") }
        tells(fake)
        tag("guests-way").assertTextEquals("Fetching the program…")
        outside =
            outside("anyone", "step") {
                put("text", "Sign in to Tailscale.")
                put("link", "https://login.tailscale.com/a/example")
            }
        tells(fake)
        assertControls()
        press("guests-step")
        assertEquals(
            "https://login.tailscale.com/a/example",
            shadowOf(app).nextStartedActivity.dataString,
        )
        outside =
            outside("anyone", "step", signedIn = true) {
                put("text", "The name stands in public lists for good.")
                put("confirm", PUBLIC_NAME)
            }
        tells(fake)
        tag("guests-name").assertTextEquals(PUBLIC_NAME)
        tag("guests-not-now").assertExists()
        press("guests-use-name")
        assertEquals(JsonPrimitive(PUBLIC_NAME), fake.sent("outside").last()["name"])
    }

    @Test
    fun theWayInSaysHowItStandsAndSigningOutIsAskedOnce() = runTest {
        val fake = open()
        outside = outside("anyone", "stopped") { put("text", "The program does not answer.") }
        tells(fake)
        openSettings("hub-guests")
        flush()
        tag("guests-sign-out").assertDoesNotExist()
        press("guests-guide")
        awaitTag("guide-guests.md")
        leaveGuide("guests.md")
        press("guests-again")
        assertEquals(1, fake.sent("lookAgain").size)
        links = listOf(link("Maren"))
        outside =
            outside("anyone", "on", signedIn = true) {
                put("name", PUBLIC_NAME)
                putJsonArray("notes") {
                    addJsonObject {
                        put("text", "That can take up to 10 minutes.")
                        put("act", false)
                    }
                }
            }
        tells(fake)
        tag("guests-way").assertTextEquals("Open at $PUBLIC_NAME")
        tag("guests-note").assertTextEquals("That can take up to 10 minutes.")
        text("Another choice ends the links below.").assertExists()
        tag("guest-$FIRST").assertExists()
        press("guests-to-network")
        assertEquals(
            "the program is there already, so nothing is explained again",
            JsonPrimitive("network"),
            fake.sent("outside").single()["to"],
        )
        press("guest-tailscale")
        text("Signed in on shelf").assertExists()
        press("guests-sign-out")
        text("Every guest link ends now.").assertExists()
        press("cancel")
        assertEquals(1, fake.sent("outside").size)
        press("guests-sign-out")
        press("confirm")
        assertEquals(JsonPrimitive(true), fake.sent("outside").last()["forget"])
    }

    private fun TestScope.pressNotice(id: String) {
        val subject = NoticeSubject(id, NoticeAbout.GUEST)
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", subject))) }
        flush()
    }

    @Test
    fun aPressedNoticeOpensTheGuestsOfItsSession() = runTest {
        links = listOf(link("Maren"))
        open()
        pressNotice(FIRST)
        tag("conversation").assertExists()
        text("Who can look in").assertExists()
        tag("guest-$FIRST").assertExists()
    }

    @Test
    fun aPressedNoticeLeavesTheSheetThatIsOpen() = runTest {
        links = listOf(link("Maren"))
        open()
        share()
        tag("share-name").assertExists()
        pressNotice(FIRST)
        tag("share-name").assertDoesNotExist()
        tag("guest-$FIRST").assertExists()
        pressNotice("switch")
        text("Who can look in").assertDoesNotExist()
        tag("guests").assertExists()
    }

    @Test
    fun aNoticeOfAGuestWhoIsGoneOpensTheSettings() = runTest {
        open()
        pressNotice(SECOND)
        tag("guests").assertExists()
        assertNull(app.hub.desk.asked)
    }

    @Test
    @Config(qualifiers = "w900dp-h800dp")
    fun aWideWindowShowsTheSheetToo() = runTest {
        open()
        share()
        tag("share-name").assertIsDisplayed()
        assertControls()
    }
}

internal fun TestScope.shelfMachine(vararg features: String): FakeMachine {
    val machine = buildJsonObject {
        put("id", "server")
        put("seq", 5)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", "shelf")
            put("hostName", "shelf")
            put("icon", "")
            put("serverId", SHELF_SERVER)
        }
    }
    val fake =
        FakeMachine(
            backgroundScope,
            listOf(FakeMachine.project(), FakeMachine.session("s1"), machine),
        )
    fake.features += features
    fake.answers("hub.subscribe") {
        buildJsonObject {
            put("hub", SHELF_SERVER)
            putJsonArray("members") {}
            putJsonArray("removed") {}
        }
    }
    return fake
}
