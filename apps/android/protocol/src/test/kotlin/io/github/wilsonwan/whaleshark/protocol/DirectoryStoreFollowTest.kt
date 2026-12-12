package io.github.wilsonwan.whaleshark.protocol

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectoryStoreFollowTest {
    private val first = FakeServer().apply { accept() }
    private val second = FakeServer().apply { accept() }

    private fun machine(seq: Long, name: String = "box") =
        """{"kind":"machine","id":"m","seq":$seq,"data":{"name":"$name"}}"""

    private fun reply(id: Long, seq: Long, reset: Boolean, vararg entities: String) =
        """{"type":"reply","id":$id,"result":{"epoch":"e","seq":$seq,"reset":$reset,"entities":[${entities.joinToString(",")}]}}"""

    private fun changed(previous: Long, seq: Long, vararg entities: String) =
        """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":$previous,"seq":$seq,"entities":[${entities.joinToString(",")}]}}"""

    private fun TestScope.subscribing(store: DirectoryStore): Deferred<Result<Unit>> =
        async(start = CoroutineStart.UNDISPATCHED) { runCatching { store.subscribe() } }

    private fun subscribes(server: FakeServer) =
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

    @Test
    fun subscribingWithNoConnectionFollowedThrows() = runTest {
        val store = DirectoryStore(backgroundScope)
        assertTrue(runCatching { store.subscribe() }.exceptionOrNull() is IllegalStateException)
    }

    @Test
    fun theNewConnectionIsSubscribedFromTheCursorHeld() = runTest {
        val store = DirectoryStore(first.connection, backgroundScope)
        val firstSubscribe = subscribing(store)
        first.send(reply(0, 5, true, machine(1)))
        firstSubscribe.await().getOrThrow()

        store.follow(second.connection)
        val secondSubscribe = subscribing(store)
        assertEquals(listOf(0L to Cursor("e", 5)), subscribes(second))
        assertEquals(1, subscribes(first).size)
        second.send(reply(0, 6, false, machine(6, "renamed")))
        secondSubscribe.await().getOrThrow()
        assertEquals(Cursor("e", 6), store.cursor)
        assertEquals("renamed", machineName(store))
    }

    @Test
    fun entitiesAndCursorAreKeptWhenFollowing() = runTest {
        val store = DirectoryStore(first.connection, backgroundScope)
        val subscribe = subscribing(store)
        first.send(reply(0, 5, true, machine(1)))
        subscribe.await().getOrThrow()
        val before = store.snapshot.value
        store.follow(second.connection)
        assertEquals(before, store.snapshot.value)
    }

    @Test
    fun anEventOfAnEarlierConnectionDoesNothing() = runTest {
        val store = DirectoryStore(first.connection, backgroundScope)
        val subscribe = subscribing(store)
        first.send(reply(0, 5, true, machine(1)))
        subscribe.await().getOrThrow()
        store.follow(second.connection)

        first.send(changed(5, 6, machine(6, "from the old connection")))
        assertEquals(Cursor("e", 5), store.cursor)
        assertEquals("box", machineName(store))

        second.send(changed(5, 6, machine(6, "from the new connection")))
        assertEquals(Cursor("e", 6), store.cursor)
        assertEquals("from the new connection", machineName(store))
    }

    @Test
    fun aGapOnTheNewConnectionSubscribesAgainOnTheNewConnectionOnly() = runTest {
        val store = DirectoryStore(first.connection, backgroundScope)
        val subscribe = subscribing(store)
        first.send(reply(0, 5, true, machine(1)))
        subscribe.await().getOrThrow()
        store.follow(second.connection)

        second.send(changed(7, 8, machine(8)))
        testScheduler.runCurrent()
        assertEquals(listOf(0L to Cursor("e", 5)), subscribes(second))
        assertEquals(1, subscribes(first).size)
    }

    @Test
    fun eventsHeldForTheEarlierConnectionAreDropped() = runTest {
        val store = DirectoryStore(first.connection, backgroundScope)
        val firstSubscribe = subscribing(store)
        first.send(reply(0, 5, true, machine(1)))
        firstSubscribe.await().getOrThrow()

        val stale = subscribing(store)
        first.send(changed(5, 6, machine(6, "held")))
        store.follow(second.connection)
        val current = subscribing(store)
        second.send(reply(0, 5, false))
        current.await().getOrThrow()

        assertEquals(Cursor("e", 5), store.cursor)
        assertEquals("box", machineName(store))
        first.connection.close()
        assertTrue(stale.await().isFailure)
        assertEquals(Cursor("e", 5), store.cursor)
    }

    @Test
    fun aReplyOfASubscribeStillWaitingOnTheEarlierConnectionIsNotApplied() = runTest {
        val store = DirectoryStore(first.connection, backgroundScope)
        val stale = subscribing(store)
        store.follow(second.connection)
        first.send(reply(0, 9, true, machine(9, "stale")))
        stale.await().getOrThrow()
        assertEquals(null, store.cursor)

        val current = subscribing(store)
        second.send(reply(0, 2, true, machine(2, "current")))
        current.await().getOrThrow()
        assertEquals(Cursor("e", 2), store.cursor)
        assertEquals("current", machineName(store))
    }

    @Test
    fun eventsAreJudgedNormallyAfterAStaleSubscribeEnds() = runTest {
        val store = DirectoryStore(first.connection, backgroundScope)
        val stale = subscribing(store)
        store.follow(second.connection)
        val current = subscribing(store)
        first.connection.close()
        assertTrue(stale.await().isFailure)
        second.send(reply(0, 2, true, machine(2)))
        current.await().getOrThrow()

        second.send(changed(2, 3, machine(3, "live")))
        assertEquals(Cursor("e", 3), store.cursor)
        assertEquals("live", machineName(store))
    }
}
