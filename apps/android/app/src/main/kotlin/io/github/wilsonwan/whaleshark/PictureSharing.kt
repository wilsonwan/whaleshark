package io.github.wilsonwan.whaleshark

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
    val safe =
        revealHidden(stem)
            .text
            .map { if (it.isLetterOrDigit() || it in " -_.()") it else '_' }
            .joinToString("")
            .trim(' ', '.')
            .prefixPoints(LONGEST_NAME)
    return "${safe.ifEmpty { "picture" }}.$ending"
}

private suspend fun Context.pictureUri(folder: File, name: String, file: PictureFile): Uri? =
    try {
        withContext(Dispatchers.IO) {
            folder.mkdirs()
            val place = File.createTempFile("shared-", "", folder)
            place.delete()
            place.mkdirs()
            val copy = place.resolve(pictureFileName(name, file.type))
            copy.writeBytes(file.data)
            FileProvider.getUriForFile(this@pictureUri, "$packageName.captures", copy)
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
    val send =
        Intent(Intent.ACTION_SEND)
            .setType(file.type)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .apply { clipData = ClipData.newRawUri(null, uri) }
    startActivity(Intent.createChooser(send, null))
    return null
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
