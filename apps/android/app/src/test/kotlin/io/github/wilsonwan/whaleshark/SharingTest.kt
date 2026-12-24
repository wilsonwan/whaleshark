package io.github.wilsonwan.whaleshark

import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import androidx.activity.compose.setContent
import androidx.compose.ui.test.*
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class IncomingTest {
    private var startedApp: ScriptedApp? = null

    @After
    fun awaitStartSettingWrite() {
        val app = startedApp ?: return
        val stored = app.getSharedPreferences("start", 0)
        val deadline = System.currentTimeMillis() + 5000
        while (!stored.contains("finished") && System.currentTimeMillis() < deadline) {
            Thread.sleep(10)
        }
        assertTrue(stored.contains("finished"))
    }

    private fun application(): ScriptedApp =
        (RuntimeEnvironment.getApplication() as ScriptedApp).also { startedApp = it }

    private fun send(text: String? = null, subject: String? = null, vararg files: Uri) =
        Intent(if (files.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND).apply {
            if (text != null) putExtra(Intent.EXTRA_TEXT, text)
            if (subject != null) putExtra(Intent.EXTRA_SUBJECT, subject)
            if (files.size == 1) putExtra(Intent.EXTRA_STREAM, files[0])
            if (files.size > 1)
                putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(files.toList()))
        }

    @Test
    fun readsTextSubjectAndFilesOfSendAndSendMultiple() {
        val link = send("https://example.com/a", "A page").incoming()!!
        assertEquals("A page\nhttps://example.com/a", link.text)
        assertEquals("Read this", send("Read this", "Read").incoming()!!.text)
        assertEquals("Read\n\nthis", send("Read\n\nthis", "Read this").incoming()!!.text)
        val one = Uri.parse("content://picks/1")
        val two = Uri.parse("content://picks/2")
        assertEquals(listOf(one), send(files = arrayOf(one)).incoming()!!.files)
        assertEquals(listOf(one, two), send(files = arrayOf(one, two, one)).incoming()!!.files)
    }

    @Test
    fun anythingElseIsNothing() {
        assertNull(Intent(Intent.ACTION_VIEW).putExtra(Intent.EXTRA_TEXT, "x").incoming())
        assertNull(send("  ").incoming())
        assertNull(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, "not a uri").incoming())
    }

    @Test
    fun hiddenAndReorderingCharactersAreLeftOut() {
        assertEquals("abc", visibleText("a\u202eb\u2066c\u2069"))
        assertEquals("ab", visibleText("a\u200b\ufeff\u2060b"))
        assertEquals("ab", visibleText("a" + String(Character.toChars(0xE0041)) + "b"))
        assertEquals("a\nb\tc", visibleText("a\r\nb\tc\u0007"))
        assertEquals(
            "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67 ok",
            visibleText("\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67 ok"),
        )
        val read = Incoming("a\u202eb", emptyList()).read(application())
        assertEquals("ab", read.text)
        assertEquals(listOf(HIDDEN_LEFT_OUT), read.problems)
    }

    @Test
    fun aTextLongerThanAMessageIsLeftOut() {
        val read = Incoming("x".repeat(100_001), emptyList()).read(application())
        assertEquals("", read.text)
        assertEquals(listOf(SHARED_TOO_LONG), read.problems)
    }

    @Test
    fun filesOfThisAppOrOutsideAProviderAreRefused() {
        val app = application()
        val own = Uri.parse("content://${app.packageName}.captures/x")
        val read = Incoming("", listOf(own, Uri.parse("file:///etc/hosts"))).read(app)
        assertTrue(read.files.isEmpty())
        assertEquals(2, read.problems.size)
    }

    @Test
    fun theShareActivityOpensTheAppAndHandsOverWhatCame() {
        val app = application()
        val controller =
            Robolectric.buildActivity(
                    ShareActivity::class.java,
                    send("hello").setType("text/plain"),
                )
                .create()
        val started = shadowOf(app).nextStartedActivity
        assertEquals(MainActivity::class.java.name, started.component?.className)
        assertNull(started.getStringExtra(Intent.EXTRA_TEXT))
        assertTrue(controller.get().isFinishing)
        shadowOf(android.os.Looper.getMainLooper()).idle()
        org.robolectric.shadows.ShadowLooper.runUiThreadTasksIncludingDelayedTasks()
        val deadline = System.currentTimeMillis() + 5000
        while (app.sharing.waiting == null && System.currentTimeMillis() < deadline) {
            Thread.sleep(10)
            shadowOf(android.os.Looper.getMainLooper()).idle()
        }
        assertEquals("hello", app.sharing.waiting?.text)
    }
}

