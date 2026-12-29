package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.ThreadAct.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ThreadActsTest {
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private val acts
        get() = machine.missions.threads

    private val shop = ScriptedMissions.id("shop")
    private val cart = ScriptedMissions.id("cart")
    private val pay = ScriptedMissions.id("pay")
    private val both = listOf(MISSION_THREAD_EDITS, MISSION_THREAD_NAMES)

    private fun member(
        name: String,
        part: String?,
        state: String = "idle",
        more: JsonObjectBuilder.() -> Unit = {},
    ) =
        FakeMachine.session(name).sessionData {
            put("title", "The $part")
            put("state", state)
            if (part != null)
                putJsonObject("mission") {
                    put("id", shop)
                    put("part", ScriptedMissions.id(part))
                }
            more()
        }

    private fun JsonObjectBuilder.asks(kind: String) =
        putJsonObject("request") {
            put("id", "r")
            put("kind", kind)
            put("seq", 1)
            put("at", 1)
        }

    private suspend fun TestScope.start(
        features: List<String> = both,
        archivedAt: Long? = null,
        own: JsonObject = member("one", "cart"),
        listed: JsonObject = thread("cart", "The cart", "idle", "one"),
        vararg others: JsonObject,
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), own, member("two", "pay")) + others,
            )
        fake.missions(
            fake.missions.add(
                "shop",
                parts =
                    listOf(
                        part("cart", "The cart", "working", session = "one"),
                        part("pay", "The pay", "working", session = "two"),
                    ),
                archivedAt = archivedAt,
            )
        )
        fake.features += features
        fake.connect()
        fake.change(listed)
        fake.change(thread("pay", "The pay", "idle", "two"))
        val worker = StandardTestDispatcher(testScheduler)
        machine = MachineSessions(fake, "test", backgroundScope, MutableStateFlow(null), worker)
        testScheduler.runCurrent()
    }

    private fun now(id: String = cart) = machine.threadNow(shop, id)!!

    private fun offers(id: String = cart) = acts.offers(now(id))

    private fun TestScope.act(act: ThreadAct, id: String = cart) {
        acts.act(act, shop, id)
        testScheduler.runCurrent()
    }

    private fun sent() =
        fake.params("missions.changeThread").map { params ->
            params.getValue("thread").jsonPrimitive.content to
                params.getValue("resolved").jsonPrimitive.boolean
        }

    @Test
    fun anOpenThreadOffersEverythingButToOpenItAgain() = runTest {
        start()
        assertEquals(listOf(RESOLVE, RENAME, PIN, UNREAD), offers())
        assertNull(now().hold)
        fake.change(
            member("one", "cart") {
                put("pinnedAt", 4)
                put("unread", true)
            }
        )
        testScheduler.runCurrent()
        assertEquals(listOf(RESOLVE, RENAME, UNPIN, READ), offers())
    }

    @Test
    fun aResolvedThreadCanBeOpenedAgainAndNamed() = runTest {
        start(listed = thread("cart", "The cart", "resolved", "one"))
        assertEquals(listOf(REOPEN, RENAME), offers())
    }

    @Test
    fun whatHasNoSessionOrWasPutAwayOffersNothing() = runTest {
        start()
        for (listed in
            listOf(
                thread("cart", "The cart", "suggested"),
                thread("cart", "The cart", "queued"),
                thread("cart", "The cart", "resolved"),
                thread("cart", "The cart", "archived", "one"),
            )) {
            fake.change(listed)
            testScheduler.runCurrent()
            assertEquals(emptyList<ThreadAct>(), offers())
        }
        fake.change(thread("cart", "The cart", "idle", "one"))
        fake.change(member("one", "cart") { put("archivedAt", 5) })
        testScheduler.runCurrent()
        assertEquals(emptyList<ThreadAct>(), offers())
    }

    @Test
    fun anArchivedProjectOffersNothing() = runTest {
        start(archivedAt = 9)
        assertEquals(emptyList<ThreadAct>(), offers())
        act(RESOLVE)
        assertEquals(emptyList<Any>(), sent())
    }

    @Test
    fun anOlderServerOffersOnlyWhatItAnnounces() = runTest {
        start(features = emptyList())
        assertEquals(listOf(PIN, UNREAD), offers())
        act(PIN)
        assertEquals(pinSession("one", true).params, fake.params("sessions.pin").single())
        fake.change(thread("cart", "The cart", "resolved", "one"))
        testScheduler.runCurrent()
        assertEquals(emptyList<ThreadAct>(), offers())
    }

    @Test
    fun withoutAConnectionNothingIsSent() = runTest {
        start()
        fake.disconnect(MachineState.Idle)
        testScheduler.runCurrent()
        assertEquals(
            "what it could do is still shown",
            listOf(RESOLVE, RENAME, PIN, UNREAD),
            offers(),
        )
        act(RESOLVE)
        assertEquals("Could not resolve \u201cThe cart\u201d. Not connected.", acts.failure)
        assertNull(acts.done)
    }

    @Test
    fun workKeepsAThreadOpenAlsoThatOfASubagent() = runTest {
        start()
        val works =
            listOf(
                member("one", "cart", "working"),
                member("one", "cart") {
                    putJsonObject("queue") {
                        put("count", 1)
                        put("version", 1)
                    }
                },
            )
        for (own in works) {
            fake.change(own)
            testScheduler.runCurrent()
            assertEquals(ThreadHold.WORKS, now().hold)
            assertTrue("it is shown but off", RESOLVE in offers())
        }
        fake.change(member("one", "cart"))
        val below = member("below", null, "working") { put("parent", "one") }
        fake.change(below)
        testScheduler.runCurrent()
        assertEquals(ThreadHold.WORKS, now().hold)
        assertNull("another thread is free", now(pay).hold)
        act(RESOLVE)
        assertEquals(
            "Could not resolve \u201cThe cart\u201d. " +
                "It is still at work. Stop it first, or wait.",
            acts.failure,
        )
        assertEquals(emptyList<Any>(), sent())
        fake.change(
            member("below", null, "working") {
                put("parent", "one")
                put("archivedAt", 3)
            }
        )
        testScheduler.runCurrent()
        assertNull(now().hold)
    }

    @Test
    fun onlyAQuestionDoesNotKeepAThreadOpen() = runTest {
        start(own = member("one", "cart", "needs-you") { asks("approval") })
        assertEquals(ThreadHold.ASKS, now().hold)
        act(RESOLVE)
        assertEquals(
            "Could not resolve \u201cThe cart\u201d. " +
                "It asks for something else first. Answer that, or stop it.",
            acts.failure,
        )
        fake.change(member("one", "cart", "needs-you") { asks("question") })
        testScheduler.runCurrent()
        assertNull(now().hold)
        act(RESOLVE)
        assertNull(acts.failure)
        assertEquals(listOf(cart to true), sent())
        assertTrue((acts.done as ThreadDone.Resolved).closedQuestion)
    }

    @Test
    fun resolvingCanBeTakenBack() = runTest {
        start()
        act(RESOLVE)
        assertTrue(now().resolved)
        assertEquals("Resolved \u201cThe cart\u201d.", acts.done?.text)
        assertFalse((acts.done as ThreadDone.Resolved).closedQuestion)
        acts.undo()
        testScheduler.runCurrent()
        assertFalse(now().resolved)
        assertNull(acts.done)
        assertEquals(listOf(cart to true, cart to false), sent())
    }

    @Test
    fun theOfferToTakeItBackGoesWhenTheThreadIsOpenAgain() = runTest {
        start()
        act(RESOLVE)
        fake.resolveThread(cart, false)
        testScheduler.runCurrent()
        assertNull(acts.done)
        act(RESOLVE)
        val first = acts.done
        act(RESOLVE, pay)
        assertNotSame(first, acts.done)
        assertEquals("only the last one", pay, acts.done?.thread)
        assertTrue(acts.done!!.order > first!!.order)
    }

    @Test
    fun aSecondPressWaitsWhileAnotherThreadCanBeChanged() = runTest {
        start()
        val gate = fake.hold("missions.changeThread")
        act(RESOLVE)
        assertTrue(acts.busy(cart))
        act(RESOLVE)
        act(PIN)
        act(PIN, pay)
        assertEquals(1, sent().size)
        assertEquals(1, fake.params("sessions.pin").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(now().resolved)
        assertFalse(acts.busy(cart))
    }

    @Test
    fun aPinnedThreadKeepsItsPinWhileItIsResolved() = runTest {
        start()
        act(PIN)
        assertEquals(UNPIN, offers().find { it in pinsThread })
        act(RESOLVE)
        assertTrue(offers().none { it in pinsThread })
        act(REOPEN)
        assertEquals(UNPIN, offers().find { it in pinsThread })
        assertNull("nothing is said", acts.done)
        act(UNPIN)
        assertEquals(PIN, offers().find { it in pinsThread })
    }

    @Test
    fun eachRefusalNamesTheThreadAndTheReason() = runTest {
        start()
        val words = "The server says why."
        for (code in listOf("not_found", "session_archived", "not_allowed", "storage_full")) {
            fake.failNext("missions.changeThread", code, words)
            act(RESOLVE)
            val told = acts.failure.orEmpty()
            assertTrue(told, told.startsWith("Could not resolve \u201cThe cart\u201d. "))
            assertTrue(told, told.length > "Could not resolve \u201cThe cart\u201d. ".length)
            assertNull(acts.done)
            assertFalse(now().resolved)
        }
        fake.failNext("missions.changeThread", "session_busy", words)
        act(RESOLVE)
        assertEquals(
            "Could not resolve \u201cThe cart\u201d. ${ThreadHold.WORKS.words}",
            acts.failure,
        )
        acts.dismissFailure()
        assertNull(acts.failure)
    }

    @Test
    fun aLostAnswerAsksToLookFirst() = runTest {
        start()
        fake.hold("missions.changeThread")
        act(RESOLVE)
        fake.drop()
        testScheduler.runCurrent()
        assertEquals(
            "Could not resolve \u201cThe cart\u201d. " +
                "The connection was lost. Check before you try again.",
            acts.failure,
        )
        assertFalse(acts.busy(cart))
    }

    @Test
    fun aNewNameIsAlsoThatOfTheThread() = runTest {
        start(features = both + CHECKED_SESSION_ACTIONS)
        acts.rename(shop, cart, "The basket", "The cart")
        testScheduler.runCurrent()
        val sent = fake.params("sessions.rename").single()
        assertEquals("The basket", sent.getValue("title").jsonPrimitive.content)
        assertEquals("The cart", sent.getValue("expected").jsonPrimitive.content)
        assertTrue(acts.naming!!.done)
        assertEquals("The basket", now().title)
        assertNull("a typed name needs no message", acts.done)
    }

    @Test
    fun aNameThatWasChangedElsewhereIsNotReplaced() = runTest {
        start()
        acts.rename(shop, cart, "The basket", "An older name")
        testScheduler.runCurrent()
        assertFalse(acts.naming!!.done)
        fake.failNext("sessions.rename", "session_busy", "Busy")
        acts.rename(shop, cart, "The basket", "The cart")
        testScheduler.runCurrent()
        assertEquals("The name was changed in the meantime.", acts.naming!!.problem)
        assertEquals("The cart", now().title)
        assertEquals(1, fake.params("sessions.rename").size)
    }

    @Test
    fun aSuggestedNameCanBeTakenBack() = runTest {
        start(features = both + SUGGEST_NAME)
        assertFalse(SUGGEST in offers())
        fake.change(FakeMachine.settings("titleWriter" to JsonPrimitive("api")))
        testScheduler.runCurrent()
        assertFalse("nobody can write one", SUGGEST in offers())
        acts.apiReady = true
        assertTrue(SUGGEST in offers())
        fake.answers("sessions.suggestName") { buildJsonObject { put("title", "The basket") } }
        act(SUGGEST)
        assertEquals("Renamed to \u201cThe basket\u201d.", acts.done?.text)
        fake.change(member("one", "cart") { put("title", "The basket") })
        fake.change(thread("cart", "The basket", "idle", "one"))
        testScheduler.runCurrent()
        acts.undo()
        testScheduler.runCurrent()
        assertEquals("The cart", now().title)
        act(SUGGEST)
        fake.change(thread("cart", "Another name", "idle", "one"))
        testScheduler.runCurrent()
        assertNull(acts.done)
        acts.undo()
        testScheduler.runCurrent()
        assertEquals("the name of somebody else stays", 1, fake.params("sessions.rename").size)
    }

    @Test
    fun aMarkIsSentForTheSessionOfTheThread() = runTest {
        start()
        act(UNREAD)
        assertEquals(1, fake.params("sessions.markUnread").size)
        assertNull(acts.failure)
        assertNull(acts.done)
    }

    @Test
    fun earlierSessionsOfAThreadAreNewestFirst() = runTest {
        start(
            others =
                arrayOf(
                    member("before", "cart") { put("lastActivity", 5) },
                    member("first", "cart") {
                        put("lastActivity", 3)
                        put("archivedAt", 4)
                    },
                    member("below", null) { put("parent", "one") },
                )
        )
        val earlier = machine.shownDirectory().earlierSessions(shop, cart, "one").map { it.id }
        assertEquals("before", earlier.first())
        assertFalse("one" in earlier || "below" in earlier || "two" in earlier)
    }
}
