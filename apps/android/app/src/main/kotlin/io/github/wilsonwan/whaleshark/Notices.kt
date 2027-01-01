package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.*
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.watch.*
import java.util.UUID

internal const val WATCH_ID = 2
private const val SUMMARY = 3
private const val STOPPED = 4
private const val REFUSAL = 5
internal const val SIGN_IN_ID = 6
internal const val HUB_ID = 7
private const val HUB_STOPPED = 8
internal const val READ_ALOUD_ID = 9
internal const val READING = "read-aloud"
private const val GROUP = "sessions"
private const val BACKGROUND = "background"
private const val AUTOMATIONS = "automations"
private const val GUESTS = "guests"
private const val HUB = "hub"
private const val MAX_CHILDREN = 24

/** A notice and the list of sessions come over two ways, so one may be behind for this long. */
private const val HUB_GRACE = 10_000L
private const val HUB_TEXT = 140
private const val THREAD_TITLE = 60
private const val AN_AUTOMATION = "An automation"
private const val GUEST_LINK = "guest-link"

/** The cause of a notice whose request was answered, while the agent goes on. */
private const val WORKING = "working"

/** The result of a turn comes over another way than the state of its session, a moment later. */
private const val RESULT_GRACE = 5_000L

/** The least time between two changes of what a working agent does. */
private const val WORK_EVERY = 5_000L

/** Not the id of any machine. A change belongs to all computers that tell it. */
private const val ALL_COMPUTERS = "computers"

/** Computers that tell the same within this long are named in one notice. */
private const val SAME_CHANGE = 10 * 60_000L
private const val DAY = 24 * 60 * 60_000L

private val SessionNotice.channel
    get() =
        when {
            subject.automation -> AUTOMATIONS
            subject.spoken -> GUESTS
            cause == "needs-you" || cause == WORKING -> "needs-you"
            else -> "turns"
        }

internal const val TAP = "io.github.wilsonwan.whaleshark.NoticeTap"
private const val FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

internal data class NoticeDestination(val machine: String, val subject: NoticeSubject) {
    constructor(machine: String, session: String) : this(machine, NoticeSubject(session))

    val id
        get() = subject.id

    val tag
        get() = "${machine.length}:$machine${subject.extra}$id"

    /** The name under which an intent or a notification carries [id]. */
    fun into(intent: Intent): Intent =
        intent.putExtra("machine", machine).putExtra(subject.about.extra, id)
}

private val NoticeAbout.extra
    get() = name.lowercase()

private val NoticeSubject.extra
    get() = if (about == NoticeAbout.SESSION) "" else "${about.extra}/"

private fun subject(read: (String) -> String?): NoticeSubject? =
    NoticeAbout.entries.asReversed().firstNotNullOfOrNull { about ->
        read(about.extra)?.let { NoticeSubject(it, about) }
    }

/** What a notice about guests says while app lock hides who and which session it is about. */
private fun SessionNotice.guestTitle(hidden: Boolean) =
    title.takeUnless { hidden }
        ?: if (cause == GUEST_LINK) "A guest link was made" else "Guest links were switched on"

/** What a notice about a change says while app lock hides what it is about. */
private fun SessionNotice.changeTitle(hidden: Boolean) =
    title.takeUnless { hidden }
        ?: when (cause) {
            "device-let-in" -> "A device was let in"
            "hub-changed" -> "The hub was changed"
            "worktree-cleanup-failed" -> "Worktree cleanup failed"
            "mcp-shared" -> "An MCP server was shared"
            else -> "Something changed"
        }

/** What a notice of a project says: its title, and the [thread] of it that the session works on. */
private class OfMission(val title: String, val thread: String?, val isMessage: Boolean)

private fun DirectorySnapshot.missionOf(row: SessionRow, cause: String): OfMission? {
    val of = row.session.mission ?: return null
    val title = mission(of.id)?.title ?: return null
    val part = of.part ?: return OfMission(title, null, cause == "finished")
    val thread = entities[EntityKey("mission-thread", part)]?.data as? EntityData.MissionThread
    return OfMission(title, thread?.title ?: row.title, false)
}

