package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Dialog as AndroidDialog
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ShortcutManager
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.widget.PopupWindow
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenu
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup
import io.github.wilsonwan.whaleshark.protocol.NoticeRequest
import io.github.wilsonwan.whaleshark.protocol.SessionNotice
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.watch.NoticeDelivery
import io.github.wilsonwan.whaleshark.watch.sessionData
import java.time.Duration
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowChoreographer

class LockRuleTest {
    private val on = LockSettings(true, LockAfter.MINUTE)

    @Test
    fun timeAwayCountsFromLeavingAndOtherAppsGetAGrace() {
        assertFalse(lockDue(on.copy(enabled = false), 0, 0, 10_000_000))
        assertFalse(lockDue(on, 0, 0, 59_999))
        assertTrue(lockDue(on, 0, 0, 60_000))
        assertFalse(lockDue(on, null, 0, PICKER_GRACE - 1))
        assertTrue(lockDue(on, null, 0, PICKER_GRACE))
        assertTrue(lockDue(on.copy(after = LockAfter.IMMEDIATELY), 5, 5, 5))
        assertFalse(lockDue(on, null, null, 10_000_000))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class AppLockStateTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    @Test
    fun itLocksAfterTheChosenTimeAwayAndRemembersTheSetting() = runTest {
        var now = 0L
        val changes = mutableListOf<LockSettings>()
        val lock = AppLock(app, backgroundScope, { now }, { changes += it })
        assertTrue(lock.hidesText)
        lock.load()
        assertFalse(lock.locked)
        assertFalse(lock.hidesText)
        lock.turn(true)
        lock.choose(LockAfter.FIVE_MINUTES)
        assertTrue(lock.hidesText)
        lock.leaving()
        now = 299_999
        lock.shown()
        assertFalse(lock.locked)
        lock.leaving()
        now += 300_000
        lock.shown()
        assertTrue(lock.locked)
        lock.unlocked()
        assertFalse(lock.locked)
        assertEquals(LockSettings(true, LockAfter.FIVE_MINUTES), changes.last())
        val stored = app.getSharedPreferences("lock", android.content.Context.MODE_PRIVATE)
        val deadline = System.currentTimeMillis() + 5000
        while (
            stored.getString("after", null) != "FIVE_MINUTES" &&
                System.currentTimeMillis() < deadline
        ) Thread.sleep(10)
        val again = AppLock(app, backgroundScope, { now })
        again.load()
        assertEquals(LockSettings(true, LockAfter.FIVE_MINUTES), again.settings.value)
        assertTrue(again.locked)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class AppLockNoticesTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    @Test
    fun noticesNameTheProjectAndOfferNoAnswers() = runTest {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val notices = Notices(app) { true }
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "m",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        testScheduler.runCurrent()
        fake.play("s1", Turn.APPROVAL)
        testScheduler.runCurrent()
        val snapshot = fake.directory.snapshot.value
        val request = checkNotNull(snapshot.sessionData("s1")?.request)
        notices.show(
            "m",
            "office",
            snapshot,
            SessionNotice("1", "s1", "needs-you", NoticeRequest(request.id, request.kind), 1),
            NoticeDelivery.ALERT,
            null,
        )
        notices.follow("m", machine) { true }
        testScheduler.runCurrent()
        val notice =
            app.getSystemService(NotificationManager::class.java).activeNotifications.single {
                it.id == 1
            }
        val shown = notice.notification
        assertEquals("Session in Demo", shown.extras.getCharSequence(Notification.EXTRA_TITLE))
        assertTrue(shown.actions.isNullOrEmpty())
        val title = checkNotNull(snapshot.sessionData("s1")).title
        if (title.isNotEmpty()) assertFalse(shown.extras.toString().contains(title))
    }
}

class AppLockShellTest : ShellFixture() {
    private val lock
        get() = app.lock

    @Test
    fun theSettingIsRefusedWithoutAScreenLockAndAsksBeforeTurningOn() {
        lock.unavailable = { "Set a screen lock on the phone first: a PIN, pattern or password." }
        var asked = 0
        lock.confirm = { _, _, done ->
            asked++
            done(true)
        }
        openSettings("lock")
        awaitTag("app-lock-page")
        tap("app-lock-switch")
        tag("app-lock-problem").assertTextContains("Set a screen lock", substring = true)
        assertEquals(false, lock.settings.value?.enabled)
        lock.unavailable = { null }
        tap("app-lock-switch")
        compose.waitForIdle()
        assertEquals(1, asked)
        assertEquals(true, lock.settings.value?.enabled)
        tap("app-lock-after")
        tap("lock-after-FIFTEEN_MINUTES")
        assertEquals(LockAfter.FIFTEEN_MINUTES, lock.settings.value?.after)
        tag("app-lock-after").assertTextContains("After 15 minutes", substring = true)
        tap("app-lock-switch")
        assertEquals(false, lock.settings.value?.enabled)
    }

    @Test
    fun comingBackShowsOnlyTheLockUntilThePersonUnlocks() {
        var answer: ((Boolean) -> Unit)? = null
        lock.confirm = { _, _, done -> answer = done }
        compose.runOnIdle { lock.turn(true) }
        compose.runOnIdle {
            lock.leaving()
            lock.shown()
        }
        awaitTag("app-lock")
        tag("add").assertDoesNotExist()
        compose.waitUntil(5000) { answer != null }
        compose.runOnIdle { checkNotNull(answer)(false) }
        tag("unlock").assertIsEnabled().performClick()
        compose.runOnIdle { checkNotNull(answer)(true) }
        tag("app-lock").assertDoesNotExist()
        tag("add").assertExists()
    }

    private fun frames() {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(100))
        compose.waitForIdle()
    }

    private fun goAwayAndReturn() {
        lock.leaving()
        lock.shown()
    }

    @Test
    fun anOpenSheetIsBackAfterUnlocking() {
        lock.confirm = { _, _, _ -> }
        lock.unavailable = { null }
        compose.runOnIdle { lock.turn(true) }
        openSettings("lock")
        awaitTag("app-lock-page")
        tap("app-lock-after")
        tag("lock-after-HOUR").assertIsDisplayed()
        compose.runOnIdle { goAwayAndReturn() }
        frames()
        tag("app-lock").assertIsDisplayed()
        tag("lock-after-HOUR").assertIsNotDisplayed()
        compose.runOnIdle { lock.unlocked() }
        frames()
        tag("lock-after-HOUR").assertIsDisplayed()
    }

    @Test
    fun shortcutsShowTheProjectInsteadOfTheTitle() = runTest {
        openList(2)
        compose.runOnIdle { lock.turn(true) }
        val manager = app.getSystemService(ShortcutManager::class.java)
        compose.waitUntil(10000) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            manager.dynamicShortcuts.any { it.id.startsWith("session:") && it.shortLabel == "Demo" }
        }
        assertTrue(
            manager.dynamicShortcuts
                .filter { it.id.startsWith("session:") }
                .all { it.shortLabel == "Demo" }
        )
    }
}

