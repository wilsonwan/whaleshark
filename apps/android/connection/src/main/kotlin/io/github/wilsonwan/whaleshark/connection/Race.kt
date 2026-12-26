package io.github.wilsonwan.whaleshark.connection

import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext

/** How long the way that worked last has to itself. */
internal val HEAD_START = 500.milliseconds

/** How long the other ways may still take once the person could answer a question at one. */
internal val BEFORE_QUESTION = 2.seconds

internal class Route(val address: Address, val road: Road)

internal class Tried(val route: Route, val attachment: Attachment) {
    val result
        get() = attachment.result

    /** The computer let this phone in and answered, also when no server runs there. */
    val hasAnswered
        get() =
            result is AttachResult.Attached ||
                result is AttachResult.NotInstalled ||
                result == AttachResult.NotRunning

    /** What the person has to help with at an address of the connection itself. */
    val question: NeedsPersonReason?
        get() =
            (result as? AttachResult.NeedsPerson)?.reason?.takeIf {
                !route.road.isLearned && it !is NeedsPersonReason.HostKeyChanged
            }
}

/** All ways but the one through the hub, the one that led there last in front. */
internal fun ConnectionParts.routes(
    entry: MachineEntry,
    learned: Learned,
    road: Road,
    refused: Set<Address> = emptySet(),
): List<Route> {
    val told =
        if (learned.server == null) emptyList()
        else
            learned.addresses.filter { one ->
                one !in refused &&
                    entry.onlyLearned?.contains(one) != false &&
                    (one in learned.fromHub || acceptsWay(one)) &&
                    entry.addresses.none(one::same)
            }
    val learnedRoad = Road(road.client, awaitHub = road.awaitHub, isLearned = true)
    val given = if (entry.onlyLearned == null) entry.addresses.distinct() else emptyList()
    return (given.map { Route(it, road) } + told.map { Route(it, learnedRoad) })
        .sortedByDescending { it.address == learned.last }
}

/**
 * Tries [routes], the first a little before the others, until the computer answers on one. The
 * others are closed then. Returns what ended, in that order, so one that answered is the last. With
 * [person] a question that waits for them ends the race soon.
 */
internal suspend fun race(
    routes: List<Route>,
    person: Boolean,
    attach: suspend (route: Route, isFirst: Boolean) -> Attachment,
): List<Tried> {
    val tried = mutableListOf<Tried>()
    try {
        coroutineScope {
            val waiting = routes.toMutableList()
            val running = linkedMapOf<Route, Deferred<Attachment>>()
            val headStart = launch { delay(HEAD_START) }
            var patience: Job? = null
            fun start(route: Route) {
                waiting -= route
                running[route] = async { attach(route, route === routes.first()) }
            }
            try {
                start(routes.first())
                while (running.isNotEmpty() && tried.lastOrNull()?.hasAnswered != true) {
                    val isOver = select {
                        for ((route, one) in running) one.onAwait {
                            running -= route
                            val last = Tried(route, it).also(tried::add)
                            if (!last.hasAnswered) waiting.toList().forEach(::start)
                            if (person && last.question != null && patience == null)
                                patience = launch { delay(BEFORE_QUESTION) }
                            false
                        }
                        if (waiting.isNotEmpty())
                            headStart.onJoin {
                                waiting.toList().forEach(::start)
                                false
                            }
                        patience?.onJoin { true }
                    }
                    if (isOver) break
                }
            } finally {
                headStart.cancel()
                patience?.cancel()
                running.values.forEach { it.cancel() }
                withContext(NonCancellable) { for (one in running.values) one.closeLate() }
            }
        }
    } catch (e: CancellationException) {
        withContext(NonCancellable) { tried.lastOrNull()?.attachment?.close() }
        throw e
    }
    return tried
}

private suspend fun Deferred<Attachment>.closeLate() {
    val late =
        try {
            await()
        } catch (_: CancellationException) {
            return
        }
    late.close()
}

private suspend fun Attachment.close() {
    val carrier = (result as? AttachResult.Attached)?.carrier ?: return
    carrier.close()
    carrier.awaitEnd()
}
