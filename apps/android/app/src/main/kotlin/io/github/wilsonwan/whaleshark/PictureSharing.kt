package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val LONGEST_NAME = 80

/** A file name for the picture that ends as its [type] says, whatever the computer called it. */
internal fun pictureFileName(name: String, type: String): String {
    val ending = type.substringAfter('/').replace("jpeg", "jpg")
    val last = name.replace('\\', '/').substringAfterLast('/')
    val stem = if (isPictureName(last) || isSvgName(last)) last.substringBeforeLast('.') else last
    return "${safeName(stem).ifEmpty { "picture" }}.$ending"
}

private fun safeName(name: String) =
    revealHidden(name)
        .text
        .map { if (it.isLetterOrDigit() || it in " -_.()") it else '_' }
        .joinToString("")
        .trim(' ', '.')
        .prefixPoints(LONGEST_NAME)

/** A name for the copy of a file that another app gets, with its own ending. */
internal fun sharedFileName(name: String): String {
    val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
    val ending = safeName(name.drop(dot + 1))
    val stem = safeName(name.take(dot)).ifEmpty { "file" }
    return if (ending.isEmpty()) stem else "$stem.$ending"
}

private suspend fun Context.pictureUri(folder: File, name: String, file: PictureFile): Uri? =
    copyUri(folder, pictureFileName(name, file.type), file.data)

/** Puts a copy into a folder of its own, from where other apps can be given just this one. */
private suspend fun Context.copyUri(folder: File, name: String, data: ByteArray): Uri? =
    try {
        withContext(Dispatchers.IO) {
            folder.mkdirs()
            val place = File.createTempFile("shared-", "", folder)
            place.delete()
            place.mkdirs()
            val copy = place.resolve(name)
            copy.writeBytes(data)
            FileProvider.getUriForFile(this@copyUri, "$packageName.captures", copy)
        }
    } catch (_: IOException) {
        null
    }

private const val NO_ROOM_FOR_PICTURE = "The phone has no room for this picture."

internal suspend fun Context.copyPicture(name: String, file: PictureFile): String? =
    withContext(Dispatchers.IO) {
        val folder = filesDir.resolve("clipboard")
        val previous = folder.listFiles()
        val uri = pictureUri(folder, name, file) ?: return@withContext NO_ROOM_FOR_PICTURE
        try {
            getSystemService(ClipboardManager::class.java)
                .setPrimaryClip(ClipData.newUri(contentResolver, "Picture", uri))
            previous?.forEach { it.deleteRecursively() }
            null
        } catch (_: RuntimeException) {
            "The picture could not be copied."
        }
    }

/** Lets the person send the picture to another app. Gives what went wrong, if anything. */
internal suspend fun Context.sharePicture(folder: File, name: String, file: PictureFile): String? {
    val uri = pictureUri(folder, name, file) ?: return NO_ROOM_FOR_PICTURE
    send(uri, file.type)
    return null
}

private fun Context.send(uri: Uri, type: String) {
    val send =
        Intent(Intent.ACTION_SEND)
            .setType(type)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .apply { clipData = ClipData.newRawUri(null, uri) }
    startActivity(Intent.createChooser(send, null))
}

private const val NO_ROOM_FOR_FILE = "The phone has no room for this file."

/** Lets the person send a file to another app. Gives what went wrong, if anything. */
internal suspend fun Context.shareFile(
    folder: File,
    name: String,
    type: String,
    data: ByteArray,
): String? {
    val uri = copyUri(folder, sharedFileName(name), data) ?: return NO_ROOM_FOR_FILE
    send(uri, type)
    return null
}

/** Opens a file in an app that can show its [type]. Gives what went wrong, if anything. */
internal suspend fun Context.openFile(
    folder: File,
    name: String,
    type: String,
    data: ByteArray,
): String? {
    val uri = copyUri(folder, sharedFileName(name), data) ?: return NO_ROOM_FOR_FILE
    val view =
        Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, type)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return try {
        startActivity(view)
        null
    } catch (_: ActivityNotFoundException) {
        "No app on this phone can open this file."
    }
}

/** Puts the picture among the phone's own. Gives what went wrong, if anything. */
internal suspend fun Context.savePicture(name: String, file: PictureFile): String? =
    withContext(Dispatchers.IO) {
        val failure = "The picture could not be saved on the phone."
        val values =
            ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, pictureFileName(name, file.type))
                put(MediaStore.Images.Media.MIME_TYPE, file.type)
                put(
                    MediaStore.Images.Media.RELATIVE_PATH,
                    "${Environment.DIRECTORY_PICTURES}/Whaleshark",
                )
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        val place = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val uri =
            try {
                contentResolver.insert(place, values)
            } catch (_: RuntimeException) {
                null
            } ?: return@withContext failure
        try {
            val out = contentResolver.openOutputStream(uri) ?: throw IOException()
            out.use { it.write(file.data) }
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            contentResolver.update(uri, values, null, null)
            null
        } catch (_: IOException) {
            contentResolver.delete(uri, null, null)
            failure
        }
    }