/** Notes whether its window was ever laid out while it was not hidden, as it is before it shows. */
private class Noted(context: Context) : View(context) {
    var shown = false
        private set

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        if (isAttachedToWindow && rootView.visibility == VISIBLE) shown = true
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class AppLockWindowsTest {
    private val owner = Robolectric.buildActivity(MainActivity::class.java)
    private val activity by lazy { owner.setup().get() }
    private val kinds = 7

    /** Frames come at the pace of a screen, so that each window draws in the order of a phone. */
    @Before
    fun pace() {
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
    }

    @After fun end() = owner.close()

    private fun frames() = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(500))

    @Composable
    private fun Windows(note: (Noted) -> Unit) {
        val content =
            @Composable {
                AndroidView({ Noted(it).also(note) }, Modifier.size(10.dp))
            }
        Dialog({}) { content() }
        Popup { content() }
        DropdownMenu(true, {}) { content() }
        DisposableEffect(Unit) {
            fun noted() = Noted(activity).also(note)
            val decor = activity.window.decorView
            val dialog = AndroidDialog(activity).apply { setContentView(noted()) }
            dialog.show()
            val popup = PopupWindow(noted(), 100, 100)
            popup.showAtLocation(decor, 0, 0, 0)
            val added = List(2) { noted() }
            val panel = WindowManager.LayoutParams.TYPE_APPLICATION_PANEL
            for ((view, type) in
                added zip listOf(WindowManager.LayoutParams.TYPE_APPLICATION, panel)) {
                val params = WindowManager.LayoutParams(type)
                if (type == panel) params.token = decor.windowToken
                activity.windowManager.addView(view, params)
            }
            onDispose {
                dialog.dismiss()
                popup.dismiss()
                for (view in added) activity.windowManager.removeViewImmediate(view)
            }
        }
    }

    @Test
    fun everyKindOfWindowStaysUnderTheLockWheneverItOpens() = runTest {
        var now = 0L
        val lock = AppLock(RuntimeEnvironment.getApplication(), backgroundScope, { now })
        lock.confirm = { _, _, _ -> }
        lock.load()
        lock.turn(true)
        val before = mutableListOf<Noted>()
        val meanwhile = mutableListOf<Noted>()
        var open by mutableStateOf(false)
        activity.setContent {
            LockGate(lock) {
                Windows(before::add)
                if (open) Windows(meanwhile::add)
            }
        }
        frames()
        assertEquals(List(kinds) { true }, before.map { it.shown })
        fun shown() = before.map { it.rootView.visibility == View.VISIBLE }.distinct()
        lock.choose(LockAfter.MINUTE)
        lock.hidden()
        assertEquals(listOf(false), shown())
        lock.shown()
        assertEquals(listOf(true), shown())
        lock.leaving()
        lock.hidden()
        val away = AndroidDialog(activity).apply { show() }
        now += 60_000
        lock.shown()
        assertEquals(listOf(false), shown())
        assertEquals(View.INVISIBLE, away.window?.decorView?.visibility)
        lock.hidden()
        lock.shown()
        assertEquals(listOf(false), shown())
        frames()
        open = true
        frames()
        assertEquals(List(kinds) { false }, meanwhile.map { it.shown })
        assertTrue((before + meanwhile).none { it.isShown })
        assertTrue(activity.window.decorView.isShown)
        lock.unlocked()
        frames()
        assertTrue((before + meanwhile).all { it.isShown })
    }
}
