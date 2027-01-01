package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val captureFlags =
    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION

private class CapturePhoto : TakePicture() {
    override fun createIntent(context: Context, input: Uri): Intent =
        super.createIntent(context, input).apply {
            clipData = ClipData.newRawUri("Photo", input)
            addFlags(captureFlags)
        }
}

private sealed interface Pick {
    data object Permission : Pick

    data object Prepare : Pick

    data class Camera(val file: File, val uri: Uri) : Pick

    data class Captured(val photo: Camera) : Pick

    data object Photo : Pick

    data object Documents : Pick

    data class Reading(val selection: Selection) : Pick
}

private class Picker(private val context: Context, private val picking: (Boolean) -> Unit) {
    private var selection by mutableStateOf<Pick?>(null)
    var pending: Pick?
        get() = selection
        set(value) {
            selection = value
            picking(value != null)
        }

    fun discard() {
        when (val request = pending) {
            is Pick.Camera -> {
                context.revokeUriPermission(request.uri, captureFlags)
                request.file.delete()
            }
            is Pick.Captured -> request.photo.file.delete()
            else -> Unit
        }
        pending = null
    }
}

private class LaunchSelection(
    val recover: ((List<String?>) -> Pick?)?,
    val take: (Picker, List<String?>, Pick.Camera) -> Unit,
    val select: (Picker, List<String?>, Boolean) -> Unit,
)

private val LocalSelection = staticCompositionLocalOf<LaunchSelection?> { null }

@Composable
internal fun AttachmentPickers(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalSelection provides rememberSelection(), content = content)
}

@Composable
private fun rememberSelection(): LaunchSelection {
    val context = LocalContext.current.applicationContext
    var owner by retain { mutableStateOf<Picker?>(null) }
    var destination by rememberSaveable { mutableStateOf<List<String?>?>(null) }
    var output by rememberSaveable { mutableStateOf<Uri?>(null) }
    var accepted by rememberSaveable { mutableStateOf(false) }
    fun clear() {
        destination = null
        output = null
        accepted = false
    }
    fun capture(uri: Uri) =
        Pick.Camera(context.cacheDir.resolve("captures/${uri.lastPathSegment}"), uri)
    val camera =
        rememberLauncherForActivityResult(CapturePhoto()) { success ->
            val uri = output ?: return@rememberLauncherForActivityResult
            val picker = owner
            owner = null
            context.revokeUriPermission(uri, captureFlags)
            if (success && picker == null) accepted = true
            else {
                clear()
                val request = picker?.pending as? Pick.Camera
                if (success && picker != null && request?.uri == uri)
                    picker.pending = Pick.Captured(request)
                else {
                    capture(uri).file.delete()
                    picker?.pending = null
                }
            }
        }
    var selectionDestination by rememberSaveable { mutableStateOf<List<String?>?>(null) }
    var returned by retain { mutableStateOf<Pair<List<String?>, Pick.Reading>?>(null) }
    fun recover(key: List<String?>): Pick? {
        returned?.let { (target, reading) ->
            if (key == target) {
                returned = null
                return reading
            }
        }
        if (!accepted || key != destination) return null
        return output?.let { Pick.Captured(capture(it)) }?.also { clear() }
    }
    fun take(picker: Picker, key: List<String?>, request: Pick.Camera) {
        check(owner == null)
        owner = picker
        destination = key
        output = request.uri
        accepted = false
        try {
            camera.launch(request.uri)
        } catch (e: Exception) {
            clear()
            owner = null
            throw e
        }
    }
    fun receive(expected: Pick, uris: List<Uri>) {
        val key = selectionDestination ?: return
        selectionDestination = null
        val picker = owner
        owner = null
        val reading =
            if (uris.isEmpty()) null else Pick.Reading(Selection(uris, expected == Pick.Photo))
        if (picker == null && reading != null) returned = key to reading
        else if (picker?.pending == expected) picker.pending = reading
    }
    val photo =
        rememberLauncherForActivityResult(PickMultipleVisualMedia(100)) {
            receive(Pick.Photo, it)
        }
    val documents =
        rememberLauncherForActivityResult(OpenMultipleDocuments()) { receive(Pick.Documents, it) }
    return LaunchSelection(if (accepted || returned != null) ::recover else null, ::take) {
        picker,
        key,
        files ->
        check(owner == null)
        owner = picker
        selectionDestination = key
        try {
            if (picker.pending == Pick.Photo)
                photo.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
            else documents.launch(arrayOf(if (files) "*/*" else "image/*"))
        } catch (e: Exception) {
            selectionDestination = null
            owner = null
            throw e
        }
    }
}

