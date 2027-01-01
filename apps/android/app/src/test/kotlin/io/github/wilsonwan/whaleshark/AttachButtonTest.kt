package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.provider.MediaStore
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.core.app.ActivityOptionsCompat
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(
    application = ScriptedApp::class,
    qualifiers = "w400dp-h900dp",
    shadows = [ConversationClock::class],
)
class AttachButtonTest : ActivityResultRegistryOwner {
    @get:Rule val compose = ConversationClock.rule()

    private val app
        get() = compose.activity.application as ScriptedApp

    private val provider = PickProvider()
    private val token = mutableStateOf(1)
    private var current = true
    private var unavailable = false
    private var request = 0
    private val launches = mutableListOf<Intent>()
    private val picked = mutableListOf<PickedFile>()
    private val errors = mutableListOf<String>()

    override val activityResultRegistry =
        object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(
                requestCode: Int,
                contract: ActivityResultContract<I, O>,
                input: I,
                options: ActivityOptionsCompat?,
            ) {
                if (unavailable) throw ActivityNotFoundException()
                request = requestCode
                launches.add(contract.createIntent(app, input))
            }
        }

    private var state = SaveableStateRegistry(null) { true }

    private fun show(images: Boolean = true, files: Boolean = true) {
        provider.install(app)
        val authority = "${app.packageName}.captures"
        val info = checkNotNull(app.packageManager.resolveContentProvider(authority, 0))
        CaptureProvider().attachInfo(app, info)
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    CompositionLocalProvider(
                        LocalSaveableStateRegistry provides state,
                        LocalActivityResultRegistryOwner provides this@AttachButtonTest,
                    ) {
                        AttachmentPickers {
                            val composer = remember { Any() }
                            androidx.compose.runtime.key(composer) {
                                var open by remember { mutableStateOf(false) }
                                AttachButton(
                                    images,
                                    files,
                                    token.value,
                                    listOf(token.value.toString()),
                                    { current },
                                    open,
                                    { open = it },
                                ) { additions, messages ->
                                    picked.addAll(additions)
                                    errors.addAll(messages)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private fun tap(tag: String) {
        compose.awaitNodes(hasTestTag(tag))
        compose.onNodeWithTag(tag).performClick()
    }

    private fun choose(source: String) {
        tap("attach")
        tap("attach-$source")
    }

    private fun awaitEnabled() {
        val buttons = compose.onAllNodes(hasTestTag("attach") and isEnabled())
        compose.waitUntil(30_000) { buttons.fetchSemanticsNodes().isNotEmpty() }
    }

    private fun result(ok: Boolean, data: Intent? = null) {
        compose.runOnIdle {
            activityResultRegistry.dispatchResult(
                request,
                if (ok) Activity.RESULT_OK else Activity.RESULT_CANCELED,
                data,
            )
        }
        awaitEnabled()
    }

    @Test
    fun imagesOnlyRestrictsDocumentsAndPhotoPicksAreImages() {
        show(files = false)
        choose("file")
        val documents = launches.single()
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, documents.action)
        assertTrue(documents.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        assertEquals(
            listOf("image/*"),
            documents.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)?.toList(),
        )
        result(false)
        assertTrue(picked.isEmpty())
        assertTrue(errors.isEmpty())
        choose("photo")
        assertEquals("image/*", launches.last().type)
        result(true, Intent().setData(provider.uri))
        assertTrue(picked.single().image)
    }

    @Test
    fun aDropUsesTheSameOrderedSelectionAndRejectsNonContentAddresses() {
        provider.install(app)
        val second = provider.uri.buildUpon().appendPath("second").build()
        val clips = ClipData.newRawUri("first", provider.uri)
        clips.addItem(ClipData.Item(android.net.Uri.parse("file:///other")))
        clips.addItem(ClipData.Item(second))
        val selection = checkNotNull(droppedPictures(clips))
        val context = app
        val (files, errors) =
            java.util.concurrent.Executors.newSingleThreadExecutor()
                .submit<Pair<List<PickedFile>, List<String>>> { selection.read(context) }
                .get()
        assertEquals(listOf(provider.uri, second), provider.queries)
        assertEquals(2, files.size)
        assertTrue(files.all { it.image })
        assertEquals(1, errors.size)
    }

    @Test
    fun photosTakeSeveralImagesTogether() {
        show(files = false)
        choose("photo")
        val clips = ClipData.newRawUri("first", provider.uri)
        clips.addItem(ClipData.Item(provider.uri.buildUpon().appendPath("second").build()))
        result(true, Intent().apply { clipData = clips })
        assertEquals(2, picked.size)
        assertTrue(picked.all { it.image })
    }

    @Test
    fun filesOnlyAllowsSeveralDocumentsAndNoCamera() {
        show(images = false)
        tap("attach")
        compose.onNodeWithTag("attach-camera").assertDoesNotExist()
        compose.onNodeWithTag("attach-photo").assertDoesNotExist()
        tap("attach-file")
        assertEquals(
            listOf("*/*"),
            launches.single().getStringArrayExtra(Intent.EXTRA_MIME_TYPES)?.toList(),
        )
        val second = provider.uri.buildUpon().appendPath("next").build()
        val clips =
            ClipData.newRawUri("first", provider.uri).apply { addItem(ClipData.Item(second)) }
        result(true, Intent().apply { clipData = clips })
        assertEquals(listOf(provider.uri, second), provider.queries)
        assertEquals(2, picked.size)
    }

    @Test
    fun rechecksBeforeOpeningAndDropsResultsAfterTargetChange() {
        show()
        tap("attach")
        current = false
        tap("attach-file")
        assertTrue(launches.isEmpty())
        current = true
        choose("file")
        compose.runOnIdle { token.value++ }
        result(true, Intent().setData(provider.uri))
        choose("file")
        current = false
        result(true, Intent().setData(provider.uri))
        assertTrue(provider.queries.isEmpty())
        assertTrue(picked.isEmpty())
        assertTrue(errors.isEmpty())
    }

    @Test
    fun cameraRefusalAndMissingAppLeaveNoCapture() {
        shadowOf(app).denyPermissions(Manifest.permission.CAMERA)
        show()
        choose("camera")
        assertEquals(
            RequestPermission().createIntent(app, Manifest.permission.CAMERA).action,
            launches.single().action,
        )
        compose.runOnIdle { activityResultRegistry.dispatchResult(request, false) }
        awaitEnabled()
        assertTrue(errors.single().contains("Allow camera"))
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        unavailable = true
        choose("camera")
        awaitEnabled()
        assertEquals("Could not open the camera.", errors.last())
        assertTrue(picked.isEmpty())
        assertTrue(runBlocking { app.captures.await() }.listFiles()!!.isEmpty())
    }

    private fun saveAndDispose() {
        compose.runOnIdle {
            state = SaveableStateRegistry(state.performSave()) { true }
            compose.activity.setContent {}
        }
        compose.waitForIdle()
    }

    private fun restoreSelection(source: String) {
        show()
        choose(source)
        saveAndDispose()
        token.value = 2
        show()
        result(true, Intent().setData(provider.uri))
        assertTrue(provider.queries.isEmpty())
        assertTrue(picked.isEmpty())
        compose.runOnIdle { token.value = 1 }
        awaitEnabled()
        assertTrue(errors.toString(), errors.isEmpty())
        assertEquals(listOf(provider.uri), provider.queries)
        assertEquals(source == "photo", picked.single().image)
    }

    @Test fun photoResultReturnsToRestoredComposer() = restoreSelection("photo")

    @Test fun documentResultReturnsToRestoredComposer() = restoreSelection("file")

    @Test
    fun cameraResultReturnsToRestoredComposer() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        show()
        choose("camera")
        compose.waitUntil(30_000) { launches.isNotEmpty() }
        val file = runBlocking { app.captures.await() }.listFiles()!!.single()
        saveAndDispose()
        file.writeText("photo")
        captureFolder(app.cacheDir)
        token.value = 2
        show()
        result(true)
        assertTrue(picked.isEmpty())
        compose.runOnIdle { token.value = 1 }
        awaitEnabled()
        assertTrue(errors.toString(), errors.isEmpty())
        assertEquals("photo", picked.single().open().bufferedReader().use { it.readText() })
        picked.single().release()
    }

    @Test
    fun cameraGrantsOneUriAndIgnoresReturnedPathsAndReleasesCacheFiles() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        show()
        val folder = runBlocking { app.captures.await() }
        fun capture() = run {
            val count = launches.size
            choose("camera")
            compose.waitUntil(30_000) { launches.size > count }
            val intent = launches.last()
            assertEquals(MediaStore.ACTION_IMAGE_CAPTURE, intent.action)
            val clip = checkNotNull(intent.clipData)
            assertEquals(1, clip.itemCount)
            val uri = clip.getItemAt(0).uri
            assertEquals("${app.packageName}.captures", uri.authority)
            assertEquals(
                uri,
                intent.getParcelableExtra(MediaStore.EXTRA_OUTPUT, android.net.Uri::class.java),
            )
            assertEquals(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                intent.flags,
            )
            folder.listFiles()!!.single()
        }
        val cancelled = capture()
        result(false)
        assertFalse(cancelled.exists())
        val empty = capture()
        result(true)
        assertFalse(empty.exists())
        assertTrue(errors.single().contains("Could not read"))
        val captured = capture()
        captured.writeText("own")
        result(true, Intent().setData(provider.uri))
        assertTrue(provider.queries.isEmpty())
        val file = picked.single()
        assertTrue(file.image)
        assertEquals("own", file.open().bufferedReader().use { it.readText() })
        file.release()
        assertFalse(captured.exists())
    }
}
