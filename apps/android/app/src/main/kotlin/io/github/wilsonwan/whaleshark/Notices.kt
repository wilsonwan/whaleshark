package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.*
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.core.app.NotificationCompat
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.watch.*
import java.util.UUID

internal const val WATCH_ID = 2
private const val SUMMARY = 3
private const val STOPPED = 4
private const val REFUSAL = 5
private const val GROUP = "sessions"
private const val BACKGROUND = "background"
private const val TAP = "io.github.wilsonwan.whaleshark.NoticeTap"
private const val FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

internal data class NoticeDestination(val machine: String, val session: String) {
    val tag
        get() = "${machine.length}:$machine$session"
}

internal class Opening(val target: NoticeDestination?)

internal fun Intent.opening(): Opening? {
    if (component?.className != TAP) return null
    val machine = getStringExtra("machine") ?: return Opening(null)
    val session = getStringExtra("session") ?: return null
    if (machine.length !in 1..128 || session.codePointCount(0, session.length) !in 1..200)
        return null
    return Opening(NoticeDestination(machine, session))
}

internal fun noticeText(raw: String, limit: Int = 100): String = buildString {
    var remaining = limit
    var i = 0
    while (i < raw.length) {
        val code = raw.codePointAt(i)
        i += Character.charCount(code)
        val hidden = code <= 0xffff && code.toChar() in hiddenCharacters
        val mark = if (hidden) hiddenMark(code.toChar()) else null
        val size = mark?.length ?: 1
        if (size > remaining || (size == remaining && i < raw.length)) {
            append("…")
            break
        }
        remaining -= size
        if (mark != null) append(mark)
        else appendCodePoint(if (Character.isISOControl(code)) 32 else code)
    }
}

class NoticeDismissed : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        (context.applicationContext as WhalesharkApp).watch.notices.dismiss(intent.identifier)
    }
}

internal data class Ongoing(
    val count: Int,
    val names: List<String>,
    val reconnecting: String? = null,
)

