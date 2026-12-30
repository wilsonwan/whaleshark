package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.database.CursorWrapper
import android.database.MatrixCursor
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowContentResolver

private const val AUTHORITY = "picks"
private const val TREES = "trees"

/** The files of another app by their number, and a tree of folders by the path in it. */
private class OtherFiles(private val tree: List<String>, private val unreadable: Set<String>) :
    ContentProvider() {
    val names = mutableListOf<Pair<String, Long?>>()

    override fun onCreate() = true

    override fun getType(uri: Uri): String? = null

    private fun document(path: String, folder: Boolean): Array<Any?> =
        arrayOf(
            path,
            path.substringAfterLast('/'),
            if (folder) Document.MIME_TYPE_DIR else "text/plain",
            if (folder) null else path.length.toLong(),
        )

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor {
        if (uri.authority == AUTHORITY) {
            val (name, size) = names[uri.lastPathSegment!!.toInt()]
            val row = MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE))
            row.addRow(arrayOf<Any?>(name, size))
            if (name !in unreadable) return row
            return object : CursorWrapper(row) {
                override fun getLong(columnIndex: Int): Long = throw SecurityException()
            }
        }
        if (uri.lastPathSegment != "children")
            return MatrixCursor(arrayOf(Document.COLUMN_DISPLAY_NAME)).apply {
                addRow(arrayOf(DocumentsContract.getDocumentId(uri).substringAfterLast('/')))
            }
        val of = DocumentsContract.getDocumentId(uri)
        if (of in unreadable) throw SecurityException()
        val columns =
            arrayOf(
                Document.COLUMN_DOCUMENT_ID,
                Document.COLUMN_DISPLAY_NAME,
                Document.COLUMN_MIME_TYPE,
                Document.COLUMN_SIZE,
            )
        return MatrixCursor(columns).apply {
            val below = tree.filter { it.startsWith("$of/") }.map { it.removePrefix("$of/") }
            for ((name, files) in below.groupBy { it.substringBefore('/') }) addRow(
                document("$of/$name", folder = files.first() != name)
            )
        }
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

internal fun ShellFixture.install(authority: String, provider: ContentProvider) {
    val info =
        ProviderInfo().apply {
            this.authority = authority
            exported = true
            grantUriPermissions = true
            readPermission = Manifest.permission.MANAGE_DOCUMENTS
            writePermission = Manifest.permission.MANAGE_DOCUMENTS
        }
    provider.attachInfo(app, info)
    ShadowContentResolver.registerProviderInternal(authority, provider)
}

/** Another app with files, and the folder [tree] of paths, that a person can choose. */
internal class PickedFiles(
    private val test: ShellFixture,
    private val tree: List<String> = emptyList(),
    unreadable: Set<String> = emptySet(),
) {
    private val others = OtherFiles(tree, unreadable)

    /**
     * Files with these names, whose text is the name and whose size is [size] or that of the text.
     */
    fun files(vararg names: String, size: Long? = null): List<Uri> {
        test.install(AUTHORITY, others)
        return names.map { name ->
            val uri = Uri.parse("content://$AUTHORITY/${others.names.size}")
            others.names += name to (size ?: name.length.toLong())
            readable(uri, name)
            uri
        }
    }

    /** The folder at [path], in which the text of each file is its path. */
    fun folder(path: String): Uri {
        test.install(TREES, others)
        val folder = DocumentsContract.buildTreeDocumentUri(TREES, path)
        for (file in tree) readable(
            DocumentsContract.buildDocumentUriUsingTree(folder, file),
            file,
        )
        return folder
    }

    private fun readable(uri: Uri, text: String) =
        shadowOf(test.app.contentResolver).registerInputStreamSupplier(uri) {
            text.byteInputStream()
        }

    /** The picker that the app opened last. */
    fun request(): Int = shadowOf(test.compose.activity).nextStartedActivityForResult.requestCode

    fun cancel(request: Int) =
        test.compose.runOnUiThread {
            test.compose.activity.activityResultRegistry.dispatchResult(
                request,
                Activity.RESULT_CANCELED,
                null,
            )
        }

    fun give(request: Int, uris: List<Uri>) {
        val clip = ClipData.newRawUri(null, uris.first())
        uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
        give(request, Intent().apply { clipData = clip })
    }

    fun give(request: Int, folder: Uri) = give(request, Intent().setData(folder))

    private fun give(request: Int, result: Intent) =
        test.compose.runOnUiThread {
            test.compose.activity.activityResultRegistry.dispatchResult(
                request,
                Activity.RESULT_OK,
                result,
            )
        }
}
