package io.github.wilsonwan.whaleshark

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED
import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
import android.app.ApplicationExitInfo.*
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.io.File
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowActivityManager

private val crash = ProcessEnd(REASON_CRASH, IMPORTANCE_FOREGROUND)
private val notResponding = ProcessEnd(REASON_ANR, IMPORTANCE_FOREGROUND)

@RunWith(RobolectricTestRunner::class)
class VisualNotesTest {
    @get:Rule val folder = TemporaryFolder()
    private val file by lazy { File(folder.root, "visual-notes") }
    private var free = true

    private fun TestScope.notes(
        end: ProcessEnd? = null,
        root: File = folder.root,
        asked: (Int, Long) -> Unit = { _, _ -> },
    ) =
        VisualNotes(
            { root },
            backgroundScope,
            StandardTestDispatcher(testScheduler),
            main = { if (free) it.run() },
            pid = 7,
            now = { 1000 },
            end = { pid, since ->
                asked(pid, since)
                end
            },
        )

    private fun key(page: Int, version: Long = 1) = VisualKey("s", "p$page", version)

    @Test
    fun aVisualThatWasAppearingAtACrashIsStopped() = runTest {
        notes().appears(key(1))
        val asked = mutableListOf<Pair<Int, Long>>()
        val next = notes(crash) { pid, since -> asked += pid to since }
        assertTrue(next.stopped(key(1)))
        assertFalse(next.stopped(key(1, version = 2)))
        assertFalse(next.stopped(key(2)))
        assertEquals(listOf(7 to 1000L), asked)
        assertTrue(notes().stopped(key(1)))
    }

    @Test
    fun aDrawnOrLeftVisualIsNotBlamed() = runTest {
        val notes = notes()
        notes.appears(key(1))
        notes.appears(key(2))
        notes.drawn(key(1))
        notes.gone(key(2))
        testScheduler.runCurrent()
        assertFalse(file.exists())
        val next = notes(crash)
        assertFalse(next.stopped(key(1)))
        assertFalse(next.stopped(key(2)))
    }

    @Test
    fun aStoppedVisualIsClearedOnlyWhenItIsDrawn() = runTest {
        notes().appears(key(1))
        val next = notes(crash)
        assertTrue(next.stopped(key(1)))
        next.appears(key(1))
        next.gone(key(1))
        assertTrue(next.stopped(key(1)))
        next.appearsAgain(key(1))
        next.drawn(key(1))
        assertFalse(next.stopped(key(1)))
        assertFalse(notes().stopped(key(1)))
    }

    @Test
    fun onlyAMainThreadHeldForLongIsBlamedWhenAndroidEndsTheApp() = runTest {
        for ((seconds, blamed) in listOf(3 to false, 5 to true)) {
            file.delete()
            free = true
            val notes = notes()
            notes.appears(key(1))
            delay(1000)
            free = false
            delay(seconds * 1000L)
            assertEquals(blamed, notes(notResponding).stopped(key(1)))
            notes.gone(key(1))
            testScheduler.runCurrent()
        }
    }

    @Test
    fun aMainThreadIsHeldUntilItStaysFree() = runTest {
        val waiting = mutableListOf<Runnable>()
        val notes =
            VisualNotes(
                { folder.root },
                backgroundScope,
                StandardTestDispatcher(testScheduler),
                main = { if (free) it.run() else waiting += it },
                end = { _, _ -> null },
            )
        val copy = folder.newFolder()
        suspend fun blamed(): Boolean {
            file.copyTo(File(copy, file.name), overwrite = true)
            return notes(notResponding, root = copy).stopped(key(1))
        }
        free = false
        notes.appears(key(1))
        delay(5000)
        free = true
        waiting.forEach { it.run() }
        delay(500)
        assertTrue(blamed())
        free = false
        delay(2000)
        assertTrue(blamed())
        free = true
        waiting.forEach { it.run() }
        delay(3000)
        assertFalse(blamed())
    }

    @Test
    fun theListKeepsTheNewestOnly() = runTest {
        for (page in 1..MAX_STOPPED + 1) notes(crash).appears(key(page))
        val last = notes(crash)
        assertFalse(last.stopped(key(1)))
        for (page in 2..MAX_STOPPED + 1) assertTrue(last.stopped(key(page)))
    }

    @Test
    fun aDamagedNoteIsLeftOut() = runTest {
        for (text in listOf("", "{", "{\"stopped\":[[1]]}", "x".repeat(20_000))) {
            file.writeText(text)
            val notes = notes(crash)
            assertFalse(notes.stopped(key(1)))
            notes.appears(key(1))
            assertTrue(notes(crash).stopped(key(1)))
        }
    }

    @Test
    fun theLastExitDecidesTogetherWithWhatTheAppDid() {
        fun blamed(reason: Int, held: Boolean, importance: Int = IMPORTANCE_FOREGROUND) =
            broughtDown(held, ProcessEnd(reason, importance))

        for (reason in listOf(REASON_CRASH, REASON_CRASH_NATIVE, REASON_LOW_MEMORY)) {
            assertTrue(blamed(reason, held = false))
            assertFalse(blamed(reason, held = false, IMPORTANCE_CACHED))
            assertTrue(blamed(reason, held = true, IMPORTANCE_CACHED))
        }
        for (reason in
            listOf(
                REASON_ANR,
                REASON_USER_REQUESTED,
                REASON_USER_STOPPED,
                REASON_SIGNALED,
                REASON_UNKNOWN,
            )) {
            assertFalse(blamed(reason, held = false))
            assertTrue(blamed(reason, held = true))
        }
        for (reason in
            listOf(
                REASON_EXIT_SELF,
                REASON_PACKAGE_UPDATED,
                REASON_PERMISSION_CHANGE,
                REASON_DEPENDENCY_DIED,
                REASON_FREEZER,
                REASON_OTHER,
            )) assertFalse(blamed(reason, held = true))
        assertFalse(broughtDown(held = false, end = null))
        assertTrue(broughtDown(held = true, end = null))
    }

    @Test
    fun androidIsAskedForTheEndOfThatProcessOnly() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        shadowOf(context.getSystemService(ActivityManager::class.java))
            .addApplicationExitInfo(
                ShadowActivityManager.ApplicationExitInfoBuilder.newBuilder()
                    .setPid(7)
                    .setReason(REASON_ANR)
                    .setImportance(IMPORTANCE_FOREGROUND)
                    .setTimestamp(1000)
                    .build()
            )
        assertEquals(REASON_ANR, context.processEnd(7, since = 1000)?.reason)
        assertNull(context.processEnd(7, since = 1001))
        assertNull(context.processEnd(8, since = 1000))
    }
}