private fun where(computers: List<String>) =
    if (computers.size > 3) "${computers[0]} and ${computers.size - 1} more"
    else computers.joinToString()

/** With [limits] it opens the plan limits in Usage. */
internal class Opening(val target: NoticeDestination?, val limits: Boolean = false)

/** Opens the plan limits in Usage. */
internal fun openLimits(context: Context): Intent =
    Intent().setClassName(context, TAP).putExtra(LIMITS, true)

private const val LIMITS = "limits"

internal fun Intent.opening(): Opening? {
    if (component?.className != TAP) return null
    if (getBooleanExtra(LIMITS, false)) return Opening(null, limits = true)
    val machine = getStringExtra("machine") ?: return Opening(null)
    val subject = subject(::getStringExtra) ?: return null
    if (machine.length !in 1..128 || subject.id.codePointCount(0, subject.id.length) !in 1..200)
        return null
    return Opening(NoticeDestination(machine, subject))
}

internal fun noticeText(raw: String, limit: Int = 100): String = buildString {
    var remaining = limit
    var i = 0
    while (i < raw.length) {
        val code = raw.codePointAt(i)
        i += Character.charCount(code)
        val hidden = code <= 0xffff && code.toChar() in hiddenCharacters
        val mark = if (hidden) revealHidden(code.toChar().toString()).text else null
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
        val watch = (context.applicationContext as WhalesharkApp).watch
        watch.notices.dismiss(intent.identifier)
        watch.refresh()
    }
}

/**
 * [hidden] says when app lock keeps session titles and message text out of notices, and [asks]
 * whether the person wants to see what is asked.
 */
