package io.github.wilsonwan.whaleshark

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED
import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
import android.app.ApplicationExitInfo.*
import android.content.Context
import android.content.ContextWrapper
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.time.ZoneId
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowActivityManager

private const val NOW = 1_800_000_000_000L
private const val FIRST_FRAMES = 4

@RunWith(RobolectricTestRunner::class)
class ClosingReportTest {
    @get:Rule val folder = TemporaryFolder()
    private val app = ApplicationProvider.getApplicationContext<WhalesharkApp>()
    private var root: File? = null
    private var now = NOW
    private var before: Thread.UncaughtExceptionHandler? = null
    private val ended = mutableListOf<Throwable>()

    private val context =
        object : ContextWrapper(app) {
            override fun getNoBackupFilesDir() = root ?: folder.root
        }

    private val file = ClosingFile { folder.root }

    @Before
    fun remember() {
        before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { _, failure ->
            synchronized(ended) { ended += failure }
        }
    }

    @After fun restore() = Thread.setDefaultUncaughtExceptionHandler(before)

    private fun TestScope.reports(pid: Int = 7) =
        ClosingReports(
            context,
            backgroundScope,
            StandardTestDispatcher(testScheduler),
            pid,
            { now },
        )

    private suspend fun TestScope.found() = reports(pid = 99).apply { load() }.report

    private fun fail(failure: Throwable) =
        checkNotNull(Thread.getDefaultUncaughtExceptionHandler())
            .uncaughtException(Thread.currentThread(), failure)

    private fun end(
        reason: Int,
        at: Long = NOW - 1000,
        pid: Int = 7,
        importance: Int = IMPORTANCE_FOREGROUND,
        process: String = app.packageName,
        version: String? = "0.0.13",
        description: String? = null,
        trace: InputStream? = null,
    ) =
        shadowOf(app.getSystemService(ActivityManager::class.java))
            .addApplicationExitInfo(
                ShadowActivityManager.ApplicationExitInfoBuilder.newBuilder()
                    .setPid(pid)
                    .setReason(reason)
                    .setImportance(importance)
                    .setTimestamp(at)
                    .setProcessName(process)
                    .setProcessStateSummary(version?.encodeToByteArray())
                    .setDescription(description)
                    .setTraceInputStream(trace)
                    .build()
            )

    @Test
    fun theErrorIsOnDiskBeforeTheEarlierHandlerIsCalled() = runTest {
        var keptThen: ClosingReport? = null
        Thread.setDefaultUncaughtExceptionHandler { _, failure ->
            keptThen = file.read()
            ended += failure
        }
        reports().watch()
        val failure = IllegalStateException("No room", IOException("The disk is full"))
        thread { throw failure }.join()
        assertEquals(listOf<Throwable>(failure), ended)
        val report = checkNotNull(keptThen)
        assertEquals(report, found())
        assertEquals(ClosingKind.APP, report.kind)
        assertFalse(report.seen)
        val text = report.text(ZoneId.of("Europe/Berlin"))
        val lines = text.lines()
        assertEquals("Whaleshark $shownAppVersion", lines[0])
        assertTrue(lines[1], lines[1].startsWith("Android "))
        assertEquals("Closed 2027-01-15T09:00:00+01:00", lines[2])
        assertEquals("Error in the app", lines[3])
        assertEquals("", lines[4])
        assertEquals("java.lang.IllegalStateException: No room", lines[5])
        assertTrue(lines[6], lines[6].startsWith("    at io.github.wilsonwan.whaleshark.Closing"))
        assertTrue("Caused by: java.io.IOException: The disk is full" in lines)
    }

    @Test
    fun theEarlierHandlerIsCalledWhenNothingCanBeWritten() = runTest {
        reports().watch()
        val unreadable =
            object : RuntimeException() {
                override val message
                    get() = throw OutOfMemoryError("again")
            }
        fail(unreadable)
        root = folder.newFile("no-folder")
        reports().watch()
        val second = IllegalStateException()
        fail(second)
        assertEquals(listOf(unreadable, second), ended)
        root = null
        assertNull(found())
    }

    @Test
    fun twoInstallationsMakeNoChainAndTheEndOfTheAppPutsTheEarlierBack() = runTest {
        val earlier = Thread.getDefaultUncaughtExceptionHandler()
        val first = reports().apply { watch() }
        val second = reports().apply { watch() }
        fail(IllegalStateException())
        assertEquals(1, ended.size)
        first.close()
        assertNotSame(earlier, Thread.getDefaultUncaughtExceptionHandler())
        second.close()
        assertSame(earlier, Thread.getDefaultUncaughtExceptionHandler())
    }

