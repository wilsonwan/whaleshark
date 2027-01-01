package io.github.wilsonwan.whaleshark

import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import io.github.wilsonwan.whaleshark.protocol.legacyAttachments
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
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

@Config(qualifiers = "w400dp-h900dp-mdpi")
class SharingShellTest : ComputersFixture() {
    private fun share(intent: Intent) {
        compose.runOnIdle { app.sharing.receive(checkNotNull(intent.incoming())) }
        compose.waitUntil(5000) {
            compose.onAllNodesWithTag("start-composer").fetchSemanticsNodes().isNotEmpty() ||
                compose.onAllNodesWithTag("discard-shared").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun choosingTheCurrentComputerKeepsTheWaitingPicture() = runTest {
        computers("office" to listOf(FakeMachine.project()), "home" to emptyList())
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, picture().uri))
        awaitTag("shared-files")
        press("choose-connection")
        press("connection-office")
        tag("shared-files").assertExists()
        assertEquals("view.png", ShareFiles(app, app.scope).read().single().files.single().name)
    }

    @Test
    fun aNewFolderOnAnotherComputerTakesTheWaitingPicture() = runTest {
        val computers = computers("office" to listOf(FakeMachine.project()), "home" to emptyList())
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, picture().uri))
        awaitTag("shared-files")
        press("new-project")
        press("new-project-add")
        val home = shell.machines.value!!.single { it.entry.id == "home" }.sessions!!.newSession
        computers.getValue("home").change(FakeMachine.project("made", "Made"))
        compose.runOnIdle { home.startIn("made") }
        flush()
        assertEquals("view.png", home.waiting.files.single().name)
    }

    @Test
    fun startingTheExistingMessageOpensItsConversationWhileSharedTextWaits() = runTest {
        val fake = openList()
        val start = fake.hold("sessions.start")
        tap("new-session")
        flush()
        tag("message").performTextReplacement("Mine")
        val text = "x".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, text))
        awaitTag("shared-problem")
        assertEquals(text, app.sharing.waiting?.text)
        tap("start")
        flush()
        start.complete(Unit)
        flush()
        tag("conversation").assertIsDisplayed()
    }

    @Test
    fun sharedTextThatDoesNotFitStaysSaved() = runTest {
        openList()
        tap("new-session")
        flush()
        tag("message").performTextReplacement("Mine")
        val text = "x".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, text))
        awaitTag("shared-problem")
        tag("message").assertTextEquals("Mine")
        assertEquals(text, app.sharing.waiting?.text)
        assertEquals(text, ShareFiles(app, app.scope).read().single().text)
        compose
            .onNodeWithText("The shared text is saved. It won’t fit in this message.")
            .assertExists()
        tag("message").performTextClearance()
        flush()
        assertNull(app.sharing.waiting)
        tag("message").assertTextEquals(text)
    }

    @Test
    fun waitingTextDoesNotBlockALaterPicture() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.capabilities("images")
        fake.uploadMediaType = "image/png"
        openList(fake)
        tap("new-session")
        flush()
        tag("message").performTextReplacement("Mine")
        val text = "x".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, text))
        awaitTag("shared-problem")
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, picture().uri))
        val form = shell.machines.value!!.single().sessions!!.newSession
        compose.waitUntil(5000) {
            compose.waitForIdle()
            form.input.draft.chips.isNotEmpty()
        }
        flush()
        assertEquals(1, fake.params("attachments.upload").size)
        assertEquals(text, app.sharing.waiting?.text)
    }

    @Test
    fun restoringAPictureKeepsNewSharesOnTheOriginalComputer() = runTest {
        computers("office" to listOf(FakeMachine.project()), "home" to emptyList())
        val machines = shell.machines.value!!
        val office = machines.single { it.entry.id == "office" }
        val home = machines.single { it.entry.id == "home" }
        val starting = mutableStateOf(office)
        val form = office.sessions!!.newSession
        compose.runOnIdle {
            form.open(null)
            form.edit("Mine")
        }
        val store = ShareFiles(app, app.scope)
        val file = PickedFile("home.png", 3, true) { "png".byteInputStream() }
        store.save(Shared("", listOf(file), emptyList())).files.single().waitOn("home")
        withContext(store.io) {
            store.save(Shared("New", emptyList(), emptyList()))
        }
        val restored = Sharing(app, app.scope)
        compose.waitUntil(5000) {
            compose.waitForIdle()
            restored.waiting != null
        }
        compose.runOnUiThread {
            compose.activity.setContent {
                TakeShared(restored, starting.value, machines) { starting.value = it }
            }
        }
        flush()
        assertEquals("home.png", home.sessions!!.newSession.waiting.files.single().name)
        assertEquals("Mine\n\nNew", form.input.draft.text)
        assertNull(restored.waiting)
    }

    @Test
    fun restoredTextSharesCanBeTakenSeparately() = runTest {
        openList()
        val store = ShareFiles(app, app.scope)
        val first = "x".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        store.save(Shared(first, emptyList(), emptyList()))
        store.save(Shared("Next", emptyList(), emptyList()))
        val restored = Sharing(app, app.scope)
        compose.waitUntil(5000) {
            compose.waitForIdle()
            restored.waiting != null
        }
        val machine = shell.machines.value!!.single()
        val form = machine.sessions!!.newSession
        compose.runOnUiThread {
            compose.activity.setContent { TakeShared(restored, machine) {} }
        }
        flush()
        val messages = setOf(form.input.draft.text, restored.waiting?.text)
        assertTrue(messages == setOf(first, "Next"))
        compose.runOnIdle { form.edit("") }
        flush()
        assertNull(restored.waiting)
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
        tag("new-project").assertContentDescriptionEquals("Folder: Demo")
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

    private fun picture(): PickProvider {
        val provider = PickProvider()
        provider.name = "view.png"
        provider.type = "image/png"
        provider.install(app)
        shadowOf(app.contentResolver).registerInputStreamSupplier(provider.uri) {
            "png".byteInputStream()
        }
        return provider
    }

    @Test
    fun savedShareMasksNamesAndProblemsOnlyOnDisk() {
        val key = "sk-or-" + "a1B2".repeat(10)
        val name = "$key.png"
        val problem = "Could not read the attachment size. · $name"
        val file = PickedFile(name, 3, true) { "png".byteInputStream() }
        val live = ShareFiles(app, app.scope).save(Shared("", listOf(file), listOf(problem)))
        assertEquals(name, live.files.single().name)
        assertEquals(problem, live.problems.single())
        val restored = ShareFiles(app, app.scope).read().single()
        assertFalse(key in restored.files.single().name)
        assertEquals(hideKeys(name), restored.files.single().name)
        assertEquals(hideKeys(problem), restored.problems.single())
    }

    @Test
    fun anotherComputersWaitingPicturesDoNotUseUpTheAttachmentSlots() = runTest {
        val pictures =
            List(ProtocolLimits.MAX_MESSAGE_ATTACHMENTS) {
                PickedFile("$it.png", 3, true) { "png".byteInputStream() }
            }
        checkRoomOnAnotherComputer(pictures)
    }

    @Test
    fun anotherComputersWaitingFilesDoNotUseUpTheByteLimit() = runTest {
        val bytes = ByteArray(ProtocolLimits.MAX_MESSAGE_ATTACHMENT_BYTES / 5)
        checkRoomOnAnotherComputer(
            List(5) {
                PickedFile("$it.txt", bytes.size.toLong(), false) { bytes.inputStream() }
            }
        )
    }

    private suspend fun checkRoomOnAnotherComputer(files: List<PickedFile>) {
        val store = ShareFiles(app, app.scope)
        val saved = store.save(Shared("", files, emptyList()))
        saved.files.forEach { it.waitOn("office") }
        val restarted = ShareFiles(app, app.scope)
        val restored = withContext(store.io) { restarted.read().single() }
        assertEquals(files.size, restored.files.count { it.restoredFor == "office" })
        val picture = PickedFile("home.png", 3, true) { "png".byteInputStream() }
        val fresh = restarted.save(Shared("", listOf(picture), emptyList()))
        assertEquals("home.png", fresh.files.single().name)
    }

    @Test
    fun allPicturesWaitAfterChangingComputersAndRestarting() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.capabilities("images")
        fake.uploadMediaType = "image/png"
        openList(fake)
        tap("new-session")
        flush()
        val first = shell.machines.value!!.single().sessions!!.newSession
        val store = ShareFiles(app, app.scope)
        val limit = legacyAttachments.count
        val pictures = List(limit) { PickedFile("$it.png", 3, true) { "png".byteInputStream() } }
        val full = store.save(Shared("", pictures, emptyList()))
        compose.runOnIdle { assertTrue(first.take(full)) }
        flush()
        val provider = picture()
        val context = app
        val shared =
            withContext(store.io) { store.save(Incoming("", listOf(provider.uri)).read(context)) }
        compose.runOnIdle { assertTrue(first.take(shared)) }
        flush()
        assertEquals(limit, fake.params("attachments.upload").size)
        val other = FakeMachine(backgroundScope).also { it.connect() }
        val second =
            MachineSessions(
                    other,
                    "home",
                    backgroundScope,
                    MutableStateFlow(null),
                    StandardTestDispatcher(testScheduler),
                )
                .newSession
        second.open(null)
        testScheduler.runCurrent()
        second.exchangeText(first, "office")
        second.waiting.place()
        assertEquals(limit + 1, second.waiting.files.size)
        withContext(store.io) {}
        val restored = Sharing(app, app.scope)
        compose.waitUntil(5000) {
            compose.waitForIdle()
            restored.waiting != null
        }
        val office = shell.machines.value!!.single()
        other.drop()
        val home =
            office.copy(
                entry = office.entry.copy(id = "home"),
                sessions =
                    MachineSessions(
                        other,
                        "home",
                        backgroundScope,
                        MutableStateFlow(null),
                        StandardTestDispatcher(testScheduler),
                    ),
            )
        compose.runOnUiThread {
            compose.activity.setContent { TakeShared(restored, office, listOf(office, home)) {} }
        }
        flush()
        assertNotNull(restored.waiting)
        assertEquals(limit, fake.params("attachments.upload").size)
        other.connect()
        flush()
        assertNull(restored.waiting)
        val waiting = home.sessions!!.newSession.waiting.files
        assertEquals(limit + 1, waiting.size)
        val picture = waiting.single { it.name == "view.png" }
        assertEquals("png", picture.open().bufferedReader().use { it.readText() })
    }

    @Test
    fun aPictureTooLargeOnItsOwnDoesNotWaitForRoom() {
        val file =
            PickedFile("view.png", ProtocolLimits.MAX_FILE_BYTES + 1L, true) {
                error("An oversized picture must not be opened")
            }
        val saved = ShareFiles(app, app.scope).save(Shared("", listOf(file), emptyList()))
        assertTrue(saved.files.isEmpty())
        assertEquals("Images are limited to 50 MiB before resizing.", saved.problems.single())
    }

    @Test
    fun removingAnAttachmentMakesRoomForTheSharedPicture() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.capabilities("files", "images")
        openList(fake)
        tap("new-session")
        flush()
        val form = shell.machines.value!!.single().sessions!!.newSession
        val input = form.input
        val limit = legacyAttachments.count
        compose.runOnIdle { input.add(*Array(limit) { picked("note-$it.txt") }) }
        flush()
        assertEquals(limit, input.draft.chips.size)
        fake.uploadMediaType = "image/png"
        val provider = picture()
        compose.runOnIdle { app.sharing.receive(Incoming("View", listOf(provider.uri))) }
        compose.waitUntil(5000) {
            compose.waitForIdle()
            input.draft.text == "View"
        }
        assertEquals("view.png", form.waiting.files.single().name)
        tag("start").assertIsNotEnabled()
        compose.onNodeWithText("1 shared file waits for room in the message.").assertExists()
        compose.runOnIdle { input.remove(input.draft, input.draft.chips.first()) }
        flush()
        assertTrue(form.waiting.files.isEmpty())
        assertEquals("view.png", input.draft.chips.last().name)
        assertEquals(limit + 1, fake.params("attachments.upload").size)
        tag("start").assertIsEnabled()
    }

    @Test
    fun offlineShareSurvivesRecreationAndIsTakenOnce() = runTest {
        val provider = picture()
        val offline = Sharing(app, app.scope)
        offline.receive(Incoming("View", listOf(provider.uri)))
        compose.waitUntil(5000) {
            compose.waitForIdle()
            offline.waiting != null
        }
        shadowOf(app.contentResolver).registerInputStreamSupplier(provider.uri) {
            error("The original is gone")
        }
        val restored = Sharing(app, app.scope)
        compose.waitUntil(5000) {
            compose.waitForIdle()
            restored.waiting != null
        }
        val file = restored.waiting!!.files.single()
        assertEquals("png", file.open().bufferedReader().use { it.readText() })
        val fake = FakeMachine(backgroundScope)
        fake.capabilities("images")
        fake.uploadMediaType = "image/png"
        openList(fake)
        tap("new-session")
        flush()
        val form = shell.machines.value!!.single().sessions!!.newSession
        compose.runOnIdle {
            val shared = checkNotNull(restored.waiting)
            assertTrue(form.take(shared))
            restored.taken(shared)
        }
        flush()
        tag("message").assertTextEquals("View")
        assertEquals("view.png", form.input.draft.chips.single().name)
        assertEquals(1, fake.params("attachments.upload").size)
        assertNull(restored.waiting)
        val folder = app.noBackupFilesDir.resolve("shares")
        compose.waitUntil(5000) { folder.listFiles().orEmpty().none { it.extension == "json" } }
        assertTrue(ShareFiles(app, app.scope).read().isEmpty())
    }

    @Test
    fun choosingAFolderAttachesTheWaitingPicture() = runTest {
        val provider = picture()
        val fake = FakeMachine(backgroundScope)
        fake.features = listOf("no-folder")
        fake.capabilities("images")
        fake.uploadMediaType = "image/png"
        openList(fake)
        tap("new-session")
        flush()
        tap("new-project")
        tap("new-project-none")
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, provider.uri))
        awaitTag("shared-files")
        tag("start").assertIsNotEnabled()
        tap("new-project")
        tap("new-project-p")
        flush()
        assertEquals(1, fake.params("attachments.upload").size)
        tag("shared-files").assertDoesNotExist()
        tag("start").assertIsEnabled()
    }

    @Test
    fun shareOpensTheComposerFromTheArchive() = runTest {
        openList()
        tap("side-sheet-open")
        tap("manage-archives")
        tag("archive-search").assertIsDisplayed()
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "View"))
        flush()
        tag("message").assertIsDisplayed().assertTextEquals("View")
    }

    @Test
    fun widgetOpensTheComposerFromTheArchiveWithSharedTextWaiting() = runTest {
        openList()
        tap("new-session")
        flush()
        tag("message").performTextReplacement("Mine")
        val text = "x".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        share(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, text))
        awaitTag("shared-problem")
        tap("shade")
        tap("side-sheet-open")
        tap("manage-archives")
        tag("archive-search").assertIsDisplayed()
        compose.runOnIdle { app.sharing.startNew() }
        flush()
        tag("start-composer").assertIsDisplayed()
        tag("message").assertTextEquals("Mine")
        assertEquals(text, app.sharing.waiting?.text)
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
        assertEquals("report.pdf", ShareFiles(app, app.scope).read().single().files.single().name)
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
        share(
            Intent(Intent.ACTION_SEND)
                .putExtra(Intent.EXTRA_TEXT, "later")
                .putExtra(Intent.EXTRA_STREAM, picture().uri)
        )
        val saved = ShareFiles(app, app.scope).read().single()
        assertEquals("later", saved.text)
        assertEquals("view.png", saved.files.single().name)
        assertEquals("png", saved.files.single().open().bufferedReader().use { it.readText() })
        tag("discard-shared").performClick()
        val folder = app.noBackupFilesDir.resolve("shares")
        compose.waitUntil(5000) { folder.listFiles().orEmpty().isEmpty() }
        assertNull(app.sharing.waiting)
        tag("discard-shared").assertDoesNotExist()
    }
}
