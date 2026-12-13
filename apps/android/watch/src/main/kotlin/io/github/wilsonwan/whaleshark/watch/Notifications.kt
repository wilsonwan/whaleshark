package io.github.wilsonwan.whaleshark.watch

import io.github.wilsonwan.whaleshark.protocol.*

class NoticeBatch {
    private val events = ArrayDeque<SentNotification>()

    fun hold(event: SentNotification) {
        if (events.size == ProtocolLimits.MAX_STANDING_NOTIFICATIONS) events.removeFirst()
        events.addLast(event)
    }

    fun drain(): List<SentNotification> = events.toList().also { events.clear() }
}

enum class NoticeDelivery {
    SILENT,
    ALERT,
    SKIP,
}

class NoticeHistory {
    private data class Seen(val id: String, val permissionOnly: Boolean)

    private val last = mutableMapOf<String, Seen>()
    private var epoch: String? = null
    private var first = true

    fun closed() {
        first = true
    }

    private fun reconcile(directory: DirectorySnapshot) {
        if (epoch != directory.cursor?.epoch) {
            last.clear()
            first = true
            epoch = directory.cursor?.epoch
        }
        last.keys.removeAll { directory.session(it) == null }
    }

    /** Return true from deliver only when permission alone prevented a post. */
    fun receive(
        directory: DirectorySnapshot,
        reply: StandingNotifications?,
        events: List<SentNotification>,
        grant: Boolean,
        deliver: (SessionNotice, NoticeDelivery) -> Boolean,
    ) {
        val current = directory.cursor?.epoch ?: return
        if (reply != null && reply.epoch != current) return
        reconcile(directory)
        val seen = mutableSetOf<String>()
        last.values.mapTo(seen) { it.id }
        fun take(n: SessionNotice, standing: Boolean) {
            val previous = last[n.session]
            val retry =
                grant &&
                    standing &&
                    previous?.id == n.id &&
                    previous.permissionOnly &&
                    n.cause == "needs-you"
            if (!retry && (previous?.id == n.id || !seen.add(n.id))) return
            val mode =
                when {
                    standing && (first || retry || grant) ->
                        if (n.cause == "needs-you") NoticeDelivery.SILENT else NoticeDelivery.SKIP
                    else -> NoticeDelivery.ALERT
                }
            val missing = deliver(n, mode)
            if (
                directory.session(n.session) != null &&
                    (n.session in last || last.size < MAX_ENTITIES)
            )
                last[n.session] = Seen(n.id, missing)
        }
        val standing = reply?.notifications.orEmpty().associateBy { it.session }
        reply?.notifications?.forEach { take(it, true) }
        if (reply != null) first = false
        for (event in events) {
            if (event.epoch != current) continue
            val n = event.notification
            if ((standing[n.session]?.at ?: -1) > n.at) continue
            take(n, false)
        }
    }
}