    @Test
    fun ofTwoErrorsAtOnceTheFirstIsKeptAndBothAreHandedOn() = runTest {
        val writes = CountDownLatch(1)
        val goesOn = CountDownLatch(1)
        root = folder.newFolder("held")
        val held =
            object : ContextWrapper(app) {
                override fun getNoBackupFilesDir(): File {
                    writes.countDown()
                    goesOn.await()
                    return folder.root
                }
            }
        ClosingReports(held, backgroundScope, pid = 7, now = { now }).watch()
        val first = thread { fail(IllegalStateException("first")) }
        writes.await()
        val second = thread { fail(IllegalStateException("second")) }
        while (second.state != Thread.State.TIMED_WAITING) Thread.sleep(1)
        assertTrue(synchronized(ended) { ended.isEmpty() })
        goesOn.countDown()
        first.join()
        second.join()
        assertEquals(setOf("first", "second"), ended.map { it.message }.toSet())
        root = null
        val trace = checkNotNull(found()?.trace)
        assertTrue(trace, trace.startsWith("java.lang.IllegalStateException: first"))
    }

    private fun Throwable.deep(name: String, frames: Int) = apply {
        stackTrace =
            Array(frames) {
                StackTraceElement("$name.Screen".padEnd(120, 'x'), "draw$it", "Screen.kt", it)
            }
    }

    @Test
    fun aLongTraceLosesTheMiddleAndNeverTheStartOfACause() {
        val root = IOException("r".repeat(900)).deep("root", 900)
        val failure = IllegalStateException("m".repeat(501), root).deep("top", 40_000)
        val trace = failure.closingTrace()
        assertTrue("${trace.length}", trace.length in MAX_TRACE - 1000..MAX_TRACE)
        val lines = trace.lines()
        assertEquals("java.lang.IllegalStateException: ${"m".repeat(500)}…", lines[0])
        val caused = lines.indexOf("Caused by: java.io.IOException: ${"r".repeat(500)}…")
        for (frame in 0 until FIRST_FRAMES) {
            assertTrue(lines[1 + frame], "draw$frame(" in lines[1 + frame])
            assertTrue(lines[caused + 1 + frame], "draw$frame(" in lines[caused + 1 + frame])
        }
        val top = lines.subList(1, caused)
        val left = top.single { "left out" in it }
        assertEquals("    … ${40_000 - (top.size - 1)} left out …", left)
        assertTrue(top.last(), "draw39999(" in top.last())
    }

    @Test
    fun aShortTraceIsWhole() {
        val failure = IllegalStateException().deep("top", 30)
        assertEquals(31, failure.closingTrace().lines().size)
        assertFalse("left out" in failure.closingTrace())
    }

    @Test
    fun theFramesThatACauseSharesAreNotRepeated() {
        val around = IllegalStateException().deep("top", 30)
        val cause = IOException()
        cause.stackTrace =
            Array(10) { StackTraceElement("Reader", "read", "Reader.kt", it) } +
                around.stackTrace.drop(5)
        val lines = around.initCause(cause).closingTrace().lines()
        assertEquals("Caused by: java.io.IOException", lines[31])
        assertEquals("    … 25 more, as above", lines.last())
        assertEquals(31 + 1 + 10 + 1, lines.size)
    }

    @Test
    fun manyCausesAndACircleStillEnd() {
        var failure: Throwable = IOException("root").deep("root", 500)
        repeat(60) { failure = IllegalStateException("$it".repeat(900), failure).deep("c$it", 500) }
        val trace = failure.closingTrace()
        assertTrue("${trace.length}", trace.length <= MAX_TRACE)
        assertTrue("… 49 causes left out …" in trace)
        assertTrue("Caused by: java.io.IOException: root" in trace)
        val one = IllegalStateException("one")
        val two = IllegalStateException("two", one)
        one.initCause(two)
        assertEquals(1, one.closingTrace().lines().count { it.startsWith("Caused by: ") })
    }

    @Test
    fun aMessageIsNotCutInTheMiddleOfACharacter() {
        assertEquals("ab…", "ab🐋c".cut(3))
        assertEquals("ab🐋…", "ab🐋c".cut(4))
        assertEquals("ab🐋c", "ab🐋c".cut(5))
    }

