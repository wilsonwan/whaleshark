package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Notification
import androidx.core.app.NotificationCompat
import io.github.wilsonwan.whaleshark.protocol.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class LiveSessionsTest {
    private val directory =
        snapshot(
            "p" to EntityData.Project("notes", "/notes", null),
            "old" to session(SessionState.WORKING, at = 10, title = "Old").copy(project = "p"),
            "new" to session(SessionState.WORKING, at = 50, title = "New").copy(project = "p"),
            "ask" to session(SessionState.NEEDS_YOU, at = 5, kind = "approval", title = "Ask"),
            "idle" to session(SessionState.IDLE, at = 99, title = "Idle"),
        )

    private fun running(vararg ids: String) = directory.live("m", "office", ids.toSet()).leading()

    @Test
    fun theSessionThatNeedsYouLeadsThenTheNewest() {
        val sessions = running("old", "new", "ask", "gone")
        assertEquals(listOf("ask", "new", "old"), sessions.map { it.target.id })
        assertEquals("Needs you: Approval", sessions.first().status)
        assertEquals(NoticeDestination("m", "new"), sessions[1].target)
        assertEquals("notes", sessions[1].project)
    }

    @Test
    fun oneSessionIsNamedAndSeveralAreCounted() {
        val one = Ongoing(running("new"), 0, listOf("office"))
        assertEquals("New", one.title)
        assertEquals("Working · notes", one.text)
        assertEquals("1 running", one.chip)
        assertEquals(0 to 1, one.progress)
        val two = Ongoing(running("new", "old"), 1, listOf("office", "laptop"))
        assertEquals("2 sessions running", two.title)
        assertEquals("New: Working · notes · office", two.text)
        assertEquals(1 to 3, two.progress)
        val asking = Ongoing(running("new", "ask"), 0, listOf("office"))
        assertEquals("2 sessions, one needs you", asking.title)
        assertEquals("Needs you", asking.chip)
        val away = Ongoing(running("new"), 0, listOf("office"), mapOf("m" to "office"))
        assertEquals("Reconnecting to office", away.title)
        assertEquals("New: Reconnecting · notes", away.text)
        assertEquals("Offline", away.chip)
        val waiting = Ongoing(names = listOf("office"))
        assertEquals("Watching sessions", waiting.title)
        assertEquals("office", waiting.text)
        assertNull(waiting.progress)
    }

    @Test
    fun everySessionThatNeedsYouIsCounted() {
        val more =
            snapshot(
                "a" to session(SessionState.NEEDS_YOU, at = 1, kind = "approval", title = "A"),
                "b" to session(SessionState.NEEDS_YOU, at = 2, kind = "question", title = "B"),
                "c" to session(SessionState.WORKING, at = 3, title = "C"),
            )
        val sessions = more.live("m", "office", setOf("a", "b", "c")).leading()
        assertEquals("3 sessions, 2 need you", Ongoing(sessions, names = listOf("office")).title)
    }

    @Test
    fun aComputerThatIsOffDoesNotHideTheOthers() {
        fun on(machine: String, name: String, vararg ids: String) =
            directory.live(machine, name, ids.toSet())
        val names = listOf("office", "laptop", "tower")
        val off = mapOf("off" to "laptop")
        val working =
            Ongoing(
                (on("off", "laptop", "ask") + on("m", "office", "new")).leading(),
                0,
                names,
                off,
            )
        assertEquals("New", working.title)
        assertEquals("Working · notes · office · Reconnecting to laptop", working.text)
        assertEquals("1 running", working.chip)
        assertEquals(NoticeDestination("m", "new"), working.lead?.target)
        val asking =
            Ongoing(
                (on("off", "laptop", "old") + on("m", "office", "new", "ask")).leading(),
                0,
                names,
                off,
            )
        assertEquals("2 sessions, one needs you", asking.title)
        assertEquals("Needs you", asking.chip)
        val both =
            Ongoing(on("off", "laptop", "new").leading(), 0, names, off + ("gone" to "tower"))
        assertEquals("Reconnecting to laptop, tower", both.title)
        assertEquals("New: Reconnecting · notes · laptop", both.text)
        assertEquals("Offline", both.chip)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class LiveNoticeTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val info =
        Ongoing(
            snapshot(
                    "p" to EntityData.Project("notes", "/notes", null),
                    "a" to
                        session(SessionState.WORKING, at = 2, title = "First").copy(project = "p"),
                    "b" to
                        session(SessionState.WORKING, at = 1, title = "Second").copy(project = "p"),
                )
                .live("m", "office", setOf("a", "b"))
                .leading(),
            1,
            listOf("office"),
        )

    private fun build(promoted: Boolean) =
        NotificationCompat.Builder(app, "background")
            .setSmallIcon(R.drawable.ic_whale_shark)
            .live(info, promoted)
            .build()

    @Test
    fun androidSixteenShowsALiveUpdateWithFinishedSessionsAsProgress() {
        val notice = build(promoted = true)
        assertEquals("2 sessions running", notice.extras.getCharSequence(Notification.EXTRA_TITLE))
        assertEquals(
            Notification.ProgressStyle::class.java.name,
            notice.extras.getString(Notification.EXTRA_TEMPLATE),
        )
        assertEquals(1, notice.extras.getInt(Notification.EXTRA_PROGRESS))
        assertEquals(3, notice.extras.getInt(Notification.EXTRA_PROGRESS_MAX))
        assertTrue(notice.extras.getBoolean(Notification.EXTRA_REQUEST_PROMOTED_ONGOING))
        assertEquals("2 running", notice.shortCriticalText)
    }

    @Test
    fun watchingAloneIsNoLiveUpdate() {
        val notice =
            NotificationCompat.Builder(app, "background")
                .setSmallIcon(R.drawable.ic_whale_shark)
                .live(Ongoing(names = listOf("office")), promoted = true)
                .build()
        assertFalse(notice.extras.getBoolean(Notification.EXTRA_REQUEST_PROMOTED_ONGOING))
        assertNull(notice.shortCriticalText)
    }

    @Test
    fun olderPhonesListTheSessions() {
        val notice = build(promoted = false)
        assertEquals(
            Notification.InboxStyle::class.java.name,
            notice.extras.getString(Notification.EXTRA_TEMPLATE),
        )
        assertEquals(
            listOf("First: Working · notes", "Second: Working · notes"),
            notice.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.map {
                it.toString()
            },
        )
        assertFalse(notice.extras.getBoolean(Notification.EXTRA_REQUEST_PROMOTED_ONGOING))
    }

    @Test
    fun aTapOpensTheLeadingSessionAndTheLockScreenSeesNoTitles() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val notice = app.watch.notices.ongoing(info, "run")
        val tap = shadowOf(notice.contentIntent).savedIntent
        assertEquals(NoticeDestination("m", "a"), tap.opening()?.target)
        val public = checkNotNull(notice.publicVersion)
        assertFalse(public.extras.toString().contains("First"))
        assertEquals("Stop watching", notice.actions.single().title)
        assertEquals(
            listOf(R.drawable.ic_whale_shark, R.drawable.ic_whale_shark),
            listOf(notice, public).map { it.smallIcon.resId },
        )
    }
}
