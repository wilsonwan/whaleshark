package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectoryStoreTest {
    private val server = FakeServer().apply { accept() }

    private fun machine(seq: Long, name: String = "box") =
        """{"kind":"machine","id":"m","seq":$seq,"data":{"name":"$name"}}"""

    private fun project(id: Int, seq: Long = 1) =
        """{"kind":"project","id":"p$id","seq":$seq,"data":{"name":"p","path":"/p"}}"""

    private fun reply(
        id: Long,
        seq: Long,
        reset: Boolean,
        vararg entities: String,
        epoch: String = "e",
    ) =
        """{"type":"reply","id":$id,"result":{"epoch":"$epoch","seq":$seq,"reset":$reset,"entities":[${entities.joinToString(",")}]}}"""

    private fun changed(previous: Long, seq: Long, vararg entities: String, epoch: String = "e") =
        """{"type":"event","name":"directory.changed","data":{"epoch":"$epoch","previous":$previous,"seq":$seq,"entities":[${entities.joinToString(",")}]}}"""

    private fun TestScope.store() = DirectoryStore(server.connection, backgroundScope)

    private fun TestScope.subscribing(store: DirectoryStore): Deferred<Result<Unit>> =
        async(start = CoroutineStart.UNDISPATCHED) { runCatching { store.subscribe() } }

    private fun subscribes(): List<Pair<Long, Cursor?>> =
        server.sent
            .filter { it["method"] == JsonPrimitive("directory.subscribe") }
            .map { request ->
                val cursor = request.getValue("params").jsonObject["cursor"]?.jsonObject
                request.getValue("id").jsonPrimitive.long to
                    cursor?.let {
                        Cursor(it.string("epoch"), it.getValue("seq").jsonPrimitive.long)
                    }
            }

    private fun machineName(store: DirectoryStore) =
        (store.snapshot.value.entities.getValue(EntityKey("machine", "m")).data
                as EntityData.Machine)
            .name

    private suspend fun TestScope.subscribedAt(store: DirectoryStore, seq: Long) {
        val subscribe = subscribing(store)
        server.send(reply(subscribes().last().first, seq, true, machine(1)))
        subscribe.await().getOrThrow()
    }

    @Test
    fun cancellingARefreshLetsTheConnectionRecover() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val refresh = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
        refresh.cancel()
        refresh.join()
        server.send(reply(1, 2, true, machine(2)))
        testScheduler.runCurrent()
        server.send(changed(1, 2, machine(2)))
        assertEquals(2L to null, subscribes().last())
        server.send(reply(2, 2, true, machine(2)))
        testScheduler.runCurrent()
        assertTrue(store.activity.value.current && !store.activity.value.pending)
        assertEquals(Cursor("e", 2), store.cursor)
    }

    @Test
    fun aResetAfterPermanentDeletionRetiresOldWork() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 2, session(2, "working")))
        val reconnect = subscribing(store)
        server.send(reply(1, 5, true, machine(1)))
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("sessions.get"), server.sent.last()["method"])
        server.send(
            """{"type":"reply","id":2,"result":{"epoch":"e","sessions":[],"missing":["s"]}}"""
        )
        reconnect.await().getOrThrow()
        assertTrue(store.activity.value.current && !store.activity.value.busy)
        assertEquals(null, store.snapshot.value.session("s"))
    }

    @Test
    fun aLookupFromAnotherEpochCannotRetireWork() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 2, session(2, "working")))
        val reconnect = subscribing(store)
        server.send(reply(1, 5, true, machine(1)))
        testScheduler.runCurrent()
        server.send(
            """{"type":"reply","id":2,"result":{"epoch":"other","sessions":[],"missing":["s"]}}"""
        )
        reconnect.await().getOrThrow()
        assertTrue(store.activity.value.busy && !store.activity.value.current)
    }

    @Test
    fun aNewerArchivedRowCanAccountForWorkOmittedFromAReset() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 2, session(2, "working")))
        val reconnect = subscribing(store)
        server.send(reply(1, 5, true, machine(1)))
        testScheduler.runCurrent()
        val row = session(4, "idle").replace("created", "archivedAt\":4,\"created")
        server.send(
            """{"type":"reply","id":2,"result":{"epoch":"e","sessions":[$row],"missing":[]}}"""
        )
        reconnect.await().getOrThrow()
        assertTrue(store.activity.value.current && !store.activity.value.busy)
        assertEquals(4L, store.snapshot.value.session("s")?.seq)
    }

    @Test
    fun aChangeThatCannotBeReadIsReadAfreshAtOnce() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 1))
        testScheduler.runCurrent()
        assertEquals(2, subscribes().size)
        assertEquals(null, subscribes().last().second)
        assertEquals(false, store.activity.value.current)
        server.send(reply(subscribes().last().first, 2, true, machine(2)))
        testScheduler.runCurrent()
        assertEquals(true, store.activity.value.current)
    }

    @Test
    fun aReplyThatCannotBeReadIsAskedForAgainWithGrowingPauses() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 1))
        testScheduler.runCurrent()
        server.send("""{"type":"reply","id":${subscribes().last().first},"result":{}}""")
        testScheduler.runCurrent()
        assertEquals(2, subscribes().size)
        delay(2_001)
        assertEquals(3, subscribes().size)
        server.send("""{"type":"reply","id":${subscribes().last().first},"result":{}}""")
        testScheduler.runCurrent()
        delay(2_001)
        assertEquals(3, subscribes().size)
        delay(2_000)
        assertEquals(4, subscribes().size)
        assertEquals(false, store.activity.value.current)
        server.send(reply(subscribes().last().first, 2, true, machine(2)))
        testScheduler.runCurrent()
        assertEquals(true, store.activity.value.current)
        assertEquals("box", machineName(store))
    }

    @Test
    fun aResetReplacesEverythingAndACatchUpAppliesItsEntities() = runTest {
        val store = store()
        var subscribe = subscribing(store)
        assertEquals(listOf(0L to null), subscribes())
        server.send(reply(0, 3, true, machine(1), project(1, 2), project(2, 3)))
        subscribe.await().getOrThrow()
        assertEquals(Cursor("e", 3), store.cursor)
        assertEquals(3, store.snapshot.value.entities.size)

        subscribe = subscribing(store)
        assertEquals(1L to Cursor("e", 3), subscribes().last())
        server.send(reply(1, 4, false, machine(4, "renamed")))
        subscribe.await().getOrThrow()
        assertEquals(Cursor("e", 4), store.cursor)
        assertEquals(3, store.snapshot.value.entities.size)
        assertEquals("renamed", machineName(store))

        subscribe = subscribing(store)
        server.send(reply(2, 1, true, machine(1), epoch = "f"))
        subscribe.await().getOrThrow()
        assertEquals(
            DirectorySnapshot(
                Cursor("f", 1),
                mapOf(EntityKey("machine", "m") to Entity("m", 1, EntityData.Machine("box"))),
                reset = 2,
            ),
            store.snapshot.value,
        )
    }

    @Test
    fun aHeldEventNotAboveTheHeldSeqIsDropped() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(reply(0, 5, true, machine(5)), changed(4, 5, machine(5, "older")))
        subscribe.await().getOrThrow()
        testScheduler.runCurrent()
        assertEquals(Cursor("e", 5), store.cursor)
        assertEquals("box", machineName(store))
        assertEquals(1, subscribes().size)
    }

    @Test
    fun aHeldEventThatFollowsOnIsApplied() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(
            reply(0, 5, true, machine(5)),
            changed(5, 6, machine(6, "newer")),
            changed(6, 8, project(1, 8)),
        )
        subscribe.await().getOrThrow()
        testScheduler.runCurrent()
        assertEquals(Cursor("e", 8), store.cursor)
        assertEquals("newer", machineName(store))
        assertEquals(2, store.snapshot.value.entities.size)
        assertEquals(1, subscribes().size)
    }

    @Test
    fun aHeldEventAfterAGapSubscribesAgainWithTheHeldCursor() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(reply(0, 5, true, machine(5)), changed(6, 7, machine(7, "missed")))
        subscribe.await().getOrThrow()
        testScheduler.runCurrent()
        assertEquals(1L to Cursor("e", 5), subscribes().last())
        assertEquals("box", machineName(store))
        server.send(reply(1, 7, false, machine(7, "caught up")))
        testScheduler.runCurrent()
        assertEquals(Cursor("e", 7), store.cursor)
        assertEquals("caught up", machineName(store))
    }

    @Test
    fun anEventOfAnotherEpochSubscribesAgainWithTheHeldCursor() = runTest {
        val store = store()
        subscribedAt(store, 5)
        server.send(changed(5, 6, machine(6, "other"), epoch = "f"))
        testScheduler.runCurrent()
        assertEquals(1L to Cursor("e", 5), subscribes().last())
        assertEquals("box", machineName(store))
    }

    @Test
    fun liveEventsAreJudgedByTheSameRules() = runTest {
        val store = store()
        subscribedAt(store, 5)
        server.send(changed(4, 5, machine(5, "older")), changed(5, 6, machine(6, "newer")))
        assertEquals(Cursor("e", 6), store.cursor)
        assertEquals("newer", machineName(store))
        server.send(changed(7, 8, machine(8)))
        testScheduler.runCurrent()
        assertEquals(1L to Cursor("e", 6), subscribes().last())
    }

    @Test
    fun eventsAreHeldWhileASubscribeIsInFlight() = runTest {
        val store = store()
        subscribedAt(store, 5)
        val subscribe = subscribing(store)
        server.send(changed(5, 6, machine(6, "newer")))
        assertEquals(Cursor("e", 5), store.cursor)
        server.send(reply(1, 5, false))
        subscribe.await().getOrThrow()
        assertEquals(Cursor("e", 6), store.cursor)
    }

    @Test
    fun eventsBeforeAnySubscriptionAreIgnored() = runTest {
        val store = store()
        server.send(changed(0, 1, machine(1)))
        testScheduler.runCurrent()
        assertEquals(DirectorySnapshot(null, emptyMap()), store.snapshot.value)
        assertEquals(emptyList<Pair<Long, Cursor?>>(), subscribes())
    }

    @Test
    fun aStaleReplyArrivingAfterANewerOneIsIgnored() = runTest {
        val store = store()
        val first = subscribing(store)
        val second = subscribing(store)
        server.send(reply(1, 9, true, machine(9, "newer")), reply(0, 5, true, machine(5, "older")))
        first.await().getOrThrow()
        second.await().getOrThrow()
        assertEquals(Cursor("e", 9), store.cursor)
        assertEquals("newer", machineName(store))
    }

    @Test
    fun theStoreHoldsAtMost10000Entities() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(reply(0, 1, true, *Array(10_000) { project(it) }))
        subscribe.await().getOrThrow()
        assertEquals(10_000, store.snapshot.value.entities.size)
        assertTrue(server.connection.state.value is ConnectionState.Open)

        server.send(changed(1, 2, project(10_000)))
        assertEquals(
            "a change past 10,000 entities ends the connection",
            ConnectionState.Ended(
                ConnectionEnd.ProtocolError("the directory holds more than 10000 entities")
            ),
            server.connection.state.value,
        )
        assertEquals("protocol_error", server.lastSent.string("reason"))
        assertEquals(10_000, store.snapshot.value.entities.size)
    }

    @Test
    fun aReplyOfMoreThan10000EntitiesEndsTheConnection() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(reply(0, 1, true, *Array(10_001) { project(it) }))
        subscribe.await().getOrThrow()
        assertEquals(
            "a reply of 10,001 entities ends the connection",
            ConnectionState.Ended(
                ConnectionEnd.ProtocolError("the directory holds more than 10000 entities")
            ),
            server.connection.state.value,
        )
        assertEquals(DirectorySnapshot(null, emptyMap()), store.snapshot.value)
    }

    @Test
    fun upTo10000EventsAreHeldWhileASubscribeIsInFlight() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(*Array(10_000) { changed(it.toLong(), it + 1L, machine(it + 1L)) })
        server.send(reply(0, 0, true))
        subscribe.await().getOrThrow()
        testScheduler.runCurrent()
        assertEquals(
            "10,000 held events are all judged",
            Cursor("e", 10_000L),
            store.cursor,
        )
        assertEquals(1, subscribes().size)
        assertTrue(store.activity.value.current)
    }

    @Test
    fun pastTheHeldEventsBoundTheyAreDroppedAndTheStoreSubscribesAgain() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(*Array(10_001) { changed(it.toLong(), it + 1L, machine(it + 1L)) })
        server.send(reply(0, 0, true))
        subscribe.await().getOrThrow()
        testScheduler.runCurrent()
        assertEquals(
            "past 10,000 held events none is applied",
            Cursor("e", 0),
            store.cursor,
        )
        assertEquals(1L to Cursor("e", 0), subscribes().last())
        assertTrue(!store.activity.value.current && store.activity.value.pending)
        server.send(reply(1, 10_000, true))
        testScheduler.runCurrent()
        assertTrue(!store.activity.value.current)
        subscribedAt(store, 10_001)
        assertTrue(store.activity.value.current)
    }

    @Test
    fun aFailedResubscribeDoesNotFailTheScope() = runTest {
        val store = store()
        subscribedAt(store, 5)
        server.send(changed(6, 7))
        testScheduler.runCurrent()
        server.send("""{"type":"reply","id":1,"error":{"code":"internal","message":"m"}}""")
        testScheduler.runCurrent()
        subscribedAt(store, 9)
        assertEquals(Cursor("e", 9), store.cursor)
        server.send(changed(9, 11))
        testScheduler.runCurrent()
        server.connection.close()
        testScheduler.runCurrent()
    }

    @Test
    fun aFailedSubscribeThrowsItsFailure() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send("""{"type":"reply","id":0,"error":{"code":"too_large","message":"m"}}""")
        assertEquals(
            CallFailure.Server(ReplyError("too_large", "m")),
            (subscribe.await().exceptionOrNull() as CallException).failure,
        )
        assertEquals(null, store.cursor)
    }

    @Test
    fun theSnapshotIsReadOnly() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val entities = store.snapshot.value.entities as MutableMap<EntityKey, Entity>
        assertThrows(UnsupportedOperationException::class.java) { entities.clear() }
    }

    private fun session(seq: Long, state: String, id: String = "s") =
        """{"kind":"session","id":"$id","seq":$seq,"data":{"project":"p","agent":"a","title":"s","state":"$state","created":1,"lastActivity":1}}"""

    @Test
    fun aWriteSeesOnlyTheFirstChangeToItsSessionFromTheExpectedRevision() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 2, session(2, "idle")))
        val original = Cursor("e", 2)
        val (_, first) =
            store.withSessionChange("s", original) {
                server.send(changed(2, 3, session(3, "idle", "other")))
                server.send(changed(3, 4, session(4, "idle")), changed(4, 5, session(5, "idle")))
            }
        assertEquals(Cursor("e", 4), first)
        assertEquals(5L, store.snapshot.value.session("s")?.seq)
        val (_, stale) =
            store.withSessionChange("s", original) {
                server.send(changed(5, 6, session(6, "idle")))
            }
        assertEquals(null, stale)
    }

    @Test
    fun aBriefBusyIntervalCountsEvenWhenTheReplyCoversBothEvents() = runTest {
        val store = store()
        subscribedAt(store, 1)
        for (state in listOf("needs-you", "working")) {
            val before = store.activity.value
            val check = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
            val seq = store.cursor!!.seq
            server.send(changed(seq, seq + 1, session(seq + 1, state)))
            assertTrue(!store.activity.value.current)
            server.send(changed(seq + 1, seq + 2, session(seq + 2, "idle")))
            server.send(reply(subscribes().last().first, seq + 2, true, session(seq + 2, "idle")))
            assertEquals(store.activity.value.subscription, check.await())
            val after = store.activity.value
            assertTrue(after.current && !after.busy && after.revision > before.revision)
        }
    }

    @Test
    fun whatRunsInTheBackgroundIsWorkUntilItEnds() = runTest {
        val store = store()
        subscribedAt(store, 1)
        fun rests(seq: Long, end: String) =
            session(seq, "done")
                .replace(
                    "\"created\"",
                    """"background":[{"id":"b","kind":"command","text":"pnpm test","since":1,"canStop":true$end}],"created"""",
                )
        server.send(changed(1, 2, rests(2, "")))
        assertTrue(store.activity.value.busy)
        server.send(changed(2, 3, rests(3, ""","end":{"at":2,"how":"done"}""")))
        assertTrue(!store.activity.value.busy)
    }

    @Test
    fun olderOrIncompleteRepliesCannotClearWork() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 2, session(2, "working")))
        for ((seq, reset) in listOf(1L to true, 2L to true, 3L to false)) {
            val check = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
            server.send(reply(subscribes().last().first, seq, reset, session(1, "idle")))
            assertEquals(null, check.await())
            assertEquals(Cursor("e", 2), store.cursor)
            assertTrue(!store.activity.value.current && store.activity.value.busy)
        }
    }

    @Test
    fun refreshWaitsForPendingCallsAndRequiresItsOwnUnsupersededFullReply() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val first = subscribing(store)
        val check = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
        assertEquals(2, subscribes().size)
        server.send(reply(1, 1, false))
        first.await().getOrThrow()
        testScheduler.runCurrent()
        assertEquals(2L to null, subscribes().last())
        val later = subscribing(store)
        server.send(reply(3, 1, true), reply(2, 1, true))
        later.await().getOrThrow()
        assertEquals(null, check.await())
        val before = store.activity.value
        val next = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
        server.send(reply(4, 1, true), changed(1, 2, session(2, "needs-you")))
        assertEquals(5L, next.await())
        assertTrue(store.activity.value.busy && store.activity.value.revision > before.revision)
    }

    @Test
    fun gapsEpochChangesFailuresAndUnseenChangesBreakContinuity() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val before = store.activity.value
        server.send(changed(3, 4))
        assertTrue(!store.activity.value.current)
        testScheduler.runCurrent()
        server.send(reply(1, 3, false))
        testScheduler.runCurrent()
        assertTrue(!store.activity.value.current)
        subscribedAt(store, 4)
        assertTrue(store.activity.value.current && store.activity.value.revision > before.revision)
        val revision = store.activity.value.revision
        subscribedAt(store, 8)
        assertTrue(store.activity.value.revision > revision)
        server.send(changed(8, 9, epoch = "other"))
        assertTrue(!store.activity.value.current)
        testScheduler.runCurrent()
        server.send("""{"type":"reply","id":4,"error":{"code":"internal","message":"m"}}""")
        testScheduler.runCurrent()
        assertTrue(!store.activity.value.current && !store.activity.value.pending)
    }

    @Test
    fun aHeldWorkingSessionWinsOverAReplyWithAnOlderEntity() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val check = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
        server.send(changed(1, 2, session(2, "working")))
        server.send(reply(1, 2, true, session(1, "idle")))
        assertEquals(null, check.await())
        assertTrue(store.activity.value.busy && !store.activity.value.current)
    }

    @Test
    fun aReplyFromTheOldEpochCannotFillAGapInTheNewOne() = runTest {
        val store = store()
        subscribedAt(store, 5)
        server.send(changed(0, 1, epoch = "f"))
        testScheduler.runCurrent()
        server.send(reply(1, 6, true))
        testScheduler.runCurrent()
        assertTrue(!store.activity.value.current)
        val next = subscribing(store)
        server.send(reply(2, 1, true, epoch = "f"))
        next.await().getOrThrow()
        assertTrue(store.activity.value.current)
    }

    @Test
    fun anIncrementWithoutABaselineCanBeDisplayedButCannotProveIdle() = runTest {
        val store = store()
        val initial = subscribing(store)
        server.send(reply(0, 3, false, machine(3)))
        initial.await().getOrThrow()
        assertEquals("box", machineName(store))
        assertTrue(!store.activity.value.current)
        val more = subscribing(store)
        server.send(reply(1, 4, false, machine(4, "new")))
        more.await().getOrThrow()
        assertEquals("new", machineName(store))
        assertTrue(!store.activity.value.current)
        subscribedAt(store, 4)
        assertTrue(store.activity.value.current)
    }

    @Test
    fun aSupersededCursorMustBeReachedEvenIfTheReplyWasIdle() = runTest {
        val store = store()
        val first = subscribing(store)
        subscribedAt(store, 1)
        server.send(reply(0, 4, true, session(4, "idle")))
        first.await().getOrThrow()
        assertTrue(!store.activity.value.current)
        subscribedAt(store, 3)
        assertTrue(!store.activity.value.current)
        subscribedAt(store, 4)
        assertTrue(store.activity.value.current)
    }

    @Test
    fun aGapRequiresAnEntityNewerThanTheWorkBeforeItCanShowIdle() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(2, 3, session(3, "needs-you")))
        testScheduler.runCurrent()
        server.send(reply(1, 3, true, session(1, "idle")))
        testScheduler.runCurrent()
        assertTrue(!store.activity.value.current)
        for (seq in 3L..4L) {
            val check = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
            server.send(reply(subscribes().last().first, 4, true, session(seq, "idle")))
            assertEquals(seq == 4L, check.await() != null)
        }
        assertTrue(store.activity.value.current && !store.activity.value.busy)
    }

    @Test
    fun unresolvedWorkHasTheSameBoundAsTheDirectory() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val sessions = Array(MAX_ENTITIES) { session(3, "working", "s$it") }
        server.send(changed(2, 3, *sessions))
        assertTrue(server.connection.state.value is ConnectionState.Open)
        server.send(changed(3, 4, session(4, "working", "extra")))
        assertEquals(
            ConnectionState.Ended(
                ConnectionEnd.ProtocolError("the directory holds more than 10000 entities")
            ),
            server.connection.state.value,
        )
        assertTrue(!store.activity.value.current)
    }

    @Test
    fun anOlderBusyEntityCannotLowerTheSequenceNeededToClearWork() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 3, session(3, "working")))
        val older = subscribing(store)
        server.send(reply(1, 3, true, session(1, "needs-you")))
        older.await().getOrThrow()
        val next = subscribing(store)
        server.send(reply(2, 3, true, session(2, "idle")))
        next.await().getOrThrow()
        assertTrue(!store.activity.value.current && store.activity.value.busy)
    }

    @Test
    fun readsDoNotMoveTheCursorAndOlderCatchUpCannotOverwriteThem() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val before = store.snapshot.value
        val archived =
            Entity(
                "s",
                5,
                EntityData.Session(
                    "p",
                    "a",
                    "new",
                    SessionState.DONE,
                    1,
                    1,
                    null,
                    null,
                    null,
                    archivedAt = 1,
                ),
            )
        assertTrue(!store.mergeSessions("other", before.reset, listOf(archived)))
        assertTrue(store.mergeSessions("e", before.reset, listOf(archived)))
        assertEquals(before.cursor, store.cursor)
        val catchup = subscribing(store)
        server.send(reply(1, 4, false, session(4, "idle")))
        catchup.await().getOrThrow()
        assertEquals(archived, store.snapshot.value.session("s"))
        server.send(changed(4, 6, session(6, "idle")))
        assertTrue(store.mergeSessions("e", before.reset, listOf(archived)))
        assertEquals(6L, store.snapshot.value.session("s")?.seq)
        subscribedAt(store, 6)
        assertTrue(!store.mergeSessions("e", before.reset, listOf(archived)))
        assertEquals(null, store.snapshot.value.session("s"))
    }

    @Test
    fun repeatedArchiveChangesCannotConsumeTheActiveDirectoryBudget() = runTest {
        val store = store()
        subscribedAt(store, 1)
        val rows =
            Array(MAX_ENTITIES + 1) { i ->
                session(2, "done", "s$i").dropLast(2) + ""","unread":true,"archivedAt":$i}}"""
            }
        server.send(changed(1, 2, session(2, "working"), *rows))
        val snapshot = store.snapshot.value
        assertEquals(502, snapshot.entities.size)
        assertEquals(500, snapshot.unreadSince.size)
        assertEquals(2L, snapshot.session("s")?.seq)
        assertEquals(2L, snapshot.session("s10000")?.seq)
        assertTrue(server.connection.state.value is ConnectionState.Open)
    }

    private fun thread(seq: Long, state: String) =
        """{"kind":"mission-thread","id":"t","seq":$seq,"data":{"mission":"${"m".repeat(22)}","title":"Shop","state":"$state","since":1,"session":"s","about":"","origin":"person","resolvedAt":null,"resolvedBy":null,"createdAt":1}}"""

    @Test
    fun aThreadIsKeptUntilTheServerRemovesIt() = runTest {
        val store = store()
        subscribedAt(store, 1)
        server.send(changed(1, 2, thread(2, "working")))
        testScheduler.runCurrent()
        assertEquals(MissionThreadState.WORKING, store.snapshot.value.missionThread("t")?.state)
        server.send(changed(2, 3, """{"kind":"mission-thread","id":"t","seq":3,"data":{}}"""))
        testScheduler.runCurrent()
        assertEquals(MissionThreadState.WORKING, store.snapshot.value.missionThread("t")?.state)
        assertEquals(Cursor("e", 3), store.snapshot.value.cursor)
        assertTrue(server.connection.state.value is ConnectionState.Open)
        server.send(
            changed(
                3,
                4,
                """{"kind":"mission-thread","id":"t","seq":4,"data":{"removed":true}}""",
            )
        )
        testScheduler.runCurrent()
        assertEquals(null, store.snapshot.value.missionThread("t"))
        assertEquals(setOf(EntityKey("machine", "m")), store.snapshot.value.entities.keys)
        subscribedAt(store, 4)
        assertEquals(1, store.snapshot.value.entities.size)
    }

    private fun sessionIn(project: String, id: String, seq: Long, state: String) =
        """{"kind":"session","id":"$id","seq":$seq,"data":{"project":"$project","agent":"a","title":"s","state":"$state","created":1,"lastActivity":1,"unread":true}}"""

    @Test
    fun aRemovedProjectGoesWithAllItsSessionsAndTheDirectoryStaysCurrent() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(
            reply(
                0,
                4,
                true,
                machine(1),
                project(1),
                project(2),
                sessionIn("p1", "working", 2, "working"),
                sessionIn("p1", "archived", 3, "idle").dropLast(2) + ""","archivedAt":1}}""",
                sessionIn("p2", "kept", 4, "idle"),
            )
        )
        subscribe.await().getOrThrow()
        val before = store.snapshot.value
        server.send(
            changed(
                4,
                5,
                """{"kind":"project","id":"p1","seq":5,"data":{"removed":true}}""",
            )
        )
        testScheduler.runCurrent()
        val after = store.snapshot.value
        assertEquals(
            setOf(
                EntityKey("machine", "m"),
                EntityKey("project", "p2"),
                EntityKey("session", "kept"),
            ),
            after.entities.keys,
        )
        assertEquals(setOf("kept"), after.unreadSince.keys)
        assertEquals(mapOf("p1" to "p"), after.removedProjects)
        assertEquals(Cursor("e", 5), after.cursor)
        assertTrue(after.archiveRevision > before.archiveRevision)
        assertTrue(store.activity.value.current && !store.activity.value.busy)
        assertEquals(1, subscribes().size)

        val late = Entity("archived", 3, readSession(Fields(sessionData("p1"), "data")))
        assertTrue(store.mergeSessions("e", after.reset, listOf(late)))
        assertEquals(null, store.snapshot.value.session("archived"))

        server.send(changed(5, 6, project(1, 6)))
        testScheduler.runCurrent()
        assertEquals(emptyMap<String, String>(), store.snapshot.value.removedProjects)
        assertTrue(EntityKey("project", "p1") in store.snapshot.value.entities)
    }

    private fun sessionData(project: String) =
        kotlinx.serialization.json.Json.parseToJsonElement(
                """{"project":"$project","agent":"a","title":"s","state":"idle","created":1,"lastActivity":1,"archivedAt":1}"""
            )
            .jsonObject

    @Test
    fun aResetForgetsRemovedProjects() = runTest {
        val store = store()
        val subscribe = subscribing(store)
        server.send(reply(0, 2, true, machine(1), project(1, 2)))
        subscribe.await().getOrThrow()
        server.send(
            changed(2, 3, """{"kind":"project","id":"p1","seq":3,"data":{"removed":true}}""")
        )
        testScheduler.runCurrent()
        assertEquals(mapOf("p1" to "p"), store.snapshot.value.removedProjects)
        subscribedAt(store, 4)
        assertEquals(emptyMap<String, String>(), store.snapshot.value.removedProjects)
    }
}