    @Test
    fun onlyAnEndThatNobodyWantedCounts() {
        assertEquals(ClosingKind.APP, closingKind(REASON_CRASH, IMPORTANCE_CACHED))
        assertEquals(ClosingKind.NATIVE, closingKind(REASON_CRASH_NATIVE, IMPORTANCE_CACHED))
        assertEquals(ClosingKind.SILENT, closingKind(REASON_ANR, IMPORTANCE_CACHED))
        assertEquals(ClosingKind.MEMORY, closingKind(REASON_LOW_MEMORY, IMPORTANCE_FOREGROUND))
        assertNull(closingKind(REASON_LOW_MEMORY, IMPORTANCE_VISIBLE))
        for (reason in
            listOf(
                REASON_UNKNOWN,
                REASON_EXIT_SELF,
                REASON_SIGNALED,
                REASON_INITIALIZATION_FAILURE,
                REASON_PERMISSION_CHANGE,
                REASON_EXCESSIVE_RESOURCE_USAGE,
                REASON_USER_REQUESTED,
                REASON_USER_STOPPED,
                REASON_DEPENDENCY_DIED,
                REASON_OTHER,
                REASON_FREEZER,
                REASON_PACKAGE_STATE_CHANGE,
                REASON_PACKAGE_UPDATED,
            )) assertNull("$reason", closingKind(reason, IMPORTANCE_FOREGROUND))
    }

    @Test
    fun whatAndroidKnowsBecomesTheReport() = runTest {
        end(REASON_CRASH_NATIVE, at = NOW - 5000, description = "older")
        end(REASON_USER_REQUESTED, at = NOW - 500, pid = 9)
        end(REASON_LOW_MEMORY, at = NOW - 1000, pid = 8, description = " ")
        val report = checkNotNull(found())
        assertEquals(8, report.pid)
        assertEquals(NOW - 1000, report.at)
        assertEquals("0.0.13", report.app)
        assertEquals(ClosingKind.MEMORY, report.kind)
        assertNull(report.said)
        assertNull(report.trace)
        assertTrue(report.text(ZoneId.of("UTC")).endsWith("\nOut of memory"))
    }

    @Test
    fun theDrawingProcessAndAnOlderVersionGiveNoReport() = runTest {
        for (reason in listOf(REASON_CRASH, REASON_CRASH_NATIVE, REASON_ANR, REASON_LOW_MEMORY)) {
            end(reason, process = "${app.packageName}:drawing")
            end(reason, version = null)
        }
        assertNull(found())
    }

    @Test
    fun aNativeTraceIsNotRead() = runTest {
        val untouched =
            object : InputStream() {
                override fun read() = throw AssertionError()
            }
        end(REASON_CRASH_NATIVE, description = "crash", trace = untouched)
        val report = checkNotNull(found())
        assertEquals("crash", report.said)
        assertNull(report.trace)
    }

    @Test
    fun oneEndGivesOneReport() = runTest {
        reports().watch()
        fail(IllegalStateException("mine"))
        val mine = file.read()
        end(REASON_CRASH, at = NOW + 1.minutes.inWholeMilliseconds, description = "crash")
        now += 2.minutes.inWholeMilliseconds
        assertEquals(mine, found())
        end(REASON_CRASH, at = now, pid = 8, description = "crash")
        assertEquals(8, found()?.pid)
    }

    @Test
    fun anErrorWhoseMessageStayedOpenIsStillOneEnd() = runTest {
        reports().watch()
        fail(IllegalStateException("mine"))
        val mine = file.read()
        end(REASON_CRASH, at = NOW + 20)
        assertEquals(mine, found())
        now += 10.minutes.inWholeMilliseconds
        end(REASON_CRASH, at = now)
        assertEquals(mine, found())
        end(REASON_CRASH, at = now + 1, pid = 8)
        assertEquals(8, found()?.pid)
    }

    @Test
    fun aLaterEndOfTheSameNumberIsAnotherOne() = runTest {
        reports().watch()
        fail(IllegalStateException("mine"))
        now += 5.minutes.inWholeMilliseconds
        end(REASON_ANR, at = now)
        assertEquals(ClosingKind.SILENT, found()?.kind)
    }

    @Test
    fun anOlderEndDoesNotTakeThePlaceOfANewerReport() = runTest {
        reports().watch()
        fail(IllegalStateException("mine"))
        end(REASON_CRASH_NATIVE, at = NOW - 1000, pid = 6)
        assertEquals(ClosingKind.APP, found()?.kind)
    }

    @Test
    fun anEndIsLookedAtOnce() = runTest {
        end(REASON_ANR)
        assertNotNull(found())
        file.delete()
        assertNull(found())
    }

    @Test
    fun aClockThatWasSetBackHidesNoNewEnd() = runTest {
        end(REASON_USER_REQUESTED, at = NOW + 300.days.inWholeMilliseconds, pid = 3)
        assertNull(found())
        end(REASON_ANR, at = NOW)
        assertEquals(NOW, found()?.at)
    }

