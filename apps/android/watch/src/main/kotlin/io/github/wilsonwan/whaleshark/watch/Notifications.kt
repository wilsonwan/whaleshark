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

    private val last = mutableMapOf<NoticeSubject, Seen>()
    private var epoch: String? = null
    private var first = true

    fun saved(sessions: Set<String>): Map<String, String?> =
        if (first) emptyMap() else sessions.associateWith { last[NoticeSubject(it)]?.id }

    fun closed() {
        first = true
    }

    private fun reconcile(directory: DirectorySnapshot) {
        if (epoch != directory.cursor?.epoch) {
            last.clear()
            first = true
            epoch = directory.cursor?.epoch
        }
        last.keys.removeAll { it !in directory }
    }

    /**
     * Returns newly handled stream events in arrival order, excluding snapshot entries. Return true
     * from deliver only when permission alone prevented a post.
     */
    fun receive(
        directory: DirectorySnapshot,
        reply: StandingNotifications?,
        events: List<SentNotification>,
        grant: Boolean,
        freshStream: Boolean = false,
        restored: Map<String, String?> = emptyMap(),
        deliver: (SessionNotice, NoticeDelivery) -> Boolean,
    ): List<SessionNotice> {
        val current = directory.cursor?.epoch ?: return emptyList()
        if (reply != null && reply.epoch != current) return emptyList()
        val live = mutableListOf<SessionNotice>()
        reconcile(directory)
        val seen = mutableSetOf<String>()
        last.values.mapTo(seen) { it.id }
        fun take(n: SessionNotice, standing: Boolean) {
            val previous = last[n.subject]
            val retry =
                grant &&
                    standing &&
                    previous?.id == n.id &&
                    previous.permissionOnly &&
                    n.cause == "needs-you"
            if (!retry && (previous?.id == n.id || !seen.add(n.id))) return
            val mode =
                when {
                    standing &&
                        n.subject.about == NoticeAbout.SESSION &&
                        n.subject.id in restored &&
                        restored[n.subject.id] != n.id &&
                        (n.cause == "finished" || n.cause == "failed") -> NoticeDelivery.ALERT
                    standing && (first || retry || grant) ->
                        if (n.cause == "needs-you" || n.subject.spoken) NoticeDelivery.SILENT
                        else NoticeDelivery.SKIP
                    else -> NoticeDelivery.ALERT
                }
            if (!standing) live.add(n)
            val missing = deliver(n, mode)
            if (n.subject in directory && (n.subject in last || last.size < MAX_ENTITIES))
                last[n.subject] = Seen(n.id, missing)
        }
        val standing = reply?.notifications.orEmpty()
        val through = mutableMapOf<NoticeSubject, Int>()
        for (n in standing) {
            val overlap = events.indexOfLast { it.epoch == current && it.notification.id == n.id }
            through[n.subject] =
                when {
                    overlap >= 0 -> overlap
                    freshStream || n.id in seen -> -1
                    else -> events.lastIndex
                }
            take(n, true)
        }
        if (reply != null) first = false
        for ((index, event) in events.withIndex()) {
            if (event.epoch != current) continue
            val n = event.notification
            if (index <= (through[n.subject] ?: -1)) continue
            take(n, false)
        }
        return live
    }
}
