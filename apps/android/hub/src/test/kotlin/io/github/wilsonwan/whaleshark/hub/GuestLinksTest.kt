package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.GuestAudience
import io.github.wilsonwan.whaleshark.protocol.GuestChoice
import io.github.wilsonwan.whaleshark.protocol.GuestScope
import io.github.wilsonwan.whaleshark.protocol.GuestTime
import io.github.wilsonwan.whaleshark.protocol.Guests
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val APP = "0123456789ab"
private const val FIRST = "AAAAAAAAAAAAAAAA"
private const val SECOND = "BBBBBBBBBBBBBBBB"
private const val LOAN = "CCCCCCCCCCCCCCCC"
private const val NEXT_LOAN = "DDDDDDDDDDDDDDDD"

private val maren = GuestChoice("s", "Maren", GuestScope.NEW, GuestTime.DAY)

private fun link(id: String, more: String = "", watching: Int = 0) =
    """{"id":"$id","session":"s","name":"Maren","scope":"new","lasts":"day","suggest":false,"madeAt":1,"until":9,"openedAt":null,"lastSeenAt":null,"watching":$watching$more}"""

private fun lentFrom(computer: String, loan: String = LOAN) =
    ""","from":{"computer":"$computer","loan":"$loan"}"""

private fun loan(id: String = LOAN, used: Boolean = true, watching: Int = 0) =
    """{"id":"$id","session":"s","name":"Maren","scope":"new","lasts":"day","until":9,"used":$used,"watching":$watching}"""

private fun made(id: String) = """{"link":${link(id)},"address":"http://127.0.0.1:1/#$id.word"}"""

class GuestLinksTest {
    private class Computer(test: TestScope, val id: String) {
        val fake = FakeMachine(test.backgroundScope)
        var links = emptyList<String>()
        var loans = emptyList<String>()

        init {
            fake.features = listOf(Guests.FEATURE, Guests.LOANS)
            fake.answers("guests.subscribe") { state() }
            for (method in listOf("switch", "outside", "lookAgain", "stop", "takeBack")) fake
                .answers("guests.$method") { json("{}") }
            fake.answers("guests.make") { json(made(FIRST)) }
            fake.answers("guests.renew") { json(made(SECOND)) }
            fake.answers("guests.lend") {
                json("""{"loan":${loan(if ("renews" in it) NEXT_LOAN else LOAN, used = false)}}""")
            }
        }

        fun state(): JsonObject =
            json(
                """{"on":true,"links":[${links.joinToString()}],"loans":[${loans.joinToString()}]}"""
            )

        suspend fun tell() = fake.emit(Event(Guests.CHANGED, state()))

        fun calls(method: String) =
            fake.calls.filter { it.method == "guests.$method" }.map { it.params }

        fun own() = OwnComputer("at-$id", id, id, fake) { WayThere(emptyList(), emptyList()) }
    }

    private class Home(test: TestScope, val choice: HubChoice) {
        val kiln = Computer(test, KILN)
        val lamp = Computer(test, LAMP)
        val links = GuestLinks(test.backgroundScope, choice) { APP }
        val picture
            get() = links.picture.value

        fun update() = links.update(listOf(kiln, lamp).map { it.own() })
    }

    private suspend fun TestScope.home(connected: Boolean = true): Home {
        val home = Home(this, choice().first)
        home.choice.choose(KILN)
        if (connected) {
            home.kiln.fake.connect()
            home.lamp.fake.connect()
        }
        home.update()
        testScheduler.runCurrent()
        return home
    }

    private fun <T> value(result: SessionResult<T>) = (result as SessionResult.Success).value

    private fun <T> problem(result: SessionResult<T>) = (result as SessionResult.Failure).message

    @Test
    fun theHubTellsWhoCanLookInAndWhoWatchesNow() = runTest {
        val home = home()
        assertEquals(emptyList<Guest>(), home.picture.guests)
        home.kiln.links = listOf(link(FIRST), link(SECOND, lentFrom(LAMP), watching = 2))
        home.lamp.loans = listOf(loan(watching = 2))
        home.lamp.tell()
        home.kiln.tell()
        testScheduler.runCurrent()
        val (own, lent) = home.picture.guests
        assertEquals(
            "a loan that the hub knows is no guest of its own",
            2,
            home.picture.guests.size,
        )
        assertEquals(SessionAt("at-$KILN", "s"), own.at)
        assertEquals(SessionAt("at-$LAMP", "s"), lent.at)
        assertEquals(setOf(SessionAt("at-$LAMP", "s")), home.picture.watched)
        assertTrue(lent.isOf(SECOND) && lent.isOf(LOAN) && !lent.isOf(FIRST))
    }

    @Test
    fun aLoanStandsForItsLinkWhileTheHubIsAway() = runTest {
        val home = home()
        home.kiln.links = listOf(link(SECOND, lentFrom(LAMP)))
        home.lamp.loans = listOf(loan(), loan(NEXT_LOAN, used = false))
        home.lamp.tell()
        home.kiln.tell()
        testScheduler.runCurrent()
        home.kiln.fake.drop()
        testScheduler.runCurrent()
        val guest = home.picture.guests.single()
        assertNull(guest.link)
        assertNull(home.picture.atHub)
        assertEquals("a new link needs the hub", AWAY, problem(home.links.renew(guest)))
        value(home.links.takeBack(guest))
        assertEquals(json("""{"loan":"$LOAN"}"""), home.lamp.calls("takeBack").single())
    }

