package io.github.wilsonwan.whaleshark

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.pm.ProviderInfo
import android.database.MatrixCursor
import android.net.Uri
import android.os.Looper
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowContentResolver

internal class PickProvider : ContentProvider() {
    var name: String? = "report.pdf"
    var size: Long? = 3
    var type: String? = null
    var cursor: (() -> MatrixCursor)? = null
    var refused = false
    val queries = CopyOnWriteArrayList<Uri>()
    val uri = Uri.parse("content://picks/1")

    fun install(context: Context) {
        attachInfo(context, ProviderInfo().apply { authority = "picks" })
        ShadowContentResolver.registerProviderInternal("picks", this)
    }

    override fun onCreate() = true

    override fun getType(uri: Uri): String? = type

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): MatrixCursor {
        assertNotSame(Looper.getMainLooper(), Looper.myLooper())
        queries.add(uri)
        cursor?.let {
            return it()
        }
        if (refused) throw SecurityException("Private failure detail")
        if (projection.contentEquals(arrayOf(OpenableColumns.SIZE))) {
            return MatrixCursor(arrayOf(OpenableColumns.SIZE)).apply { addRow(arrayOf(size)) }
        }
        val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        assertArrayEquals(columns, projection)
        return MatrixCursor(columns).apply { addRow(arrayOf<Any?>(name, size)) }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri = error("Unexpected insert")

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int =
        error("Unexpected delete")

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = error("Unexpected update")
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class PickedFileTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val provider = PickProvider()

    @Before fun install() = provider.install(app)

    private fun read(uris: List<Uri> = listOf(provider.uri), photo: Boolean = false) =
        runBlocking(Dispatchers.IO) { Selection(uris, photo).read(app) }

    @Test
    fun metadataDoesNotOpenTheSourceAndEachAttemptGetsAFreshStream() {
        var opens = 0
        shadowOf(app.contentResolver).registerInputStreamSupplier(provider.uri) {
            ++opens
            "pdf".byteInputStream()
        }
        val picked = read().first.single()
        assertEquals("report.pdf", picked.name)
        assertEquals(3L, picked.size)
        assertFalse(picked.image)
        assertEquals(0, opens)
        repeat(2) { assertEquals("pdf", picked.open().bufferedReader().use { it.readText() }) }
        assertEquals(2, opens)
        assertTrue(read(photo = true).first.single().image)
        provider.type = "IMAGE/JPEG"
        assertTrue(read().first.single().image)
    }

    @Test
    fun retryChecksTheProviderSizeBeforeOpening() {
        val picked = read().first.single()
        var opens = 0
        shadowOf(app.contentResolver).registerInputStreamSupplier(provider.uri) {
            opens++
            "pdf".byteInputStream()
        }
        runBlocking(Dispatchers.IO) {
            for (size in listOf(null, 2L, 4L)) {
                provider.size = size
                assertThrows(java.io.IOException::class.java) { picked.open(retry = true) }
            }
            assertEquals(0, opens)
            provider.size = 3
            picked.open(retry = true).close()
            assertEquals(1, opens)
        }
    }

    @Test
    fun readsOnlyTheFirstHundredEvenIfASelectionIsInvalid() {
        val uris = (1..102).map { Uri.parse("content://picks/$it") }
        assertTrue(read(uris.take(100)).second.isEmpty())
        assertEquals(
            listOf("Only the first 100 attachments were selected."),
            read(uris.take(101)).second,
        )
        provider.queries.clear()
        val result = read(listOf(Uri.EMPTY) + uris)
        assertEquals(99, result.first.size)
        assertEquals(2, result.second.size)
        assertEquals(uris.take(99), provider.queries)
    }

    @Test
    fun addressAndTypeLimitsAndExternalContentOnly() {
        val address = provider.uri.toString().padEnd(8192, 'a')
        provider.type = "a".repeat(255)
        assertEquals(1, read(listOf(Uri.parse(address))).first.size)
        provider.type += "b"
        assertTrue(read().second.single().contains("report.pdf"))
        provider.queries.clear()
        val own = "${app.packageName}.captures"
        val invalid =
            listOf(
                    "$address/",
                    "file:///etc/passwd",
                    "content://$own/photo/a",
                    "content://0@$own/photo/a",
                    "content://${app.packageName}.androidx-startup/other",
                    "content:///missing",
                )
                .map { Uri.parse(it) }
        assertEquals(invalid.size, read(invalid).second.size)
        assertTrue(provider.queries.isEmpty())
    }

    @Test
    fun invalidProviderValuesAreRejectedWithBoundedReasons() {
        provider.name = "🐋".repeat(255)
        provider.size = 0
        assertEquals(provider.name, read().first.single().name)
        provider.name += "a"
        val error = read().second.single()
        assertTrue(error.contains("255"))
        assertTrue(error.length <= 300)
        assertFalse(error.last().isHighSurrogate())
        for (name in listOf(null, "", "/a/path", "D:\\photos", "content://picks/1")) {
            provider.name = name
            assertEquals(1, read().second.size)
        }
        provider.name = "a.png"
        for (size in listOf(null, -1L)) {
            provider.size = size
            assertTrue(read().second.single().contains("a.png"))
        }
        provider.refused = true
        assertFalse(read().second.single().contains("Private"))
    }

    @Test
    fun cameraProviderSharesOnlyCaptureFolderAndStartupClearsOnlyCaptures() {
        val folder = runBlocking { app.captures.await() }
        val previous = File.createTempFile("photo", ".jpg", folder)
        val outside = File.createTempFile("other", ".txt", app.cacheDir)
        val authority = "${app.packageName}.captures"
        val uri = FileProvider.getUriForFile(app, authority, previous)
        assertEquals("content", uri.scheme)
        assertEquals(authority, uri.authority)
        assertThrows(IllegalArgumentException::class.java) {
            FileProvider.getUriForFile(app, authority, outside)
        }
        val abandoned = File.createTempFile("photo-", ".jpg", folder)
        assertTrue(abandoned.setLastModified(1))
        captureFolder(app.cacheDir)
        assertFalse(abandoned.exists())
        assertFalse(previous.exists())
        assertTrue(outside.exists())
    }

    @Test
    fun rejectsLocalProvidersAndNonContentAddressesBeforeQuerying() {
        val own = app.packageName
        for (address in
            listOf(
                "file://picks/1",
                "content://%20/1",
                "content:///1",
                "content://$own.captures/1",
                "content://$own.androidx-startup/1",
                "content://0@$own.captures/1",
                "content://10@$own.androidx-startup/1",
                "content://$own.CAPTURES/1",
                "content://$own.ANDROIDX-STARTUP/1",
            )) {
            assertEquals(
                address,
                "Choose a file from another app.",
                read(listOf(Uri.parse(address))).second.single(),
            )
        }
        assertTrue(provider.queries.isEmpty())
    }

    @Test
    fun checksBothNameLengthsAndAddressPrefixesWithoutSlashes() {
        for (name in listOf("a".repeat(256), "a".repeat(511))) {
            provider.name = name
            assertTrue(read().second.single().startsWith("Attachment names can have at most 255"))
        }
        for (name in listOf("ConTent:private", "FiLe:private")) {
            provider.name = name
            assertTrue(read().second.single().startsWith("Choose a file with a name"))
        }
    }

    @Test
    fun emptyOrIncompleteMetadataAndInvalidRetrySizesNeverOpenAStream() {
        val picked = read().first.single()
        val name = OpenableColumns.DISPLAY_NAME
        val size = OpenableColumns.SIZE
        var opens = 0
        shadowOf(app.contentResolver).registerInputStreamSupplier(provider.uri) {
            opens++
            "pdf".byteInputStream()
        }
        fun invalidRetry() =
            runBlocking(Dispatchers.IO) {
                assertThrows(java.io.IOException::class.java) { picked.open(true) }
            }
        provider.cursor = { MatrixCursor(arrayOf(name, size)) }
        assertEquals("The attachment has no name.", read().second.single())
        invalidRetry()
        provider.cursor = { MatrixCursor(arrayOf(size)).apply { addRow(arrayOf(3)) } }
        assertEquals("The attachment has no name.", read().second.single())
        provider.cursor = { MatrixCursor(arrayOf(name)).apply { addRow(arrayOf("report.pdf")) } }
        assertEquals("Could not read the attachment size. · report.pdf", read().second.single())
        invalidRetry()
        provider.cursor = {
            MatrixCursor(arrayOf(name, size)).apply { addRow(arrayOf("report.pdf", "3")) }
        }
        assertEquals("Could not read the attachment size. · report.pdf", read().second.single())
        invalidRetry()
        assertEquals(0, opens)
    }

    @Implements(ContentResolver::class)
    class NullStreamResolver : ShadowContentResolver() {
        @Implementation override fun openInputStream(uri: Uri): java.io.InputStream? = null
    }

    @Test
    @Config(shadows = [NullStreamResolver::class])
    fun providerReturningNoStreamFailsAtOpen() {
        val picked = read().first.single()
        assertThrows(IllegalStateException::class.java) { picked.open() }
    }
}