    private val threads =
        """
        ----- pid 7 at 2027-01-15 09:00:00.000000000+0100 -----
        Cmd line: io.github.wilsonwan.whaleshark

        "Signal Catcher" daemon prio=10 tid=2 Runnable
          at secret.Other.wait(Other.kt:1)

        "main" prio=5 tid=1 Sleeping
          | group="main" sCount=1
          at java.lang.Thread.sleep(Native method)
          at io.github.wilsonwan.whaleshark.Slow.load(Slow.kt:12)

        "worker" prio=5 tid=3 Waiting
          at secret.Other.work(Other.kt:2)
        """
            .trimIndent()

    @Test
    fun ofAnAppThatDidNotAnswerOnlyTheMainThreadIsKept() = runTest {
        end(
            REASON_ANR,
            description = "Input dispatching timed out",
            trace = threads.byteInputStream(),
        )
        val text = checkNotNull(found()).text(ZoneId.of("UTC"))
        assertTrue(
            text,
            text.endsWith(
                """
                Did not answer

                Input dispatching timed out

                "main" prio=5 tid=1 Sleeping
                  | group="main" sCount=1
                  at java.lang.Thread.sleep(Native method)
                  at io.github.wilsonwan.whaleshark.Slow.load(Slow.kt:12)
                """
                    .trimIndent()
            ),
        )
    }

    @Test
    fun aTraceThatCannotBeReadIsLeftOut() = runTest {
        val broken =
            object : InputStream() {
                private val start = threads.byteInputStream()

                override fun read() =
                    start.read().also { if (start.available() < 20) throw IOException("gone") }
            }
        assertNull(mainThread(broken))
        assertNull(mainThread("no threads here".byteInputStream()))
        assertNull(mainThread(byteArrayOf(-1, 0, 10, -2, 34).inputStream()))
        val long = "\"main\" prio=5\n" + "  at some.Place.of(It.kt)\n".repeat(9000)
        val shown = checkNotNull(mainThread(long.byteInputStream()))
        assertTrue(shown.length <= MAX_TRACE && "left out" in shown)
        end(REASON_ANR)
        val report = checkNotNull(found())
        assertEquals(ClosingKind.SILENT, report.kind)
        assertNull(report.trace)
    }

    @Test
    fun afterSevenDaysTheReportIsGone() = runTest {
        end(REASON_ANR, at = NOW)
        now = NOW + 7.days.inWholeMilliseconds - 1
        assertNotNull(found())
        now++
        assertNull(found())
        assertNull(file.read())
        end(REASON_ANR, at = NOW + 1, pid = 8)
        now += 7.days.inWholeMilliseconds
        assertNull(found())
    }

    @Test
    fun aReportFromTheFutureIsFresh() = runTest {
        reports().watch()
        fail(IllegalStateException())
        now -= 30.days.inWholeMilliseconds
        assertNotNull(found())
    }

    @Test
    fun whatThePersonHasSeenStaysAndIsNotOfferedAgain() = runTest {
        end(REASON_ANR)
        val reports = reports(pid = 99).apply { load() }
        assertFalse(checkNotNull(reports.report).seen)
        reports.see()
        testScheduler.runCurrent()
        assertTrue(checkNotNull(found()).seen)
    }

    @Test
    fun seeingAnOldReportDoesNotTakeThePlaceOfTheNewOne() = runTest {
        end(REASON_ANR)
        val reports = reports(pid = 99).apply { load() }
        reports.watch()
        reports.see()
        fail(IllegalStateException())
        testScheduler.runCurrent()
        assertEquals(ClosingKind.APP, file.read()?.kind)
    }

    @Test
    fun aFileThatCannotBeReadIsNoReport() = runTest {
        reports().watch()
        fail(IllegalStateException())
        val kept = File(folder.root, "closing-report")
        val whole = kept.readText()
        for (text in
            listOf(
                "",
                whole.dropLast(1),
                "{}",
                "[]",
                whole.replace("\"APP\"", "\"LATER\""),
                " ".repeat(300_000) + whole,
            )) {
            kept.writeText(text)
            assertNull(text.take(50), found())
        }
    }

    @Test
    fun theVersionFitsWhatAndroidTakes() {
        assertEquals("0.0.14", summary("0.0.14").decodeToString())
        val long = summary("0.0.14 " + "ü".repeat(100))
        assertEquals(127, long.size)
        assertTrue(long.decodeToString().endsWith("ü"))
    }

    @Test
    fun theAppInstallsItAndTakesItAway() {
        val fresh = EndingApp()
        val attach =
            ContextWrapper::class
                .java
                .getDeclaredMethod(
                    "attachBaseContext",
                    Context::class.java,
                )
        attach.isAccessible = true
        attach.invoke(fresh, app.baseContext)
        assertTrue(Thread.getDefaultUncaughtExceptionHandler() is ClosingHandler)
        fresh.closing.close()
        fail(IllegalStateException())
        assertEquals(1, ended.size)
    }
}