    @Test
    fun aLinkToASessionOfTheHubNeedsNoLoan() = runTest {
        val home = home()
        val link = value(home.links.make(KILN, maren))
        assertEquals("http://127.0.0.1:1/#$FIRST.word", link.address)
        assertEquals("Maren", link.name)
        assertEquals(json(params(null)), home.kiln.calls("make").single())
        assertEquals(0, home.kiln.calls("lend").size + home.lamp.calls("lend").size)
    }

    @Test
    fun removalBeforeDisconnectEndsTheLinkEvenWhileTheSheetIsInTheBackground() = runTest {
        val home = home()
        val made = value(home.links.make(KILN, maren))
        home.kiln.links = listOf(link(FIRST))
        home.kiln.tell()
        testScheduler.runCurrent()
        home.kiln.links = emptyList()
        home.kiln.tell()
        testScheduler.runCurrent()
        home.kiln.fake.drop()
        testScheduler.runCurrent()
        assertNull(home.picture.atHub)
        assertTrue(made.ended.value)
    }

    private fun params(from: String?) =
        """{"session":"s","name":"Maren","scope":"new","lasts":"day","suggest":false,${from.orEmpty()}"files":false}"""

    @Test
    fun aSessionOfAnotherComputerIsLentToTheHubFirst() = runTest {
        val home = home()
        value(home.links.make(LAMP, maren))
        assertEquals(1, home.lamp.calls("lend").size)
        val from = """"from":{"computer":"$LAMP","loan":"$LOAN"},"""
        assertEquals(json(params(from)), home.kiln.calls("make").single())
        assertEquals(0, home.lamp.calls("takeBack").size)
    }

    @Test
    fun aLoanThatNoLinkCameToUseIsTakenBack() = runTest {
        val home = home()
        home.kiln.fake.failNext("guests.make", "limit_reached", "There are ten links already.")
        val problem = problem(home.links.make(LAMP, maren))
        assertTrue(problem, "ten links" in problem)
        testScheduler.runCurrent()
        assertEquals(json("""{"loan":"$LOAN"}"""), home.lamp.calls("takeBack").single())
    }

    @Test
    fun aNewLinkGoesOnFromTheLoanOfTheOldOne() = runTest {
        val home = home()
        home.kiln.links = listOf(link(FIRST), link(SECOND, lentFrom(LAMP)))
        home.kiln.tell()
        testScheduler.runCurrent()
        val (own, lent) = home.picture.guests
        value(home.links.renew(own))
        value(home.links.renew(lent))
        assertEquals(
            listOf(
                json("""{"link":"$FIRST"}"""),
                json("""{"link":"$SECOND","loan":"$NEXT_LOAN"}"""),
            ),
            home.kiln.calls("renew"),
        )
        val lend = home.lamp.calls("lend").single() as JsonObject
        assertEquals("\"$LOAN\"", "${lend["renews"]}")
        value(home.links.takeBack(own))
        assertEquals(json("""{"link":"$FIRST"}"""), home.kiln.calls("stop").single())
    }

    @Test
    fun theHubHearsWhoChangedWhomTheLinksAreFor() = runTest {
        val home = home()
        value(home.links.switchOn(true))
        value(home.links.letIn(GuestAudience.ANYONE, "whaleshark-guests.kite.ts.net"))
        value(home.links.signOut())
        value(home.links.lookAgain())
        assertEquals(json("""{"on":true,"by":"$APP"}"""), home.kiln.calls("switch").single())
        assertEquals(
            listOf(
                json(
                    """{"to":"anyone","name":"whaleshark-guests.kite.ts.net","forget":false,"by":"$APP"}"""
                ),
                json("""{"to":"here","forget":true,"by":"$APP"}"""),
            ),
            home.kiln.calls("outside"),
        )
        assertEquals(1, home.kiln.calls("lookAgain").size)
        assertEquals(0, home.lamp.calls("switch").size)
    }

    @Test
    fun anOlderServerIsToldFromOneThatIsAway() = runTest {
        val home = home(connected = false)
        home.lamp.fake.features = emptyList()
        home.lamp.fake.connect()
        testScheduler.runCurrent()
        assertEquals(setOf(LAMP), home.picture.old)
        assertEquals(emptySet<String>(), home.picture.computers.keys)
        assertEquals(0, home.lamp.calls("subscribe").size)
        assertEquals(AWAY, problem(home.links.make(LAMP, maren)))
    }

    @Test
    fun theNamesUsedBeforeComeLatestFirst() = runTest {
        val storage = MemoryStorage()
        val names = GuestNames(storage).also { it.load() }
        for (name in listOf("Maren", "Ada", "Maren")) names.use(name)
        assertEquals(listOf("Maren", "Ada"), GuestNames(storage).also { it.load() }.used)
        repeat(20) { names.use("Guest $it") }
        assertEquals(12, names.used.size)
    }
}