internal class Notices(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    private data class Child(
        val notice: SessionNotice,
        val line: String,
        val token: String,
        val epoch: String,
    )

    private val children = linkedMapOf<NoticeDestination, Child>()
    private val stopped = mutableSetOf<String>()
    val granted
        get() =
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED

    val allowed
        get() = granted && manager.areNotificationsEnabled()

    init {
        fun channel(id: String, name: String, importance: Int) {
            if (manager.getNotificationChannel(id) == null)
                manager.createNotificationChannel(NotificationChannel(id, name, importance))
        }
        channel("needs-you", "Needs you", NotificationManager.IMPORTANCE_HIGH)
        channel("turns", "Finished turns", NotificationManager.IMPORTANCE_DEFAULT)
        channel(BACKGROUND, "Background connection", NotificationManager.IMPORTANCE_LOW)
        val active = manager.activeNotifications.sortedBy { it.postTime }
        for (item in active) {
            if (item.id == STOPPED) item.tag?.let(stopped::add)
            if (item.id != 1) continue
            val n = item.notification
            val extras = n.extras
            val key =
                NoticeDestination(
                    extras.getString("machine").orEmpty(),
                    extras.getString("session").orEmpty(),
                )
            val token = extras.getString("token")
            if (token == null || key.tag != item.tag || !n.actions.isNullOrEmpty()) {
                manager.cancel(item.tag, 1)
                continue
            }
            val request =
                extras.getString("request")?.let {
                    NoticeRequest(it, extras.getString("kind").orEmpty())
                }
            val notice =
                SessionNotice(
                    extras.getString("id").orEmpty(),
                    key.session,
                    extras.getString("cause").orEmpty(),
                    request,
                    n.`when`,
                )
            children[key] =
                Child(
                    notice,
                    extras.getString("line").orEmpty(),
                    token,
                    extras.getString("epoch").orEmpty(),
                )
        }
        trim()
        if (children.isNotEmpty() || active.any { it.id == SUMMARY }) summary()
    }

    private fun tap(key: NoticeDestination? = null): PendingIntent {
        val intent =
            Intent()
                .setClassName(context, TAP)
                .setIdentifier(key?.tag ?: "machines")
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (key != null) intent.putExtra("machine", key.machine).putExtra("session", key.session)
        return PendingIntent.getActivity(context, 0, intent, FLAGS)
    }

    private fun delete(token: String) =
        PendingIntent.getBroadcast(
            context,
            0,
            Intent(context, NoticeDismissed::class.java).setIdentifier(token),
            FLAGS,
        )

    private fun builder(channel: String) =
        NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setAllowSystemGeneratedContextualActions(false)
            .setContentTitle("Whaleshark")

    private fun privateBuilder(channel: String, publicText: String) =
        builder(channel)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(builder(channel).setContentText(publicText).build())

    fun ongoing(info: Ongoing, run: String): Notification {
        val stop =
            PendingIntent.getService(
                context,
                0,
                Intent(context, WatchService::class.java).setAction("stop").setIdentifier(run),
                FLAGS,
            )
        val title =
            info.reconnecting?.let { "Reconnecting to " + noticeText(it, 200) }
                ?: "Watching ${info.count} sessions"
        return privateBuilder(BACKGROUND, "Watching sessions")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentTitle(title)
            .setContentText(noticeText(info.names.joinToString(", ") { it.take(402) }, 200))
            .setContentIntent(tap())
            .addAction(0, "Stop watching", stop)
            .build()
    }

    private fun post(tag: String?, id: Int, notification: Notification) {
        if (
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        )
            manager.notify(tag, id, notification)
    }

    fun update(info: Ongoing, run: String) = post(null, WATCH_ID, ongoing(info, run))

    private fun background(text: String) =
        privateBuilder(BACKGROUND, "Watching sessions")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(tap())
            .setAutoCancel(true)
            .build()

    fun refused() =
        post(
            null,
            REFUSAL,
            background(
                "Whaleshark could not keep watching your sessions in the background. Open it to see them and check background use in settings."
            ),
        )

    fun stopped(machine: String, name: String, reason: String?) {
        stopped.add(machine)
        val why =
            reason?.let { noticeText(it, 200) + ". Open Whaleshark to reconnect." }
                ?: "it could not be reached for an hour."
        post(machine, STOPPED, background("Stopped watching ${noticeText(name,200)}: $why"))
    }

    fun connected(machine: String) {
        if (stopped.remove(machine)) manager.cancel(machine, STOPPED)
    }

    fun retain(machines: Set<String>) {
        for (id in stopped - machines) connected(id)
        remove { key, _ -> key.machine !in machines }
    }

    fun reconcile(machine: String, directory: DirectorySnapshot) {
        remove { key, child ->
            key.machine == machine && !child.notice.matches(directory.session(key.session))
        }
    }

    fun opened(target: NoticeDestination) = remove { key, _ -> key == target }

    fun dismiss(token: String?) {
        val dismissed = token?.split(',')?.toSet() ?: return
        remove { _, child -> child.token in dismissed }
    }

    private fun remove(test: (NoticeDestination, Child) -> Boolean) {
        val gone = children.filter { test(it.key, it.value) }.keys
        if (gone.isEmpty()) return
        for (key in gone) {
            children.remove(key)
            manager.cancel(key.tag, 1)
        }
        summary()
    }

    private fun trim() {
        while (children.size > 24) {
            val key = children.keys.first()
            children.remove(key)
            manager.cancel(key.tag, 1)
        }
    }

    fun show(
        machine: String,
        name: String,
        directory: DirectorySnapshot,
        n: SessionNotice,
        mode: NoticeDelivery,
        onScreen: NoticeDestination?,
    ): Boolean {
        val key = NoticeDestination(machine, n.session)
        if (mode == NoticeDelivery.SKIP || key == onScreen) return false
        val epoch = directory.cursor?.epoch ?: return false
        val old = children[key]
        if (old?.epoch == epoch && old.notice.id == n.id) return false
        val entity = directory.entities[EntityKey("session", n.session)] ?: return false
        val row = directory.sessionRow(entity) ?: return false
        if (!n.matches(row.session)) return false
        val needs = n.cause == "needs-you"
        val channel = if (needs) "needs-you" else "turns"
        if (
            manager.getNotificationChannel(channel)?.importance ==
                NotificationManager.IMPORTANCE_NONE
        )
            return false
        if (!allowed) return !granted && needs
        val title = noticeText(row.title)
        val text = n.words()
        val token = UUID.randomUUID().toString()
        val child = Child(n, "$title · $text", token, epoch)
        val extras =
            Bundle().apply {
                putString("machine", machine)
                putString("session", n.session)
                putString("epoch", epoch)
                putString("id", n.id)
                putString("cause", n.cause)
                putString("request", n.request?.id)
                putString("kind", n.request?.kind)
                putString("token", token)
                putString("line", child.line)
            }
        val publicText = if (needs) "A session needs you" else "A session " + n.cause
        val notification =
            privateBuilder(channel, publicText)
                .setContentTitle(title)
                .setContentText(text)
                .setSubText(noticeText(name.take(202) + " · " + row.project))
                .setContentIntent(tap(key))
                .setAutoCancel(true)
                .setDeleteIntent(delete(token))
                .setGroup(GROUP)
                .setSilent(mode == NoticeDelivery.SILENT)
                .setWhen(minOf(n.at, System.currentTimeMillis()))
                .setShowWhen(true)
                .addExtras(extras)
                .build()
        children.remove(key)
        children[key] = child
        trim()
        post(key.tag, 1, notification)
        summary()
        return false
    }

    private fun summary() {
        if (children.isEmpty()) {
            manager.cancel(SUMMARY)
            return
        }
        val inbox = NotificationCompat.InboxStyle()
        children.values.toList().takeLast(6).asReversed().forEach { inbox.addLine(it.line) }
        post(
            null,
            SUMMARY,
            privateBuilder("turns", "Session notifications")
                .setSilent(true)
                .setContentText("${children.size} sessions")
                .setGroup(GROUP)
                .setGroupSummary(true)
                .setContentIntent(tap())
                .setDeleteIntent(delete(children.values.joinToString(",") { it.token }))
                .setStyle(inbox)
                .build(),
        )
    }
}
