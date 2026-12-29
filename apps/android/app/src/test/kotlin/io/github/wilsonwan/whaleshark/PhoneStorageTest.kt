package io.github.wilsonwan.whaleshark

import android.os.Looper
import androidx.activity.compose.setContent
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.time.Duration
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class PhoneStorageTest : ComputersFixture() {
    @Test
    fun restartingOfflineShowsDraftsOnTheRightComputerEvenWhenSessionIdsMatch() = runTest {
        fun listFor(title: String, activity: Int) =
            listOf(
                FakeMachine.project("project", "Garden", "/garden"),
                FakeMachine.session("same", "project").sessionData {
                    put("title", title)
                    put("lastActivity", activity)
                    put("state", "done")
                },
            )
        val machines =
            computers("studio" to listFor("Planting", 2), "attic" to listFor("Drawing", 1))
        fun row(title: String) =
            compose.onNode(
                hasTestTag("session-same") and hasContentDescription(title, substring = true)
            )
        val mark = hasContentDescription("Draft", substring = true)
        row("Planting").performClick()
        loaded("message")
        tag("message").performTextReplacement("Three new trees")
        press("back")
        row("Planting").assert(mark)
        press("new-session")
        tag("choose-connection").assertContentDescriptionEquals("Connection: studio")
        tag("message").performTextReplacement("Check the soil\nWhat grows here?")
        systemBack()
        settle()
        tag("draft-studio").assertIsDisplayed()

        val folder = app.noBackupFilesDir.resolve("drafts")
        val first = folder.resolve(draftFileName(DraftKey("studio", null)))
        val ongoing = folder.resolve(draftFileName(DraftKey("studio", "same")))
        val lists = machines.keys.map { shell.lists.file(it) }
        compose.waitUntil(10000) {
            Snapshot.sendApplyNotifications()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            first.isFile && ongoing.isFile && lists.all { it.isFile }
        }
        val scenario = compose.activityRule.scenario
        scenario.moveToState(Lifecycle.State.CREATED)
        app.sessions = null
        val fresh = ScriptedApp()
        fresh.restartWith(app)
        try {
            compose.waitUntil(10000) {
                shadowOf(Looper.getMainLooper()).idle()
                fresh.shell.machines.value != null
            }
            scenario.moveToState(Lifecycle.State.RESUMED)
            compose.runOnUiThread {
                compose.activity.setContent {
                    WhalesharkTheme { WindowLayers { ShellScreen(fresh.shell) } }
                }
            }
            awaitTag("draft-studio")
            row("Planting")
                .assert(mark)
                .assertContentDescriptionContains("studio is not connected", substring = true)
            row("Drawing")
                .assert(!mark)
                .assertContentDescriptionContains("attic is not connected", substring = true)
            tag("draft-attic").assertDoesNotExist()
            tag("draft-studio")
                .assertTextEquals("Check the soil", "Draft · Garden · studio")
                .performClick()
            tag("message").assertTextContains("Check the soil\nWhat grows here?")
            tag("start").assertIsNotEnabled()
            systemBack()
            row("Planting").performClick()
            awaitTag("kept-of-conversation")
            awaitTag("message")
            tag("message").assertTextContains("Three new trees")
        } finally {
            compose.runOnUiThread { compose.activity.setContent {} }
            compose.waitForIdle()
            fresh.onTerminate()
        }
    }

    private fun File.sample(bytes: Int): File = apply {
        parentFile!!.mkdirs()
        writeBytes(ByteArray(bytes) { 42 })
    }

    @Test
    fun aFailedCheckOffersAnotherLookWithoutDeletingAnything() {
        val first = CompletableDeferred<PhoneStorage>()
        var checks = 0
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    StorageView(null) { clear ->
                        assertFalse(clear)
                        if (checks++ == 0) first.await() else PhoneStorage(0, 0, 12, 0)
                    }
                }
            }
        }
        compose.onNodeWithText("Checking storage…").assertExists()
        tag("storage-remove").assertDoesNotExist()
        first.completeExceptionally(IOException())
        awaitTag("storage-retry")
        tag("storage-remove").assertDoesNotExist()
        tap("storage-retry")
        awaitTag("storage-total")
        compose.onNodeWithText("Nothing to remove.").assertExists()
        assertEquals(2, checks)
    }

    @Test
    fun onlyKnownCopiesCanBeClearedAcrossConnections() {
        val root = Files.createTempDirectory(app.cacheDir.toPath(), "storage").toFile()
        val context =
            object : android.content.ContextWrapper(app) {
                override fun getDataDir() = root

                override fun getCacheDir() = root.resolve("cache")

                override fun getFilesDir() = root.resolve("files")
            }
        val folder = root.resolve("no_backup")
        val lists = KeptLists { folder }
        val ids = listOf("one", "two")
        val videos = context.cacheDir.resolve("proof-videos")
        val video = videos.resolve("video123.mp4").sample(14)
        val busy = videos.resolve("video456.mp4").sample(15)
        val locks = mapOf(video to Mutex(), busy to Mutex(locked = true))
        val copies = StoredCopies(context, lists, ids, locks)
        val protected =
            listOf(
                    "drafts/text",
                    "drafts/picture",
                    "outbox/message",
                    "machines.json",
                    "phone-key.sealed",
                    "phone-key.pub",
                    "known_hosts",
                    "lists/unrecognised",
                    "automation-forms.json",
                    "forge-forms.json",
                )
                .map { folder.resolve(it).sample(8) } +
                listOf(
                    context.dataDir.resolve("shared_prefs/settings.xml").sample(19),
                    context.cacheDir.resolve("captures/photo.jpg").sample(12),
                    context.filesDir.resolve("clipboard/picture.png").sample(13),
                    videos.resolve("unknown.mp4").sample(11),
                    busy,
                )
        val original = protected.associateWith { it.readBytes() }
        val baseline = copies.measure()
        assertEquals(65L, baseline.attachments)
        assertEquals(14L, baseline.removable)
        val files = ids.map { lists.file(it).sample(100) }
        val space = copies.measure()
        assertEquals(200L, space.previews)
        assertEquals(214L, space.removable)
        assertEquals(baseline.total + 200L, space.total)
        val after = copies.measure(clear = true)
        assertEquals(0L, after.removable)
        assertEquals(space.total - 214L, after.total)
        assertTrue((files + video).none { it.exists() })
        original.forEach { (file, bytes) -> assertArrayEquals(bytes, file.readBytes()) }
        Files.createSymbolicLink(files.first().toPath(), protected.first().toPath())
        assertEquals(0L, copies.measure(clear = true).removable)
        assertTrue(files.first().exists())
        assertArrayEquals(original.getValue(protected.first()), protected.first().readBytes())
    }

    @Test
    fun clearingNeedsConfirmationAndRefreshesTheSizes() {
        openSavedMachine()
        val file = shell.lists.file("m").sample(512)
        openSettings("about")
        tag("about-storage").performScrollTo().performClick()
        awaitTag("storage-remove")
        compose
            .onNode(hasText("512 B") and hasAnyAncestor(hasTestTag("storage-previews")))
            .assertExists()
        compose
            .onNode(hasText("0 B") and hasAnyAncestor(hasTestTag("storage-speech")))
            .assertExists()
        tap("storage-help")
        compose.onNodeWithText("Android manages phone voices", substring = true).assertExists()
        tap("storage-help")
        tap("storage-remove")
        assertTrue(file.exists())
        tap("cancel")
        assertTrue(file.exists())
        tap("storage-remove")
        tap("confirm")
        compose.waitUntil(10000) { !file.exists() }
        awaitTag("storage-previews")
        compose
            .onNode(hasText("0 B") and hasAnyAncestor(hasTestTag("storage-previews")))
            .assertExists()
        tag("storage-remove").assertDoesNotExist()
        compose.onNodeWithText("Nothing to remove.").assertExists()
        systemBack()
        awaitTag("about")
    }
}
