package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.hub.Guest
import io.github.wilsonwan.whaleshark.hub.GuestComputer
import io.github.wilsonwan.whaleshark.hub.GuestPicture
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.protocol.GuestAudience
import io.github.wilsonwan.whaleshark.protocol.GuestChoice
import io.github.wilsonwan.whaleshark.protocol.GuestLink
import io.github.wilsonwan.whaleshark.protocol.GuestScope
import io.github.wilsonwan.whaleshark.protocol.GuestState
import io.github.wilsonwan.whaleshark.protocol.GuestTime
import io.github.wilsonwan.whaleshark.protocol.GuestWay
import io.github.wilsonwan.whaleshark.protocol.GuestsOutside
import io.github.wilsonwan.whaleshark.protocol.HubLink
import io.github.wilsonwan.whaleshark.protocol.HubState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE
private const val NOW = 100 * HOUR

class GuestWordsTest {
    private val names = mapOf("hub" to "shelf", "other" to "kiln")

    private fun state(
        on: Boolean = true,
        closed: String? = null,
        outside: GuestsOutside? = null,
    ) = GuestState(on, closed, emptyList(), outside, emptyList())

    private fun outside(to: GuestAudience, way: GuestWay, text: String? = null) =
        GuestsOutside(to, way, text, null, null, null, emptyList(), signedIn = false)

    private fun picture(state: GuestState? = state(), lends: Boolean = true) =
        GuestPicture(
            "hub",
            mapOf(
                "hub" to GuestComputer("a", state, lends),
                "other" to GuestComputer("b", state(on = false), lends),
            ),
        )

    private fun GuestPicture.help(computer: String = "hub", hubs: HubPicture = HubPicture()) =
        obstacle(computer, hubs, names::get)?.help

    private fun joined(link: String) =
        HubPicture(
            mapOf(
                "other" to
                    HubState(
                        "hub",
                        null,
                        null,
                        HubLink(null, link, null, null, null),
                        null,
                        null,
                        emptyList(),
                    )
            )
        )

    @Test
    fun aLinkIsOfferedWhereTheServersCanMakeOne() {
        assertTrue(picture().canShare("hub"))
        assertTrue(picture().canShare("other"))
        assertFalse(picture().canShare(null))
        assertFalse("its server is too old", picture().canShare("third"))
        assertTrue("the hub itself lends nothing", picture(lends = false).canShare("hub"))
        assertFalse(picture(lends = false).canShare("other"))
        val away = picture().run { copy(computers = computers - "hub") }
        assertTrue("the sheet says that the hub is away", away.canShare("other"))
        assertFalse("the hub is too old", away.copy(old = setOf("hub")).canShare("other"))
        assertTrue("the sheet leads to a hub", away.copy(hub = null).canShare("other"))
    }

    @Test
    fun whatIsMissingIsSaidWithTheOneThingThatHelps() {
        assertEquals(GuestHelp.CHOOSE_HUB, picture().copy(hub = null).help())
        val away = picture().run { copy(computers = computers - "hub") }
        assertEquals(GuestHelp.CONNECT, away.help("other"))
        assertTrue(
            away.obstacle("other", HubPicture(), names::get)!!.text.startsWith("shelf is your hub")
        )
        assertTrue(
            away.obstacle("other", HubPicture()) { null }!!.text.startsWith("Your hub makes")
        )
        assertEquals(GuestHelp.SEE_HUB, picture(state(closed = "Not here.")).help())
        assertEquals(GuestHelp.SWITCH_ON, picture(state(on = false)).help())
        val step = outside(GuestAudience.ANYONE, GuestWay.STEP, "Sign in to Tailscale.")
        val stepped = picture(state(outside = step))
        assertEquals(GuestHelp.GO_ON, stepped.help())
        assertEquals(
            "Sign in to Tailscale.",
            stepped.obstacle("hub", HubPicture(), names::get)?.text,
        )
        val stopped = outside(GuestAudience.NETWORK, GuestWay.STOPPED)
        assertEquals(GuestHelp.GO_ON, picture(state(outside = stopped)).help())
        assertEquals(GuestHelp.SEE_HUB, picture().help("other", joined("refused")))
        assertNull(picture().help("other", joined(HubLink.REACHED)))
        assertNull(picture().help())
        val ready = outside(GuestAudience.ANYONE, GuestWay.READY)
        assertNull(picture(state(outside = ready)).help())
        assertNull("nothing is said before the hub told", picture(state = null).help())
    }

    private fun guest(openedAt: Long? = null, watching: Boolean = false, until: Long = NOW): Guest {
        val choice = GuestChoice("s", "Maren", GuestScope.NEW, GuestTime.DAY)
        val link = GuestLink("id", choice, null, until, openedAt, 0, null)
        return Guest("id", choice, null, "hub", until, openedAt, watching, null, link)
    }

    @Test
    fun aGuestStandsInAFewWords() {
        assertEquals("Not opened yet", guest().standing(NOW))
        assertEquals("Opened 5m ago", guest(NOW - 5 * MINUTE).standing(NOW))
        assertEquals("Watching now", guest(NOW - HOUR, watching = true).standing(NOW))
        assertEquals(
            "The hub is not connected to this app",
            guest().copy(link = null).standing(NOW),
        )
        fun ending(rest: Long) = guest(until = NOW + rest).ending(NOW)
        assertEquals("Ends in a moment", ending(-MINUTE))
        assertEquals("Ends in 59m", ending(59 * MINUTE))
        assertEquals("Ends in 1h", ending(HOUR))
        assertEquals("Ends in 24h", ending(24 * HOUR - 10))
        assertEquals("Ends in 7d", ending(7 * 24 * HOUR))
    }
}
