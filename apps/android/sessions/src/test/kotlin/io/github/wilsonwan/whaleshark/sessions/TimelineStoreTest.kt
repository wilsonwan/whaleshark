package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.Cursor
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

internal val TimelineStore.view
    get() = snapshot.value
internal val FakeMachine.subscribes
    get() = calls("timeline.subscribe")
internal val FakeMachine.unsubscribes
    get() = calls("timeline.unsubscribe")

@OptIn(ExperimentalCoroutinesApi::class)
class TimelineStoreTest {
    @Test
    fun aSecondJumpWaitsForTheFirstPage() = runTest {
        val machine = fake(rows = (1..400).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        val gate = machine.hold("timeline.fetch")
        val first = async { store.loadTo(40) }
        settle()
        assertEquals(41L, machine.calls("timeline.fetch").single().number("before"))
        val second = async { store.loadTo(160) }
        settle()
        gate.complete(Unit)
        first.await()
        assertTrue(second.await())
        assertEquals(listOf(41L, 161L), machine.calls("timeline.fetch").map { it.number("before") })
        assertTrue(store.view.items.any { it.seq == 160L })
    }

    @Test
    fun jumpsDirectlyAndReadsBothWaysAcrossSparseHistory() = runTest {
        val rows = (1..3000).map { row(it * 3) }
        val machine = fake(rows = rows)
        val store = testActions(machine).open("s")
        settle()
        assertTrue(store.loadTo(180))
        assertTrue(machine.calls("timeline.fetch").size <= 2)
        assertTrue(store.view.items.any { it.seq == 180L })
        store.loadOlder()
        settle()
        assertEquals(3L, store.view.items.first().seq)
        machine.publish("s", row(9003))
        settle()
        val seen = store.view.items.map { it.seq }.toMutableList()
        while (store.view.newerUntil != null) {
            val last = seen.last()
            store.loadNewer()
            settle()
            val items = store.view.items.map { it.seq }
            assertEquals(items.distinct(), items)
            assertTrue(items.last() > last)
            seen.addAll(items.filter { it > last })
        }
        assertEquals((1..3001).map { it * 3L }, seen)
        assertTrue(store.view.current)
        store.loadOlder()
        settle()
        assertTrue(store.view.detached)
        repeat(4) {
            store.loadNewer()
            settle()
        }
        assertTrue(store.view.current)
        assertEquals((2002..3001).map { it * 3L }, store.view.items.map { it.seq })
    }

    @Test
    fun quickRepliesReplayBeforeTheFirstPageAndReplaceStaleRepliesOnReconnect() = runTest {
        val machine = fake(rows = listOf(row(1)))
        machine.drop()
        machine.features += "quick-replies"
        machine.connect()
        val actions = testActions(machine)
        val gate = machine.hold("timeline.subscribe")
        val store = actions.open("s")
        settle()
        suspend fun reply(text: String, complete: Boolean = true, session: String = "s") {
            machine.quickReply(session, "item-1", text, complete)
            settle()
        }
        reply("saved")
        gate.complete(Unit)
        settle()
        val replies = store.quickReplies
        assertEquals("saved", replies.value["item-1"]?.text)
        assertTrue(store.view.current)
        machine.drop()
        settle()
        val resumed = machine.hold("timeline.subscribe")
        machine.connect()
        settle()
        assertTrue("cursor" in machine.subscribes.last())
        assertTrue(replies.value.isEmpty())
        reply("saved while away")
        resumed.complete(Unit)
        settle()
        assertTrue(store.view.current)
        assertEquals("saved while away", replies.value["item-1"]?.text)
        reply("writing", false)
        assertEquals(false, replies.value["item-1"]?.complete)
        reply("finished")
        reply("elsewhere", session = "other")
        assertEquals("finished", replies.value["item-1"]?.text)
        assertEquals(true, replies.value["item-1"]?.complete)
        reply("")
        assertTrue(replies.value.isEmpty())
        assertNull(store.view.failure)
        assertEquals(1, store.view.items.size)
        machine.drop()
        machine.features = emptyList()
        machine.connect()
        settle()
        reply("unsupported")
        assertTrue(replies.value.isEmpty())
    }

    @Test
    fun pagingSurvivesLiveEditsAndCountsOnlyNewRows() = runTest {
        val machine = fake(rows = (1..60).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        val gate = machine.hold("timeline.fetch")
        machine.failNext("timeline.fetch", "busy", "busy")
        store.loadOlder()
        settle()
        assertTrue(store.view.loadingOlder)
        machine.publish("s", row(60, 61), row(62))
        settle()
        assertTrue(store.view.loadingOlder)
        gate.complete(Unit)
        settle()
        assertFalse(store.view.loadingOlder)
        machine.publish("s", row(1, 63))
        settle()
        assertEquals(TimelineRetry.PAGE, store.view.problem?.retry)
        store.loadOlder()
        settle()
        assertNull(store.view.problem)
        assertEquals(61, store.view.items.size)
        assertEquals(1L, store.view.appended)
        machine.emit(change(63, 64))
        settle()
        assertEquals(1L, store.view.appended)
    }

    @Test
    fun loadToFetchesMissingHistoryAfterAnEarlierItemChanges() = runTest {
        val machine = fake(rows = (1..120).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        assertEquals(71L, store.view.items.first().seq)
        machine.publish("s", row(3, 121))
        settle()
        assertEquals(3L, store.view.items.first().seq)
        val reached = async { store.loadTo(40) }
        settle()
        assertTrue(reached.await())
        assertEquals(listOf(71L), machine.calls("timeline.fetch").map { it.number("before") })
        assertTrue(store.view.items.any { it.seq == 40L })
    }

    @Test
    fun loadsOlderPagesUntilAnItemIsThere() = runTest {
        val machine = fake(rows = (1..200).map { row(it) })
        val store = testActions(machine).open("s")
        val reached = async { store.loadTo(60) }
        settle()
        assertTrue(reached.await())
        assertEquals(51L, store.view.items.first().seq)
        val pages = machine.calls("timeline.fetch")
        assertTrue(store.loadTo(100))
        assertEquals(pages, machine.calls("timeline.fetch"))
        machine.failNext("timeline.fetch", "busy", "busy")
        val failed = async { store.loadTo(1) }
        settle()
        assertFalse(failed.await())
        assertEquals(TimelineRetry.PAGE, store.view.problem?.retry)
    }

    private fun writing(rev: Int, text: String) =
        JsonObject(
            row(1, rev, text) +
                mapOf(
                    "kind" to JsonPrimitive("thinking"),
                    "streaming" to JsonPrimitive(true),
                )
        )

    private fun grew(previous: Int, seq: Int, added: String, after: Int, length: Int): Event {
        val whole = change(previous, seq)
        val grown =
            JsonObject(
                mapOf(
                    "item" to writing(seq, added),
                    "after" to JsonPrimitive(after),
                    "dropped" to JsonPrimitive(0),
                    "length" to JsonPrimitive(length),
                )
            )
        return Event(whole.name, whole.data.with("grown", JsonArray(listOf(grown))))
    }

    private val TimelineStore.text
        get() = (view.items.single().content as ItemContent.Thinking).text

    @Test
    fun addedTextGrowsTheItemWithoutReadingItAgain() = runTest {
        val machine = fake(rows = listOf(writing(1, "One")))
        val store = testActions(machine).open("s")
        settle()
        machine.emit(grew(1, 2, " two", after = 1, length = 7))
        machine.emit(grew(2, 3, " three", after = 2, length = 13))
        settle()
        assertEquals("One two three", store.text)
        assertEquals(1, machine.subscribes.size)
    }

    @Test
    fun textThatDoesNotFitIsReadAgainAndTheSecondTimeWholeUntilTheNextConnection() = runTest {
        val machine = fake(rows = listOf(writing(1, "One")))
        val lines = mutableListOf<String>()
        val store = testActions(machine, log = lines::add).open("s")
        settle()
        machine.emit(grew(1, 2, "?", after = 9, length = 4))
        settle()
        assertEquals("One", store.text)
        assertEquals(Cursor(machine.epoch, 1), store.view.cursor)
        assertEquals(2, machine.subscribes.size)
        assertTrue(machine.subscribes.none { "whole" in it })
        machine.publish("s", writing(2, "One two"))
        settle()
        machine.emit(grew(2, 3, "!", after = 2, length = 8))
        settle()
        assertEquals("One two!", store.text)
        machine.publish("s", writing(3, "One two!"))
        settle()
        for (misfit in 1..2) {
            assertTrue(lines.isEmpty())
            assertTrue(machine.subscribes.none { "whole" in it })
            machine.emit(grew(3, 4, "?", after = 9, length = 9))
            settle()
        }
        assertEquals(1, lines.size)
        assertFalse("One" in lines.single())
        assertEquals(JsonPrimitive(true), machine.subscribes.last()["whole"])
        machine.drop()
        settle()
        machine.connect()
        settle()
        assertFalse("whole" in machine.subscribes.last())
    }

    @Test
    fun steeringWhileReadingHistoryKeepsTheLiveTurnUntilTheNextQuestion() = runTest {
        val turn = JsonObject(mapOf("model" to JsonNull, "effort" to JsonNull))
        fun ask(seq: Int) = JsonObject(row(seq) + ("turn" to turn))
        fun steer(seq: Int) = JsonObject(row(seq) + ("continuesTurn" to JsonPrimitive(true)))
        val machine = fake(rows = (1..238).map { row(it) } + listOf(ask(239), steer(240)))
        val store = testActions(machine).open("s")
        settle()
        assertTrue(store.loadTo(40))
        assertEquals(listOf(239L, 240L), store.view.liveTurn?.map { it.seq })
        machine.publish("s", steer(241))
        settle()
        assertEquals(listOf(239L, 240L, 241L), store.view.liveTurn?.map { it.seq })
        machine.publish("s", ask(242))
        settle()
        assertEquals(listOf(242L), store.view.liveTurn?.map { it.seq })
        machine.publish("s", row(243))
        settle()
        assertEquals(listOf(243L), store.view.liveTurn?.map { it.seq })
    }

    @Test
    fun retrySubscriptionWhileReadingHistory() = runTest {
        val machine = fake(rows = (1..240).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        assertTrue(store.loadTo(40))
        machine.drop()
        settle()
        machine.failNext("timeline.subscribe", "busy", "busy")
        machine.connect()
        settle()
        assertEquals(TimelineRetry.SUBSCRIBE, store.view.problem?.retry)
        store.retrySubscription()
        settle()
        assertEquals(3, machine.subscribes.size)
        assertNull(store.view.problem)
        assertTrue(store.view.detached)
        assertEquals(40L, store.view.items.last().seq)
    }

    @Test
    fun retryDuringBackoffMakesJustOneCall() = runTest {
        val machine = fake()
        machine.failNext("timeline.subscribe", "busy", "busy")
        val store = testActions(machine).open("s")
        settle()
        assertEquals(TimelineRetry.SUBSCRIBE, store.view.problem?.retry)
        store.retrySubscription()
        store.retrySubscription()
        settle()
        assertTrue(store.view.current)
        advanceTimeBy(60000)
        assertEquals(2, machine.subscribes.size)
    }

    @Test
    fun changesBeforeLoadedHistoryDoNotSkipUnseenRowsAndFetchesCannotRace() = runTest {
        val machine = fake(rows = (1..120).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        assertTrue(store.view.current && store.view.older)
        assertEquals(71L, store.view.items.first().seq)
        machine.publish("s", row(3, 121))
        settle()
        assertEquals(3L, store.view.items.first().seq)
        val page = machine.hold("timeline.fetch")
        store.loadOlder()
        store.loadOlder()
        settle()
        assertEquals(71L, machine.calls("timeline.fetch").single().number("before"))
        machine.publish("s", row(25, 122))
        page.complete(Unit)
        settle()
        assertEquals(122L, store.view.items.single { it.seq == 25L }.rev)
        store.loadOlder()
        settle()
        assertEquals(21L, machine.calls("timeline.fetch").last().number("before"))
        assertEquals((1L..120L).toList(), store.view.items.map { it.seq })
        assertFalse(store.view.older)
        assertEquals(Cursor(machine.epoch, 122), store.view.cursor)
        machine.emit(change(122, 123, row(25, 99)))
        settle()
        assertEquals(122L, store.view.items.single { it.seq == 25L }.rev)
    }

    @Test
    fun aReplacementWhileDisconnectedInvalidatesTheDetachedPage() = runTest {
        for ((count, cut, more) in
            listOf(Triple(240, 30, false), Triple(240, 30, true), Triple(1050, 990, false))) {
            val machine = fake(rows = (1..count).map { row(it) })
            val store = testActions(machine).open("s")
            settle()
            if (count == 240) assertTrue(store.loadTo(40))
            else {
                repeat(20) {
                    store.loadOlder()
                    settle()
                }
                assertEquals(1, machine.unsubscribes.size)
            }
            assertTrue(store.view.detached)
            machine.drop()
            settle()
            val reconnect = machine.stall("timeline.subscribe")
            machine.connect()
            settle()
            machine.call(
                "sessions.send",
                JsonObject(
                    mapOf(
                        "session" to JsonPrimitive("s"),
                        "replaces" to JsonPrimitive("item-$cut"),
                        "text" to JsonPrimitive("replacement"),
                    )
                ),
            )
            if (more) machine.publish("s", *(244..303).map { row(it) }.toTypedArray())
            reconnect.complete(Unit)
            settle()
            assertTrue(store.view.current)
            assertTrue(store.view.items.last().seq > count)
            if (more) assertEquals((254L..303L).toList(), store.view.items.map { it.seq })
            else {
                val remaining = (1L until cut.toLong()).toList().takeLast(49)
                assertEquals(remaining, store.view.items.dropLast(1).map { it.seq })
            }
        }
    }

    @Test
    fun reconnectCatchesUpAndAnotherEpochKeepsLoadedHistory() = runTest {
        val machine = fake(rows = (1..101).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        store.loadOlder()
        settle()
        machine.drop()
        settle()
        assertFalse(store.view.current)
        assertEquals(100, store.view.items.size)
        machine.publish("s", row(20, 102), row(103))
        machine.connect()
        settle()
        assertTrue(store.view.older && store.view.current)
        assertEquals(101L, machine.subscribes.last().getValue("cursor").jsonObject.number("seq"))
        assertEquals(102L, store.view.items.single { it.seq == 20L }.rev)
        assertEquals(101, store.view.items.size)
        val oldPage = machine.hold("timeline.fetch")
        store.loadOlder()
        settle()
        machine.drop()
        machine.publish("s", row(20, 102, "after"), row(104))
        val recovery = machine.hold("timeline.fetch")
        machine.restart()
        settle()
        oldPage.complete(Unit)
        settle()
        assertEquals(104L, store.view.items.last().seq)
        assertTrue(store.view.current)
        machine.publish("s", row(21, 105), row(106))
        settle()
        assertEquals(106L, store.view.items.last().seq)
        recovery.complete(Unit)
        settle()
        assertEquals(Cursor("epoch-2", 106), store.view.cursor)
        assertEquals(105L, store.view.items.single { it.seq == 21L }.rev)
        assertEquals(1L, store.view.appended)
        assertEquals(2L, store.view.pageBoundary)
        val preserved = store.view.items.single { it.seq == 20L }
        assertEquals(102L, preserved.rev)
        assertEquals("after", (preserved.content as ItemContent.User).text)
        assertTrue(store.view.current)
    }

    @Test
    fun restartKeepsFollowingWhenTheWholeNewestPageIsNew() = runTest {
        val machine = fake(rows = (1..50).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        machine.drop()
        machine.publish("s", *(51..110).map { row(it) }.toTypedArray())
        val recovery = machine.hold("timeline.fetch")
        machine.restart()
        settle()
        assertTrue(store.view.current)
        assertEquals(110L, store.view.items.last().seq)
        recovery.complete(Unit)
        settle()
        assertEquals((1L..110L).toList(), store.view.items.map { it.seq })
        assertTrue(store.view.current)
    }

    @Test
    fun followingAgainReleasesRepliesBeforeHistoryReturns() = runTest {
        val machine = fake(rows = (1..100).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        store.loadOlder()
        settle()
        store.readingHistory = true
        val recovery = machine.hold("timeline.fetch")
        machine.restart()
        settle()
        machine.publish("s", row(101))
        settle()
        assertEquals(1L, store.view.pageBoundary)
        store.readingHistory = false
        settle()
        assertTrue(store.view.current)
        assertEquals(101L, store.view.items.last().seq)
        recovery.complete(Unit)
        settle()
        assertEquals(1L, store.view.pageBoundary)
        assertEquals(2, machine.calls("timeline.fetch").size)
    }

    @Test
    fun recoveryKeepsAutomaticPagingIdleWhileLiveChangesArrive() = runTest {
        val machine = fake(rows = (1..150).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        repeat(2) {
            store.loadOlder()
            settle()
        }
        val recovery = machine.hold("timeline.fetch")
        machine.restart()
        settle()
        machine.publish("s", row(151))
        settle()
        assertTrue(store.view.restoringHistory)
        recovery.complete(Unit)
        settle()
        assertFalse(store.view.restoringHistory)
        assertEquals(1L, store.view.pageBoundary)
        assertEquals(151L, store.view.items.last().seq)
    }

    @Test
    fun anotherRestartDiscardsUnfinishedRecovery() = runTest {
        val machine = fake(rows = (1..100).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        store.loadOlder()
        settle()
        val recovery = machine.hold("timeline.fetch")
        machine.restart()
        settle()
        assertEquals(51L, store.view.pageBoundary)
        machine.restart()
        settle()
        recovery.complete(Unit)
        settle()
        assertEquals(Cursor(machine.epoch, 100), store.view.cursor)
        assertEquals(51L, store.view.pageBoundary)
    }

    @Test
    fun heldEventsAreDroppedAppliedOrCauseOneCatchUpWithoutBlockingPing() = runTest {
        val machine = fake(rows = listOf(row(1)))
        val gate = machine.hold("timeline.subscribe")
        val store = testActions(machine).open("s")
        settle()
        machine.emit(change(0, 1, row(1, 99)))
        machine.publish("s", row(2))
        machine.emit(change(5, 6, row(6)))
        machine.emit(change(9, 10, row(10)))
        machine.call("ping", JsonObject(emptyMap()))
        assertEquals(1, machine.subscribes.size)
        assertFalse(store.view.current)
        gate.complete(Unit)
        settle()
        assertEquals(2, machine.subscribes.size)
        assertEquals(2L, machine.subscribes.last().getValue("cursor").jsonObject.number("seq"))
        assertEquals(listOf(1L, 2L), store.view.items.map { it.rev })
        assertTrue(store.view.current)
        machine.emit(change(0, 1, epoch = "different"))
        settle()
        assertEquals(3, machine.subscribes.size)
        assertEquals(Cursor(machine.epoch, 2), store.view.cursor)
        machine.emit(change(0, 1))
        settle()
        assertEquals(3, machine.subscribes.size)
    }

    @Test
    fun oldConnectionCannotDeliverItsHeldChangesAfterReconnect() = runTest {
        val machine = fake(rows = listOf(row(1)))
        val store = testActions(machine).open("s")
        settle()
        val gate = machine.hold("timeline.subscribe")
        machine.emit(change(4, 5))
        settle()
        machine.emit(change(1, 2, row(2)))
        machine.drop()
        settle()
        machine.connect()
        settle()
        gate.complete(Unit)
        settle()
        assertTrue(store.view.current)
        assertEquals(listOf(1L), store.view.items.map { it.seq })
        assertEquals(3, machine.subscribes.size)
    }

    @Test
    fun closeDuringSubscribeDoesNotUnsubscribeAnImmediateReopen() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val gate = machine.hold("timeline.subscribe")
        val old = actions.open("s")
        settle()
        old.close()
        val fresh = actions.open("s")
        settle()
        gate.complete(Unit)
        old.close()
        machine.publish("s", row(1))
        settle()
        assertEquals(TimelineSnapshot(), old.view)
        assertTrue(fresh.view.current)
        assertEquals(1L, fresh.view.items.single().seq)
        assertEquals(1, machine.unsubscribes.size)
        fresh.close()
        machine.emit(change(1, 2, row(2)))
        settle()
        assertEquals(TimelineSnapshot(), fresh.view)
        assertEquals(2, machine.unsubscribes.size)
    }

    @Test
    fun fifthStoreEvictsLeastRecentlyOpened() = runTest {
        val machine = fake((1..5).map { it.toString() })
        val actions = testActions(machine)
        val stores = (1..4).map { actions.open(it.toString()) }
        settle()
        assertTrue(stores.all { it.view.current })
        assertSame(stores.first(), actions.open("1"))
        actions.open("5")
        settle()
        assertEquals("2", machine.unsubscribes.single().string("session"))
        assertFalse(stores[1].view.current)
        assertEquals(5, machine.subscribes.size)
    }

    @Test
    fun openingALeftSessionReadsOnlyWhatChanged() = runTest {
        val machine = fake(rows = (1..60).map { row(it) })
        val actions = testActions(machine)
        val store = actions.open("s")
        settle()
        store.loadOlder()
        settle()
        store.leave()
        settle()
        assertEquals(1, machine.unsubscribes.size)
        machine.publish("s", row(61))
        settle()
        assertEquals(60, store.view.items.size)
        val gate = machine.hold("timeline.subscribe")
        assertSame(store, actions.open("s"))
        settle()
        assertEquals(60, store.view.items.size)
        assertFalse(store.view.current)
        gate.complete(Unit)
        settle()
        assertEquals(60L, machine.subscribes.last().getValue("cursor").jsonObject.number("seq"))
        assertEquals((1L..61L).toList(), store.view.items.map { it.seq })
        assertTrue(store.view.current)
    }

    @Test
    fun aLeftSessionStaysSilentWhileTheConnectionComesAndGoes() = runTest {
        val machine = fake(rows = listOf(row(1)))
        val actions = testActions(machine)
        actions.open("s").leave()
        val store = actions.open("s")
        settle()
        store.leave()
        machine.drop()
        settle()
        machine.connect()
        settle()
        val calls = machine.subscribes.size
        machine.publish("s", row(2))
        settle()
        assertEquals(calls, machine.subscribes.size)
        actions.open("s")
        settle()
        assertEquals(2, store.view.items.size)
    }

    @Test
    fun leftSessionsAreForgottenOnRequest() = runTest {
        val machine = fake(rows = listOf(row(1)))
        val actions = testActions(machine)
        val left = actions.open("s")
        settle()
        left.leave()
        actions.forgetLeft()
        assertEquals(TimelineSnapshot(), left.view)
        val open = actions.open("s")
        settle()
        actions.forgetLeft()
        assertFalse("cursor" in machine.subscribes.last())
        assertEquals(1, open.view.items.size)
    }

    @Test
    fun terminalFailuresStopEvenOnReconnect() = runTest {
        for (code in listOf("not_found", "too_many_subscriptions")) {
            val machine = fake()
            machine.failNext("timeline.subscribe", code, "x".repeat(500))
            val store = testActions(machine).open("s")
            settle()
            machine.drop()
            machine.connect()
            advanceTimeBy(60000)
            settle()
            assertEquals("x".repeat(300), store.view.failure)
            assertFalse(store.view.current)
            assertEquals(1, machine.subscribes.size)
        }
    }

    @Test
    fun retryWaitsDoubleResetAfterSuccessAndStopOnClose() = runTest {
        val machine = fake()
        fun failNext() = machine.failNext("timeline.subscribe", "busy", "busy")
        failNext()
        val store = testActions(machine) { 0.0 }.open("s")
        settle()
        for ((index, wait) in
            listOf(1000L, 2000L, 4000L, 8000L, 16000L, 30000L, 30000L).withIndex()) {
            if (index < 6) failNext()
            advanceTimeBy(wait)
            assertEquals(index + 1, machine.subscribes.size)
            settle()
            assertEquals(index + 2, machine.subscribes.size)
        }
        assertTrue(store.view.current)
        assertNull(store.view.failure)
        failNext()
        machine.emit(change(7, 8))
        settle()
        assertFalse(store.view.current)
        advanceTimeBy(1000)
        settle()
        assertTrue(store.view.current)
        failNext()
        machine.emit(change(9, 10))
        settle()
        store.close()
        val total = machine.subscribes.size
        advanceTimeBy(60000)
        settle()
        assertEquals(total, machine.subscribes.size)
    }

    @Test
    fun cancellingTheOwnerCancelsSubscriptionRetries() = runTest {
        val machine = fake()
        val scope = CoroutineScope(backgroundScope.coroutineContext + Job())
        machine.failNext("timeline.subscribe", "later", "wait")
        testActions(machine, scope).open("s")
        settle()
        scope.cancel()
        advanceTimeBy(30000)
        settle()
        assertEquals(1, machine.subscribes.size)
    }

    @Test
    fun highestRevisionWinsInEveryPageEventAndCatchUpOrder() = runTest {
        for (order in listOf("PEC", "PCE", "CPE", "CEP", "ECP", "EPC")) {
            val machine = fake(rows = (1..51).map { row(it) })
            val link =
                object : MachineLink by machine {
                    override suspend fun call(method: String, params: JsonObject): JsonObject {
                        val result = machine.call(method, params)
                        return when {
                            method == "timeline.fetch" ->
                                result.with("items", JsonArray(listOf(row(1, 70))))
                            method == "timeline.subscribe" && "cursor" in params ->
                                result
                                    .with("items", JsonArray(listOf(row(1, 60))))
                                    .with("reset", JsonPrimitive(false))
                                    .with("older", JsonPrimitive(false))
                                    .with("seq", JsonPrimitive(90))
                            else -> result
                        }
                    }
                }
            val store = testActions(link).open("s")
            settle()
            val page = machine.hold("timeline.fetch")
            store.loadOlder()
            settle()
            var best = 0L
            for (action in order) {
                val seq = checkNotNull(store.view.cursor).seq.toInt()
                val revision =
                    when (action) {
                        'P' -> {
                            page.complete(Unit)
                            70L
                        }
                        'C' -> {
                            machine.emit(change(seq + 1, seq + 2))
                            60L
                        }
                        else -> {
                            machine.emit(change(seq, seq + 1, row(1, 80)))
                            80L
                        }
                    }
                best = maxOf(best, revision)
                settle()
                assertEquals(order, best, store.view.items.single { it.seq == 1L }.rev)
            }
            assertEquals(51, store.view.items.size)
            assertFalse(store.view.older)
        }
    }

    @Test
    fun aResetSupersedesAPageOnTheSameConnection() = runTest {
        val machine = fake(rows = (1..51).map { row(it) })
        var cancelled = false
        val link =
            object : MachineLink by machine {
                override suspend fun call(method: String, params: JsonObject): JsonObject {
                    val result =
                        try {
                            machine.call(method, params)
                        } catch (e: CancellationException) {
                            if (method == "timeline.fetch") cancelled = true
                            throw e
                        }
                    if (method != "timeline.subscribe" || "cursor" !in params) return result
                    return result
                        .with("reset", JsonPrimitive(true))
                        .with("items", JsonArray(listOf(row(51))))
                }
            }
        val store = testActions(link).open("s")
        settle()
        val page = machine.hold("timeline.fetch")
        store.loadOlder()
        settle()
        machine.emit(change(52, 53))
        settle()
        assertTrue(cancelled)
        page.complete(Unit)
        settle()
        assertTrue(store.view.current)
        assertEquals(51L, store.view.items.single().seq)
    }

    @Test
    fun aFailedInitialSubscribeHasNothingToUnsubscribe() = runTest {
        val machine = fake()
        machine.failNext("timeline.subscribe", "busy", "wait")
        val store = testActions(machine).open("s")
        settle()
        store.close()
        settle()
        assertTrue(machine.unsubscribes.isEmpty())
    }

    @Test
    fun aFailedFetchKeepsTheBoundaryForAnotherTry() = runTest {
        val machine = fake(rows = (1..51).map { row(it) })
        val store = testActions(machine).open("s")
        settle()
        machine.failNext("timeline.fetch", "busy", "wait")
        store.loadOlder()
        settle()
        assertEquals("wait", store.view.failure)
        assertTrue(store.view.older && store.view.current)
        store.loadOlder()
        settle()
        assertEquals(listOf(2L, 2L), machine.calls("timeline.fetch").map { it.number("before") })
        assertNull(store.view.failure)
        assertEquals(51, store.view.items.size)
    }

    @Test
    fun aReconnectBetweenCollectorTurnsRestoresSubscriptions() = runTest {
        val machine = fake(rows = listOf(row(1)))
        val states = MutableStateFlow(machine.state.value)
        val link =
            object : MachineLink by machine {
                override val state = states
            }
        val store = testActions(link).open("s")
        settle()
        machine.drop()
        machine.publish("s", row(2))
        machine.connect()
        states.value = MachineState.Idle
        states.value = machine.state.value
        settle()
        assertEquals(2, machine.subscribes.size)
        assertEquals(1L, machine.subscribes.last().getValue("cursor").jsonObject.number("seq"))
        assertEquals(2L, store.view.cursor?.seq)
        assertTrue(store.view.current)
    }

    @Test
    fun aLiveArrivalCannotEvictTheRowAnOlderPageJoins() = runTest {
        for (arrival in listOf("live", "held", "catch-up")) {
            val machine = fake(rows = (1..1050).map { row(it) })
            val store = testActions(machine).open("s")
            settle()
            repeat(19) {
                store.loadOlder()
                settle()
            }
            assertEquals(51L, store.view.items.first().seq)
            val gate = machine.hold("timeline.fetch")
            store.loadOlder()
            settle()
            val subscribe = machine.hold("timeline.subscribe")
            if (arrival != "live") {
                if (arrival == "catch-up") machine.failNext("timeline.subscribe", "busy", "later")
                machine.emit(change(1051, 1052))
                settle()
            }
            machine.publish("s", row(1051))
            settle()
            subscribe.complete(Unit)
            if (arrival == "catch-up") advanceTimeBy(1000)
            settle()
            assertFalse(arrival, store.view.current)
            assertTrue(arrival, store.view.detached)
            assertEquals(51L, store.view.items.first().seq)
            gate.complete(Unit)
            settle()
            assertEquals(51L, machine.calls("timeline.fetch").last().number("before"))
            assertEquals((1L..1000L).toList(), store.view.items.map { it.seq })
            assertTrue(store.view.detached)
            assertFalse(store.view.older)
            assertEquals(1, machine.unsubscribes.size)
        }
    }

    @Test
    fun closeRetriesWhenCallSlotsFreeUpUnlessReopenedOrDisconnected() = runTest {
        for (next in listOf("free", "cancel", "reopen", "reconnect", "close again")) {
            val machine = fake()
            var full = true
            var refused = 0
            val link =
                object : MachineLink by machine {
                    override suspend fun call(method: String, params: JsonObject): JsonObject {
                        if (full && method == "timeline.subscribe" && refused > 0)
                            throw CallException(CallFailure.TooManyWaiting)
                        if (full && method == "timeline.unsubscribe") {
                            refused++
                            throw CallException(CallFailure.TooManyWaiting)
                        }
                        return machine.call(method, params)
                    }
                }
            val scope = CoroutineScope(backgroundScope.coroutineContext + Job())
            val actions = testActions(link, scope)
            val store = actions.open("s")
            settle()
            if (next == "cancel") scope.cancel() else store.close()
            settle()
            assertEquals(1, refused)
            assertTrue(machine.unsubscribes.isEmpty())
            if (next == "reopen") actions.open("s")
            if (next == "close again") {
                val reopened = actions.open("s")
                settle()
                reopened.close()
                settle()
            }
            if (next == "reconnect") {
                machine.drop()
                machine.connect()
            }
            full = false
            advanceTimeBy(60000)
            settle()
            assertEquals(
                next,
                if (next == "reopen" || next == "reconnect") 0 else 1,
                machine.unsubscribes.size,
            )
            scope.cancel()
            settle()
        }
    }

    @Test
    fun ownerCancellationUnsubscribesAndEndsTheSnapshot() = runTest {
        val scope = CoroutineScope(backgroundScope.coroutineContext + Job())
        val machine = fake()
        val store = testActions(machine, scope).open("s")
        settle()
        assertTrue(store.view.current)
        scope.cancel()
        settle()
        assertFalse(store.view.current)
        assertEquals("s", machine.unsubscribes.single().string("session"))
    }
}
