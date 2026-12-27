package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MAX_SAFE_INTEGER
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.fetchTimeline
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

private const val MAX_FETCHES = 4
private const val MAX_CACHED = 16
private val missing = Failure("The details of this request could not be found.")
private val newer = Failure("This request needs a newer version of the app.")

internal class RequestDetailsStore(
    private val client: SessionClient,
    private val scope: CoroutineScope,
    private val timelines: Timelines,
) {
    private data class Key(
        val session: String,
        val summary: SessionRequest,
        val epoch: String,
        val connection: Connected?,
    )

    private fun key(session: String, summary: SessionRequest, epoch: String) =
        Key(session, summary, epoch, client.online.takeIf { summary.kind == "secret" })

    private class Pending(val job: Deferred<SessionResult<RequestDetails>>, var readers: Int = 0)

    private val directory = client.link.directory.snapshot
    private val cache = LinkedHashMap<Key, RequestDetails>(MAX_CACHED, 0.75f, true)
    private val pending = mutableMapOf<Key, Pending>()
    private val slots = Semaphore(MAX_FETCHES)

    init {
        scope.launch {
            directory.collect {
                cache.keys.removeAll { !current(it) }
                pending.entries.removeAll { (key, fetch) ->
                    if (current(key)) false
                    else {
                        fetch.job.cancel()
                        true
                    }
                }
            }
        }
    }

    private fun current(key: Key): Boolean {
        val snapshot = directory.value
        val data = snapshot.entities[EntityKey("session", key.session)]?.data as? EntityData.Session
        return snapshot.cursor?.epoch == key.epoch &&
            data?.request == key.summary &&
            (key.summary.kind != "secret" ||
                data.state == SessionState.NEEDS_YOU &&
                    key.connection != null &&
                    key.connection === client.online)
    }

    private fun details(
        item: TimelineItem?,
        summary: SessionRequest,
    ): SessionResult<RequestDetails> {
        if (item?.seq != summary.seq) return missing
        val content = item.content
        if (content == ItemContent.Unknown) return newer
        if (
            content !is ItemContent.Request ||
                content.request != summary.id ||
                content.outcome != RequestOutcome.OPEN ||
                content.details.kind != summary.kind
        )
            return missing
        return Success(content.details)
    }

    private fun lookup(key: Key): SessionResult<RequestDetails>? {
        if (!current(key)) return missing
        val snapshot = timelines.currentForRequests(key.session)
        if (snapshot?.cursor?.epoch == key.epoch) {
            (if (snapshot.current) snapshot.items else snapshot.openRequests)
                .lastOrNull { it.seq == key.summary.seq }
                ?.let {
                    cache.remove(key)
                    return details(it, key.summary)
                }
        }
        return cache[key]?.let { Success(it) }
    }

    fun available(session: String, summary: SessionRequest): RequestDetails? {
        val epoch = directory.value.cursor?.epoch ?: return null
        return (lookup(key(session, summary, epoch)) as? Success)?.value
    }

    /** The details of an open request that need not be the oldest of its session. */
    fun beside(session: String, request: SessionRequest): RequestDetails? {
        val snapshot = timelines.currentForRequests(session) ?: return null
        if (snapshot.cursor?.epoch != directory.value.cursor?.epoch) return null
        val item = snapshot.openRequests.lastOrNull { it.seq == request.seq }
        return (details(item, request) as? Success)?.value
    }

    suspend fun read(session: String, summary: SessionRequest): SessionResult<RequestDetails> {
        if (summary.kind !in setOf("approval", "trust", "question", "secret")) return newer
        val key = key(session, summary, directory.value.cursor?.epoch ?: return missing)
        lookup(key)?.let {
            return it
        }
        if (summary.seq >= MAX_SAFE_INTEGER) return missing
        val fetch =
            pending.getOrPut(key) { Pending(scope.async { slots.withPermit { fetch(key) } }) }
        fetch.readers++
        return try {
            val result = fetch.job.await()
            if (current(key)) result else missing
        } catch (e: CancellationException) {
            currentCoroutineContext().ensureActive()
            if (!current(key)) missing else throw e
        } finally {
            if (--fetch.readers == 0) {
                pending.remove(key, fetch)
                fetch.job.cancel()
            }
        }
    }

    private suspend fun fetch(key: Key): SessionResult<RequestDetails> {
        lookup(key)?.let {
            return it
        }
        val source = client.online
        val result = client.call(fetchTimeline(key.session, key.summary.seq + 1))
        currentCoroutineContext().ensureActive()
        if (source !== client.online || !current(key)) return missing
        lookup(key)?.let {
            return it
        }
        if (result is Failure) return result
        val page = (result as Success).value
        val read = details(page.items.lastOrNull(), key.summary)
        if (read is Success) {
            cache[key] = read.value
            if (cache.size > MAX_CACHED) cache.remove(cache.keys.first())
        }
        return read
    }
}