internal class Notices(
    private val context: Context,
    private val asks: () -> Boolean = { true },
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val hidden: () -> Boolean = { false },
) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    /** What the hub told of a [computer], which [directory] of that computer was older than. */
    private class FromHub(val computer: String, val heardAt: Long, val directory: Cursor?)

    /** The [epoch] is empty until the computer itself sent the notice too. */
    private class Child(
        val notice: SessionNotice,
        val line: String,
        val token: String,
        val epoch: String,
        val title: String,
        val subText: String?,
        val ending: String? = null,
        val hub: FromHub? = null,
        /** Those that told of the same change. */
        val computers: List<String> = emptyList(),
        /** The title of the thread of a project, which every text begins with. */
        val thread: String? = null,
        /** What it says while the rest is not shown. */
        val words: String = notice.words(),
    ) {
        fun of(text: String) = if (thread == null) text else "$thread: $text"

        var actions: NoticeAnswers? = null

        /** Android lists a notification only some time after it was posted. */
        var listed = false

        val works
            get() = notice.cause == WORKING

        /** When its agent was first seen not to work any more. */
        var over: Long? = null
        var stepAt: Long? = null
    }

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
            if (manager.getNotificationChannel(id)?.name?.toString() != name)
                manager.createNotificationChannel(NotificationChannel(id, name, importance))
        }
        channel("needs-you", "Needs you", NotificationManager.IMPORTANCE_HIGH)
        channel("turns", "Finished turns", NotificationManager.IMPORTANCE_DEFAULT)
        channel(AUTOMATIONS, "Failed automations", NotificationManager.IMPORTANCE_DEFAULT)
        channel(
            GUESTS,
            "Guest links and changes on your computers",
            NotificationManager.IMPORTANCE_DEFAULT,
        )
        channel(BACKGROUND, "Background connection", NotificationManager.IMPORTANCE_LOW)
        channel(HUB, "Connection to the hub", NotificationManager.IMPORTANCE_LOW)
        channel(READING, "Read aloud", NotificationManager.IMPORTANCE_LOW)
        val active = manager.activeNotifications.sortedBy { it.postTime }
        for (item in active) {
            if (item.id == STOPPED) item.tag?.let(stopped::add)
            if (item.id != 1) continue
            val n = item.notification
            val extras = n.extras
            val key =
                NoticeDestination(
                    extras.getString("machine").orEmpty(),
                    subject(extras::getString) ?: NoticeSubject(""),
                )
            val token = extras.getString("token")
            if (token == null || key.tag != item.tag || extras.getString("cause") == WORKING) {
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
                    key.subject,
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
                    extras.getCharSequence(Notification.EXTRA_TITLE).toString(),
                    extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString(),
                    extras.getString("asked")
                        ?: if (notice.subject.change) null
                        else extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString(),
                    extras.getString("hub")?.let { FromHub(it, 0, null) },
                    extras.getStringArray("computers").orEmpty().toList(),
                    extras.getString("thread"),
                    extras.getString("words") ?: notice.words(),
                )
            children.getValue(key).listed = true
            if (notice.cause == "needs-you" && !n.actions.isNullOrEmpty())
                render(key, children.getValue(key))
        }
        trim()
        if (children.isNotEmpty() || active.any { it.id == SUMMARY }) summary()
    }

    fun tap(key: NoticeDestination? = null): PendingIntent {
        val intent =
            Intent()
                .setClassName(context, TAP)
                .setIdentifier(key?.tag ?: "machines")
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        key?.into(intent)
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
            .setSmallIcon(R.drawable.ic_whale_shark)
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
        return privateBuilder(BACKGROUND, "Watching sessions")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .live(info)
            .setContentIntent(tap(info.lead?.target))
            .addAction(0, "Stop watching", stop)
            .build()
    }

    fun signingIn(): Notification =
        builder(BACKGROUND)
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentTitle("Signing in")
            .setContentText("Open Whaleshark to finish it.")
            .setContentIntent(
                context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
                    PendingIntent.getActivity(context, 0, it, FLAGS)
                }
            )
            .build()

    fun hub(text: String): Notification =
        privateBuilder(HUB, "Waiting for notices from your computers")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentTitle("Waiting for notices from your computers")
            .setContentText(noticeText(text, 200))
            .setContentIntent(tap())
            .build()

    fun updateHub(text: String) = post(null, HUB_ID, hub(text))

    fun hubStopped(why: String) = post(null, HUB_STOPPED, background(noticeText(why, 300)))

    fun hubFollows() = manager.cancel(HUB_STOPPED)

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
        remove { key, child ->
            !key.subject.change && key.machine !in machines && key.machine != child.hub?.computer
        }
    }

    fun reconcile(machine: String, directory: DirectorySnapshot) {
        remove { key, child ->
            key.machine == machine &&
                child.actions?.sent != true &&
                when {
                    child.works -> child.stopped(directory)
                    child.epoch.isEmpty() -> child.isOver(directory)
                    else ->
                        child.epoch != directory.cursor?.epoch || !child.notice.matches(directory)
                }
        }
        for ((key, child) in children.toMap()) if (key.machine == machine && child.works)
            showWork(key, child, directory)
    }

    private fun Child.stopped(directory: DirectorySnapshot): Boolean {
        val row = directory.sessionData(notice.subject.id)
        if (row == null || row.archivedAt != null || epoch != directory.cursor?.epoch) return true
        val goesOn =
            row.state == SessionState.WORKING ||
                (row.request != null && row.request?.id == notice.request?.id)
        over = if (goesOn) null else over ?: elapsed()
        return resultWaitExpired()
    }

    private fun Child.resultWaitExpired() = over?.let { elapsed() - it >= RESULT_GRACE } == true

    private fun step(row: EntityData.Session?) =
        row?.line
            ?.takeIf { it.kind == SessionLineKind.STEP && !hidden() && asks() }
            ?.let { noticeText(hideKeys(it.text), HUB_TEXT) }

    private fun soon(child: Child) = child.stepAt?.let { elapsed() - it < WORK_EVERY } == true

    private fun showWork(key: NoticeDestination, child: Child, directory: DirectorySnapshot) {
        val step = step(directory.sessionData(key.id))
        if (step == null || step == child.ending || soon(child)) return
        val next = child.working(step)
        children[key] = next
        render(key, next)
    }

    private fun Child.working(step: String?) =
        Child(
                notice.copy(cause = WORKING),
                "$title · ${of("Working")}",
                token,
                epoch,
                title,
                subText,
                step,
                thread = thread,
            )
            .also {
                it.listed = listed
                it.over = over
                if (step != null) it.stepAt = elapsed()
            }

    /** The notice of a request that was answered in it goes on as that of the working agent. */
    private fun answered(key: NoticeDestination, child: Child) {
        if (children[key] !== child) return
        child.actions?.cancel()
        val next = child.working(null)
        if (blocked(next.notice)) return opened(key)
        children[key] = next
        render(key, next)
        summary()
    }

    /** When the next wait for a result ends, even if the computer is offline. */
    val due
        get() = children.values.mapNotNull { it.over?.plus(RESULT_GRACE) }.minOrNull()

    /** The sessions that have a notice of their own while they run. */
    val running
        get() = children.filterValues { it.works || it.notice.cause == "needs-you" }.keys.toSet()

    fun retainWork(machines: Set<String>) = remove { key, child ->
        child.works && (key.machine !in machines || child.resultWaitExpired())
    }

    private fun Child.isOver(directory: DirectorySnapshot) =
        directory.cursor != hub?.directory &&
            elapsed() - (hub?.heardAt ?: 0) > HUB_GRACE &&
            !notice.matches(directory)

    fun opened(target: NoticeDestination) = remove { key, _ -> key == target }

    /** Takes down every session notice, as app lock was turned on after they were shown. */
    fun forgetShown() = remove { _, _ -> true }

    fun dismiss(token: String?) {
        val dismissed = token?.split(',')?.toSet() ?: return
        remove { _, child -> child.token in dismissed }
    }

    /** Whether it is still there. One that the person dismissed is not, once it was listed. */
    private fun posted(key: NoticeDestination, child: Child): Boolean {
        val there =
            manager.activeNotifications.any {
                it.id == 1 &&
                    it.tag == key.tag &&
                    it.notification.extras.getString("token") == child.token
            }
        if (there) child.listed = true
        return there || !child.listed
    }

    private fun discard(key: NoticeDestination) {
        val child = children.remove(key) ?: return
        child.actions?.cancel()
        if (posted(key, child)) manager.cancel(key.tag, 1)
    }

    private fun remove(test: (NoticeDestination, Child) -> Boolean) {
        val gone = children.filter { test(it.key, it.value) }.keys
        if (gone.isEmpty()) return
        for (key in gone) discard(key)
        summary()
    }

    private fun computer(key: NoticeDestination) = children[key]?.hub?.computer ?: key.machine

    /** A computer that sends much loses its own notices first. */
    private fun trim() {
        while (children.size > MAX_CHILDREN) {
            val most = children.keys.groupBy(::computer).values.maxBy { it.size }
            discard(most.first())
        }
    }

    fun shows(target: NoticeDestination, id: String) = children[target]?.notice?.id == id

    private val Child.directRequest
        get() = epoch.isNotEmpty() && notice.cause == "needs-you"

    fun showsRequest(target: NoticeDestination, directory: DirectorySnapshot): Boolean {
        val child = children[target] ?: return false
        return child.directRequest &&
            child.epoch == directory.cursor?.epoch &&
            child.notice.matches(directory)
    }

    /** Shows what the hub brought of a session on [computer]. */
    fun showFromHub(
        target: NoticeDestination,
        computer: String,
        name: String,
        n: HubNotice.Standing,
        directory: Cursor?,
        silent: Boolean,
    ) {
        if (!allowed || blocked(n.notice)) return
        remove { key, child ->
            key != target && key.subject == target.subject && child.hub?.computer == computer
        }
        val title =
            when {
                n.subject.guest -> n.notice.guestTitle(hidden())
                n.subject.automation && (hidden() || n.title == null) -> AN_AUTOMATION
                hidden() -> n.project?.let { "Session in $it" } ?: "A session"
                else -> n.title ?: "New session"
            }.let(::noticeText)
        val words = n.notice.words()
        val text = n.text?.takeIf { !hidden() && asks() }
        val needs = n.notice.cause == "needs-you"
        val child =
            Child(
                n.notice,
                "$title · $words",
                UUID.randomUUID().toString(),
                "",
                title,
                noticeText(listOfNotNull(name.take(202), n.project).joinToString(" · ")),
                text?.let {
                    noticeText(
                        hideKeys(if (needs || n.subject.guest) it else "$words: $it"),
                        HUB_TEXT,
                    )
                },
                FromHub(computer, elapsed(), directory),
            )
        put(target, child, !silent)
    }

    /**
     * Each computer tells by itself that it let a device in, and one quiet notice names them all.
     * Every other change comes here once.
     */
    fun showChange(n: SessionNotice, computer: String) {
        if (!allowed || blocked(n)) return
        val key = NoticeDestination(ALL_COMPUTERS, n.subject)
        val at = elapsed()
        val before = lettingIn[n.subject]?.takeIf { at - it < SAME_CHANGE }
        val old = children[key]?.takeIf { before != null && posted(key, it) }
        if (before != null && old == null) return
        if (n.cause == "device-let-in") lettingIn[n.subject] = at
        val computers = (old?.computers.orEmpty() + computer.take(100)).distinct()
        val title = noticeText(n.changeTitle(hidden()))
        val names = noticeText(where(computers)).takeUnless { n.cause == "hub-changed" }
        val text = n.text?.takeIf { !hidden() && asks() }?.let { noticeText(it, HUB_TEXT) }
        val child =
            Child(
                n,
                "$title · ${text ?: names ?: n.words()}",
                old?.token ?: UUID.randomUUID().toString(),
                "",
                title,
                names.takeIf { text != null },
                text ?: names,
                computers = computers,
            )
        put(key, child, alert = false)
    }

    private val lettingIn = mutableMapOf<NoticeSubject, Long>()

    /** This phone has a connection to [computer] now, so its notices belong to that one. */
    fun belong(computer: String, connection: String) {
        for ((key, child) in children.toMap()) if (key.machine == computer) {
            val target = NoticeDestination(connection, key.subject)
            discard(key)
            if (target !in children) put(target, child, alert = false) else summary()
        }
    }

    fun ended(computer: String, machine: String, notice: HubNotice.Ended) = remove { key, child ->
        key.subject == notice.subject &&
            (!child.directRequest || child.notice.id == notice.id) &&
            (child.hub?.computer == computer || key.machine == machine) &&
            child.actions?.sent != true &&
            !child.works
    }

    /** Leaves out what was asked and how answers start, as the person wants from now on. */
    fun hideTexts() {
        for ((key, child) in children.toMap()) {
            if (child.ending != null && child.notice.cause != "device-let-in") hideText(key, child)
        }
    }

    private fun hideText(key: NoticeDestination, child: Child) {
        val plain =
            Child(
                child.notice,
                child.line,
                child.token,
                child.epoch,
                child.title,
                child.subText,
                hub = child.hub,
                computers = child.computers,
                thread = child.thread,
                words = child.words,
            )
        plain.listed = child.listed
        plain.over = child.over
        child.actions?.cancel()
        children[key] = plain
        render(key, plain)
    }

    private fun blocked(n: SessionNotice) =
        manager.getNotificationChannel(n.channel)?.importance == NotificationManager.IMPORTANCE_NONE

    private fun put(key: NoticeDestination, child: Child, alert: Boolean) {
        val before = children.remove(key)
        before?.actions?.cancel()
        val silent = !alert || before?.works == true && child.notice.cause == "finished"
        children[key] = child
        trim()
        render(key, child, silent = silent, initial = true)
        summary()
    }

    /** [name] is null when it says nothing new, as the only connection's. */
    fun show(
        machine: String,
        name: String?,
        directory: DirectorySnapshot,
        n: SessionNotice,
        mode: NoticeDelivery,
        onScreen: NoticeDestination?,
        automation: String? = null,
    ): Boolean {
        val key = NoticeDestination(machine, n.subject)
        if (mode == NoticeDelivery.SKIP || key == onScreen) return false
        val epoch = directory.cursor?.epoch ?: return false
        val old = children[key]
        if (old?.epoch == epoch && old.notice.id == n.id) return false
        val row = directory.session(n.subject.id)?.let(directory::sessionRow)
        if (row == null && n.subject.about == NoticeAbout.SESSION || !n.matches(directory))
            return false
        val needs = n.cause == "needs-you"
        if (blocked(n)) return false
        if (!allowed) return !granted && needs
        val mission = row?.takeUnless { hidden() }?.let { directory.missionOf(it, n.cause) }
        val title =
            when {
                n.subject.guest -> noticeText(n.guestTitle(hidden()))
                row == null -> noticeText(automation.takeUnless { hidden() } ?: AN_AUTOMATION)
                hidden() -> "Session in " + noticeText(row.project)
                else -> noticeText(mission?.title ?: row.title)
            }
        val thread = mission?.thread?.let { noticeText(it, THREAD_TITLE) }
        val isMessage = mission?.isMessage == true
        val words = if (isMessage) "New message" else n.words()
        val same = old?.takeIf { it.notice.id == n.id && it.hub != null }
        val token = same?.token ?: UUID.randomUUID().toString()
        val child =
            Child(
                n,
                "$title · ${listOfNotNull(thread, words).joinToString(": ")}",
                token,
                epoch,
                title,
                listOfNotNull(name?.take(202), row?.project)
                    .joinToString(" · ")
                    .ifEmpty { null }
                    ?.let(::noticeText),
                (n.text?.let { noticeText(it, HUB_TEXT) }
                        ?: row?.session?.let {
                            if (needs) it.asked() else it.ending(words.takeUnless { isMessage })
                        }
                        ?: same?.ending?.takeIf { thread == null })
                    ?.takeIf { !hidden() && asks() },
                same?.hub,
                thread = thread,
                words = words,
            )
        put(key, child, alert = mode == NoticeDelivery.ALERT && same == null)
        return false
    }

    /** Puts the name of an automation on its notice, once it was read. */
    fun named(machine: String, id: String, name: String) {
        val key = NoticeDestination(machine, NoticeSubject(id, NoticeAbout.AUTOMATION))
        val old = children[key]?.takeIf { it.title == AN_AUTOMATION } ?: return
        if (hidden()) return
        val title = noticeText(name)
        val child =
            Child(
                old.notice,
                "$title · ${old.notice.words()}",
                old.token,
                old.epoch,
                title,
                old.subText,
                hub = old.hub,
            )
        children[key] = child
        render(key, child)
        summary()
    }

    fun follow(id: String, machine: MachineSessions, saved: () -> Boolean) {
        for ((key, child) in children.toMap()) {
            if (key.machine != id || child.notice.cause != "needs-you" || children[key] !== child)
                continue
            if (child.actions?.sent == true) continue
            if (hidden() || !asks()) {
                if (child.actions != null) hideText(key, child)
                continue
            }
            val current = machine.link.directory.snapshot.value
            val summary = current.sessionData(key.id)?.request
            if (
                summary == null ||
                    summary.id != child.notice.request?.id ||
                    summary.kind !in setOf("approval", "question", "trust", "secret") ||
                    current.cursor?.epoch != child.epoch ||
                    !child.notice.matches(current)
            ) {
                child.actions?.cancel()
                if (child.actions != null) render(key, child)
                child.actions = null
                continue
            }
            if (child.actions?.summary != summary) {
                child.actions?.cancel()
                if (child.actions != null) render(key, child)
                child.actions =
                    NoticeAnswers(
                        context,
                        key,
                        machine,
                        child.epoch,
                        summary,
                        saved,
                        { posted(key, child) },
                        { status, preview, actions ->
                            if (children[key] === child)
                                render(key, child, status, preview, actions)
                        },
                        { if (children[key] === child) opened(key) },
                        { answered(key, child) },
                        { reconcile(id, machine.link.directory.snapshot.value) },
                    )
            }
            child.actions?.follow()
        }
    }

    fun answer(intent: Intent, refused: Boolean = false) {
        val key = intent.answerDestination() ?: return
        val child = children[key] ?: return
        if (
            child.notice.cause != "needs-you" ||
                child.notice.request?.id != intent.getStringExtra("request")
        )
            return
        val actions = child.actions
        if (actions != null && !refused) return actions.accept(intent)
        actions?.cancel()
        child.actions = null
        render(key, child, status = "Answer not sent. Open the session to answer.")
    }

    private fun render(
        key: NoticeDestination,
        child: Child,
        status: String? = null,
        preview: NoticePreview? = null,
        actions: List<NotificationCompat.Action> = emptyList(),
        silent: Boolean = true,
        initial: Boolean = false,
    ) {
        val n = child.notice
        val needs = n.cause == "needs-you"
        val channel = n.channel
        val token = child.token
        val epoch = child.epoch
        val expanded = preview?.expanded ?: child.ending
        val extras =
            Bundle().apply {
                putAll(checkNotNull(key.into(Intent()).extras))
                putString("epoch", epoch)
                putString("id", n.id)
                putString("cause", n.cause)
                putString("request", n.request?.id)
                putString("kind", n.request?.kind)
                putString("token", token)
                putString("line", child.line)
                if (needs || child.thread != null)
                    putString("asked", preview?.short ?: child.ending)
                putString("thread", child.thread)
                putString("words", child.words)
                putString("hub", child.hub?.computer)
                putStringArray("computers", child.computers.toTypedArray())
            }
        val publicText =
            when {
                n.subject.automation -> "An automation failed"
                n.subject.guest -> n.guestTitle(hidden = true)
                n.subject.change -> n.changeTitle(hidden = true)
                needs -> "A session needs you"
                child.works -> "A session is working"
                else -> "A session " + n.cause
            }
        val notification =
            privateBuilder(channel, publicText)
                .setContentTitle(child.title)
                .setContentText(child.of(status ?: preview?.short ?: child.ending ?: child.words))
                .setSubText(child.subText)
                .apply {
                    if (expanded != null)
                        setStyle(
                            NotificationCompat.BigTextStyle().bigText(child.of(expanded)).also {
                                if (status != null) it.setBigContentTitle(status)
                            }
                        )
                    actions.forEach { addAction(it) }
                }
                .setContentIntent(tap(key.takeUnless { it.subject.change }))
                .apply { if (n.subject.change) setTimeoutAfter(DAY) }
                .apply { if (child.works) setProgress(0, 0, true) }
                .setAutoCancel(true)
                .setDeleteIntent(delete(token))
                .setGroup(GROUP)
                .setSilent(silent)
                .setWhen(minOf(n.at, System.currentTimeMillis()))
                .setShowWhen(true)
                .addExtras(extras)
                .build()
        if (initial || posted(key, child)) {
            post(key.tag, 1, notification)
            posted(key, child)
        } else if (children.remove(key, child)) {
            child.actions?.cancel()
            summary()
        }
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
                .setContentText(
                    if (children.keys.any { it.subject.about != NoticeAbout.SESSION })
                        "${children.size} notifications"
                    else if (children.size == 1) "1 session" else "${children.size} sessions"
                )
                .setGroup(GROUP)
                .setGroupSummary(true)
                .setContentIntent(tap())
                .setDeleteIntent(delete(children.values.joinToString(",") { it.token }))
                .setStyle(inbox)
                .build(),
        )
    }
}