class SharingShellTest : ShellFixture() {
    private fun share(intent: Intent) {
        compose.runOnIdle { app.sharing.receive(checkNotNull(intent.incoming())) }
        compose.waitUntil(5000) {
            compose.onAllNodesWithTag("start-composer").fetchSemanticsNodes().isNotEmpty() ||
                compose.onAllNodesWithTag("discard-shared").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun sharedTextOpensTheBoxAndNothingIsSent() = runTest {
        val fake = openList()
        tag("new-session").performClick()
        testScheduler.runCurrent()
        tag("message").performTextReplacement("Mine")
        tap("shade")
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "Look \u202eat this"))
        testScheduler.runCurrent()
        awaitTag("start-composer")
        tag("message").assertTextEquals("Mine\n\nLook at this")
        compose.onNodeWithText(HIDDEN_LEFT_OUT).assertExists()
        tag("new-project").assertContentDescriptionEquals("Project: Demo")
        assertNull(app.sharing.waiting)
        testScheduler.runCurrent()
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun theSameTextSharedAgainStandsInTheBoxOnce() = runTest {
        openList()
        val text = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "Look at this")
        repeat(3) {
            share(text)
            compose.waitUntil(5000) { app.sharing.waiting == null }
            tag("message").assertTextEquals("Look at this")
            tap("shade")
        }
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "And this"))
        compose.waitUntil(5000) { app.sharing.waiting == null }
        tag("message").assertTextEquals("Look at this\n\nAnd this")
    }

    @Test
    fun theSameTextSharedTwiceWhileNothingIsConnectedWaitsOnce() {
        openSavedMachine()
        val text = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "later")
        share(text)
        val first = app.sharing.waiting
        share(text)
        compose.waitUntil(5000) { app.sharing.waiting !== first }
        assertEquals("later", app.sharing.waiting!!.text)
    }

    @Test
    fun sharedFilesWaitForAnAgentThatTakesThem() = runTest {
        val provider = PickProvider()
        provider.install(app)
        shadowOf(app.contentResolver).registerInputStreamSupplier(provider.uri) {
            "pdf".byteInputStream()
        }
        val fake = openList()
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, provider.uri))
        testScheduler.runCurrent()
        awaitTag("start-composer")
        tag("shared-files").assertExists()
        tag("start").assertIsNotEnabled()
        fake.capabilities("files")
        shell.machines.value!!
            .single()
            .sessions!!
            .agents
            .refresh(checkNotNull(shell.machines.value!!.single().sessions!!.connection))
        testScheduler.runCurrent()
        compose.waitUntil(5000) {
            compose
                .onAllNodesWithText("report.pdf", substring = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        tag("shared-files").assertDoesNotExist()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("attachments.upload").size)
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun whatIsSharedIsTakenOnceAlsoByTwoWindows() = runTest {
        val provider = PickProvider()
        provider.install(app)
        shadowOf(app.contentResolver).registerInputStreamSupplier(provider.uri) {
            "pdf".byteInputStream()
        }
        openList()
        val machine = shell.machines.value!!.single()
        compose.runOnUiThread {
            compose.activity.setContent {
                repeat(2) { TakeShared(app.sharing, machine) {} }
            }
        }
        compose.runOnIdle {
            val intent = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, provider.uri)
            app.sharing.receive(checkNotNull(intent.incoming()))
        }
        val form = machine.sessions!!.newSession
        compose.waitUntil(5000) {
            compose.waitForIdle()
            form.waiting.files.isNotEmpty()
        }
        assertEquals(1, form.waiting.files.size)
        assertNull(app.sharing.waiting)
    }

    @Test
    fun openingTheAppAgainMakesNoSecondWindow() {
        val main = ComponentName(app, MainActivity::class.java)
        assertEquals(
            ActivityInfo.LAUNCH_SINGLE_TOP,
            app.packageManager.getActivityInfo(main, 0).launchMode,
        )
    }

    @Test
    fun whatIsSharedWaitsUntilAConnectionWorks() {
        openSavedMachine()
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "later"))
        tag("discard-shared").performClick()
        assertNull(app.sharing.waiting)
        tag("discard-shared").assertDoesNotExist()
    }
}
