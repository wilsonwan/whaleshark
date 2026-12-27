package io.github.wilsonwan.whaleshark

import android.util.Log
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.watch.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonPrimitive

internal class NoticeFeed(
    private val scope: CoroutineScope,
    private val link: MachineLink,
    private val changed: () -> Unit,
    private val elapsed: () -> Long = android.os.SystemClock::elapsedRealtime,
    private val deliver: (SessionNotice, NoticeDelivery) -> Boolean,
) {
    private val history = NoticeHistory()
    private var source: Connected? = null
    private var subscription: Job? = null
    private var batch = NoticeBatch()
    private var result: StandingNotifications? = null
    var subscribed = false
        private set

    fun saved(sessions: Set<String>) = history.saved(sessions)

    private var grant = false
    private var freshStream = false
    var failed = false
        private set

    fun closed() = history.closed()

    fun follow(connection: Connected?, reconcileGrant: Boolean = false) {
        if (connection === source && (!reconcileGrant || failed)) return
        subscription?.cancel()
        grant = reconcileGrant
        freshStream = connection !== source
        source = connection
        failed = false
        subscribed = false
        result = null
        batch = NoticeBatch()
        if (connection == null) return
        subscription = scope.launch {
            val collector =
                launch(start = CoroutineStart.UNDISPATCHED) {
                    link.events.collect { event ->
                        if (event.name == LEFT_OUT_EVENT && link.state.value === connection) {
                            Log.w(
                                "WhalesharkProtocol",
                                "left out ${event.data["name"]} at ${event.data["path"]}",
                            )
                            if (event.data["name"] == JsonPrimitive("notifications.sent"))
                                scope.launch {
                                    follow(null)
                                    follow(connection)
                                }
                        }
                        if (
                            isActive &&
                                link.state.value === connection &&
                                event.name == "notifications.sent"
                        ) {
                            batch.hold(readSentNotification(event.data))
                            changed()
                        }
                    }
                }
            val call = subscribeNotifications()
            while (isActive && link.state.value === connection) {
                try {
                    val raw = link.callOn(connection, call.method.name, call.params)
                    if (!isActive || link.state.value !== connection) return@launch
                    result = call.method.result(raw)
                    subscribed = true
                    changed()
                    return@launch
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (!isActive || link.state.value !== connection) return@launch
                    val failure = (e as? CallException)?.failure
                    if (failure == CallFailure.TooManyWaiting) {
                        val deadline = elapsed() + 1000
                        while (isActive && link.state.value === connection) {
                            val remaining = deadline - elapsed()
                            if (remaining <= 0) break
                            delay(remaining)
                        }
                        continue
                    }
                    collector.cancel()
                    batch = NoticeBatch()
                    failed = true
                    if ((failure as? CallFailure.Server)?.error?.code == ErrorCodes.UNKNOWN_METHOD)
                        Log.i("WhalesharkWatch", "subscription unsupported")
                    else Log.i("WhalesharkWatch", "subscription failed")
                    changed()
                    return@launch
                }
            }
        }
    }

    fun drain(
        snapshot: DirectorySnapshot,
        restored: Map<String, String?> = emptyMap(),
    ): List<SessionNotice> {
        if (!subscribed || link.state.value !== source || !link.directory.activity.value.current)
            return emptyList()
        val reply = result
        result = null
        val events = batch.drain()
        if (reply == null && events.isEmpty()) return emptyList()
        val reconcileGrant = grant
        grant = false
        return history.receive(
            snapshot,
            reply,
            events,
            reconcileGrant,
            freshStream,
            restored,
            deliver,
        )
    }
}