@Composable
internal fun AttachButton(
    images: Boolean,
    files: Boolean,
    token: Any,
    destination: List<String?>,
    current: () -> Boolean,
    menu: Boolean,
    change: (Boolean) -> Unit,
    rows: @Composable ColumnScope.() -> Unit = {},
    picking: (Boolean) -> Unit = {},
    add: (List<PickedFile>, List<String>) -> Unit,
) {
    val launchers = LocalSelection.current ?: rememberSelection()
    if (!images && !files) return
    key(token, images, files) {
        val context = LocalContext.current.applicationContext
        val picker = retain { Picker(context, picking) }
        launchers.recover?.let { recover ->
            LaunchedEffect(picker, destination) {
                if (current() && picker.pending == null)
                    recover(destination)?.let { picker.pending = it }
            }
        }
        RetainedEffect(picker) { onRetire { picker.discard() } }
        fun fail(message: String) {
            picker.discard()
            if (current()) add(emptyList(), listOf(message))
        }

        val permission =
            rememberLauncherForActivityResult(RequestPermission()) { granted ->
                if (picker.pending == Pick.Permission) {
                    if (!current()) picker.discard()
                    else if (granted) picker.pending = Pick.Prepare
                    else fail("Allow camera access to take a photo.")
                }
            }
        when (val request = picker.pending) {
            Pick.Prepare ->
                LaunchedEffect(request) {
                    var file: File? = null
                    try {
                        val folder = (context as WhalesharkApp).captures.await()
                        val capture =
                            withContext(Dispatchers.IO) {
                                val target = File.createTempFile("photo-", ".jpg", folder)
                                file = target
                                val uri =
                                    FileProvider.getUriForFile(
                                        context,
                                        "${context.packageName}.captures",
                                        target,
                                    )
                                Pick.Camera(target, uri)
                            }
                        if (!current()) picker.discard()
                        else {
                            picker.pending = capture
                            launchers.take(picker, destination, capture)
                            file = null
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        fail("Could not open the camera.")
                    } finally {
                        file?.delete()
                    }
                }
            is Pick.Captured ->
                LaunchedEffect(request) {
                    val file = request.photo.file
                    val size = withContext(Dispatchers.IO) { file.length() }
                    if (!current()) picker.discard()
                    else if (size == 0L) fail("Could not read the photo.")
                    else {
                        val picked =
                            PickedFile(
                                file.name,
                                size,
                                true,
                                { file.delete() },
                                { file.length() == size },
                            ) {
                                file.inputStream()
                            }
                        picker.pending = null
                        add(listOf(picked), emptyList())
                    }
                }
            is Pick.Reading ->
                LaunchedEffect(request) {
                    if (!current()) {
                        picker.discard()
                        return@LaunchedEffect
                    }
                    val (picked, errors) =
                        withContext(Dispatchers.IO) { request.selection.read(context) }
                    picker.pending = null
                    if (current()) add(picked, errors)
                }
            else -> Unit
        }

        fun open(request: Pick, launch: () -> Unit) {
            change(false)
            if (picker.pending != null || !current()) return
            picker.pending = request
            try {
                launch()
            } catch (_: Exception) {
                fail("Could not open the picker.")
            }
        }

        PlusMenu(
            menu,
            { if (!it || current()) change(it) },
            enabled = picker.pending == null,
            sources =
                fileSources(
                    images,
                    camera = {
                        val allowed =
                            context.checkSelfPermission(Manifest.permission.CAMERA) ==
                                PackageManager.PERMISSION_GRANTED
                        if (allowed) open(Pick.Prepare) {}
                        else open(Pick.Permission) { permission.launch(Manifest.permission.CAMERA) }
                    },
                    photos = { open(Pick.Photo) { launchers.select(picker, destination, files) } },
                    files = {
                        open(Pick.Documents) { launchers.select(picker, destination, files) }
                    },
                ),
            rows = rows,
        )
    }
}
