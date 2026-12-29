package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.OpenDocumentTree
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import io.github.wilsonwan.whaleshark.protocol.LibraryRoom
import kotlinx.coroutines.launch

/** How many times the files that a project can have are looked at in a chosen folder. */
private const val FOLDER_TIMES = 2

/** Opens the ways of Android to choose files of the phone. */
internal class FilePickers(val photos: () -> Unit, val files: () -> Unit, val folder: () -> Unit)

/** Gives [take] what reads a choice for the [folder] that was open when its picker opened. */
@Composable
internal fun rememberFilePickers(
    folder: String,
    take: (suspend (LibraryRoom) -> LibraryChosen) -> Unit,
): FilePickers {
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val floating = LocalFloatingPlace.current
    var into by rememberSaveable { mutableStateOf("") }
    fun files(uris: List<Uri>) {
        val target = into
        if (uris.isNotEmpty()) take { readFiles(context, uris, target) }
    }
    val photos = rememberLauncherForActivityResult(PickMultipleVisualMedia(), ::files)
    val documents = rememberLauncherForActivityResult(OpenMultipleDocuments(), ::files)
    val tree =
        rememberLauncherForActivityResult(OpenDocumentTree()) { uri ->
            val target = into
            if (uri != null)
                take { limits -> readFolder(context, uri, target, limits.files * FOLDER_TIMES) }
        }
    fun pick(launch: () -> Unit) {
        into = folder
        try {
            launch()
        } catch (_: ActivityNotFoundException) {
            scope.launch {
                floating?.announcements?.showSnackbar("This phone has no app to choose files with.")
            }
        }
    }
    return FilePickers(
        { pick { photos.launch(PickVisualMediaRequest(PickVisualMedia.ImageAndVideo)) } },
        { pick { documents.launch(arrayOf("*/*")) } },
        { pick { tree.launch(null) } },
    )
}
