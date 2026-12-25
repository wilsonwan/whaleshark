package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SESSION = "7Qm1Zr0bT5yXv2Lk9Wd3Ha"
private const val LINK = "Zr0bT5yXv2Lk9Wd3"
private const val LOAN = "m1Zr0bT5yXv2Lk9W"
private const val APP = "0123456789ab"
private const val PUBLIC = "whaleshark-guests.kite.ts.net"

class GuestsTest {
    private val methods = ExportedExamples.table("methods")

    private fun params(method: String) = methods.obj(method).objects("params")

    private fun results(method: String) = methods.obj(method).objects("result")

    private val states by lazy {
        results("guests.subscribe").map { Guests.subscribe().method.result(it) }
    }

    private fun JsonObject.withApp() = JsonObject(this + ("by" to JsonPrimitive(APP)))

    private fun choice(name: String, lasts: GuestTime = GuestTime.DAY) =
        GuestChoice(SESSION, name, GuestScope.ALL, lasts)

    @Test
    fun everyCallIsMadeAsInTheExamples() {
        assertEquals(params("guests.subscribe").single(), Guests.subscribe().params)
        assertEquals(
            params("guests.switch").map { it.withApp() },
            listOf(true, false).map { Guests.switch(it, APP).params },
        )
        assertEquals(
            params("guests.outside").map { it.withApp() },
            listOf(
                    Guests.outside(GuestAudience.ANYONE, APP),
                    Guests.outside(GuestAudience.ANYONE, APP, PUBLIC),
                    Guests.outside(GuestAudience.HERE, APP, forget = true),
                )
                .map { it.params },
        )
        assertEquals(params("guests.lookAgain").single(), Guests.lookAgain().params)
        val (own, _, lent) = params("guests.make")
        assertEquals(own, Guests.make(choice("Ada"), null).params)
        val lamp = (lent.getValue("from").jsonObject.getValue("computer") as JsonPrimitive).content
        assertEquals(lent, Guests.make(choice("Edsger"), GuestSource(lamp, LOAN)).params)
        assertEquals(
            params("guests.renew"),
            listOf(null, LOAN).map { Guests.renew(LINK, it).params },
        )
        assertEquals(
            params("guests.lend"),
            listOf(
                Guests.lend(choice("Edsger")).params,
                Guests.lend(choice("Edsger", GuestTime.WEEK), renews = LOAN).params,
            ),
        )
        assertEquals(params("guests.takeBack").single(), Guests.takeBack(LOAN).params)
        assertEquals(params("guests.stop").single(), Guests.stop(LINK).params)
    }

    @Test
    fun everyStateIsRead() {
        assertEquals(
            listOf(false, false, true, true, true, true, true, false),
            states.map { it.on },
        )
        assertEquals("Only the hub can share sessions with guests.", states[1].closed)
        assertEquals(
            listOf(GuestWay.OFF, GuestWay.STEP, GuestWay.STEP, GuestWay.ON),
            states.mapNotNull { it.outside?.way },
        )
        assertEquals("https://login.tailscale.com/a/example", states[3].outside?.link)
        assertEquals(PUBLIC, states[4].outside?.confirm)
        assertEquals(PUBLIC, states[5].outside?.name)
        assertEquals(listOf(false), states[5].outside?.notes?.map { it.act })
        val (watched, broken, lent) = states[6].links
        assertEquals(1L, watched.watching)
        assertEquals(1765451280000, watched.openedAt)
        assertNull(broken.openedAt)
        assertNotNull(broken.problem)
        assertEquals(LOAN, lent.from?.loan)
        assertEquals(listOf(true, false), states[7].loans.map { it.used })
    }

    @Test
    fun aMadeLinkAndALoanAreRead() {
        val made = Guests.make(choice("Ada"), null).method.result(results("guests.make").single())
        assertTrue(made.address.startsWith("http://127.0.0.1:43117/#$LINK."))
        assertEquals("Ada", made.link.choice.name)
        val lent = Guests.lend(choice("Edsger")).method.result(results("guests.lend").single())
        assertEquals(LOAN, lent)
    }

    @Test
    fun aStepLeadsOnlyToAPageOfTailscale() {
        fun outside(link: String) =
            JsonObject(
                results("guests.subscribe")[3].let { state ->
                    val outside = state.getValue("outside").jsonObject
                    state + ("outside" to JsonObject(outside + ("link" to JsonPrimitive(link))))
                }
            )
        val method = Guests.subscribe().method
        method.result(outside("https://tailscale.com/kb/1"))
        for (link in
            listOf(
                "http://login.tailscale.com/a",
                "https://login.tailscale.com.example.org/a",
                "https://example.org/https://tailscale.com/",
                "intent://tailscale.com/",
            )) assertThrows(JsonReadException::class.java) { method.result(outside(link)) }
        assertNull(Guests.changed(Event(Guests.CHANGED, outside("https://example.org/"))))
    }

    @Test
    fun aNameIsTakenWithoutSpacesAroundIt() {
        assertEquals("Maren", Guests.nameOf("  Maren "))
        assertNull(Guests.nameOf("   "))
        assertEquals(60, Guests.nameOf("a".repeat(80))?.length)
    }
}
