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
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val ATTACH = "Attach a file"
private const val DISABLED_ALPHA = 0.38f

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

private class Picker(private val context: Context) {
    var pending by mutableStateOf<Pick?>(null)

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

private typealias LaunchSelection = (Picker, Boolean) -> Unit

private val LocalSelection = staticCompositionLocalOf<LaunchSelection?> { null }

@Composable
internal fun AttachmentPickers(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalSelection provides rememberSelection(), content = content)
}

@Composable
private fun rememberSelection(): LaunchSelection {
    var owner by retain { mutableStateOf<Picker?>(null) }
    fun receive(expected: Pick, uris: List<Uri>) {
        val picker = owner ?: return
        owner = null
        if (picker.pending == expected)
            picker.pending =
                if (uris.isEmpty()) null else Pick.Reading(Selection(uris, expected == Pick.Photo))
    }
    val photo =
        rememberLauncherForActivityResult(PickVisualMedia()) {
            receive(Pick.Photo, listOfNotNull(it))
        }
    val documents =
        rememberLauncherForActivityResult(OpenMultipleDocuments()) { receive(Pick.Documents, it) }
    return { picker, files ->
        check(owner == null)
        owner = picker
        try {
            if (picker.pending == Pick.Photo)
                photo.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
            else documents.launch(arrayOf(if (files) "*/*" else "image/*"))
        } catch (e: Exception) {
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
    current: () -> Boolean,
    requested: Boolean = false,
    consumed: () -> Unit = {},
    permissions: Permissions? = null,
    add: (List<PickedFile>, List<String>) -> Unit,
) {
    val select = LocalSelection.current ?: rememberSelection()
    if (!images && !files) return
    key(token, images, files) {
        val context = LocalContext.current.applicationContext
        val picker = retain { Picker(context) }
        RetainedEffect(picker) { onRetire { picker.discard() } }
        var menu by remember { mutableStateOf(false) }
        LaunchedEffect(requested) {
            if (requested) {
                menu = true
                consumed()
            }
        }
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
        val camera =
            rememberLauncherForActivityResult(CapturePhoto()) { success ->
                val request = picker.pending as? Pick.Camera
                if (request != null) {
                    if (success && current()) {
                        context.revokeUriPermission(request.uri, captureFlags)
                        picker.pending = Pick.Captured(request)
                    } else picker.discard()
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
                            camera.launch(capture.uri)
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
            menu = false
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
            { if (!it || current()) menu = it },
            enabled = picker.pending == null,
            permissions = permissions,
            files = {
                open(Pick.Documents) { select(picker, files) }
            },
            pictures =
                if (!images) null
                else
                    ({
                        Source("Camera", "attach-camera", LineIcons.camera) {
                            val allowed =
                                context.checkSelfPermission(Manifest.permission.CAMERA) ==
                                    PackageManager.PERMISSION_GRANTED
                            if (allowed) open(Pick.Prepare) {}
                            else
                                open(Pick.Permission) {
                                    permission.launch(Manifest.permission.CAMERA)
                                }
                        }
                        Source("Photos", "attach-photo", LineIcons.image) {
                            open(Pick.Photo) { select(picker, files) }
                        }
                    }),
        )
    }
}

/** The permission mode the box shows, and the way to change it. */
/** [mode] is null until the person chooses one. */
internal class Permissions(val mode: String?, val enabled: Boolean, val open: () -> Unit)

@Composable
internal fun PlusButton(tag: String, enabled: Boolean = true, press: () -> Unit) {
    Box(
        Modifier.size(touchTarget)
            .clip(CircleShape)
            .clickable(enabled, role = Role.Button, onClick = press)
            .testTag(tag)
            .semantics { contentDescription = "Add" },
        contentAlignment = Alignment.Center,
    ) {
        val color = LocalContentColor.current
        QuietDisc {
            Icon(
                LineIcons.plus,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = if (enabled) color else color.copy(alpha = DISABLED_ALPHA),
            )
        }
    }
}

/** With [pictures], attaching a file asks first where the file comes from. */
@Composable
internal fun PlusMenu(
    open: Boolean,
    change: (Boolean) -> Unit,
    enabled: Boolean = true,
    permissions: Permissions?,
    files: (() -> Unit)? = null,
    pictures: (@Composable () -> Unit)? = null,
) {
    var sources by remember(open) { mutableStateOf(false) }
    Box {
        PlusButton("attach", enabled) { change(true) }
        RoundMenu(open, { change(false) }) {
            if (sources && pictures != null) {
                pictures()
                Source("Files", "attach-file", LineIcons.file) { files?.invoke() }
                return@RoundMenu
            }
            if (files != null)
                Source(ATTACH, "attach-source", LineIcons.paperclip) {
                    if (pictures == null) files() else sources = true
                }
            if (files != null && permissions != null)
                HorizontalDivider(Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            if (permissions != null)
                MenuItem(
                    "Permissions",
                    permissions.mode.modeIcon(),
                    "box-permissions",
                    permissions.mode?.modeName() ?: MODE_MISSING,
                    permissions.enabled,
                ) {
                    change(false)
                    permissions.open()
                }
        }
    }
}

@Composable
private fun Source(name: String, tag: String, icon: ImageVector, choose: () -> Unit) =
    MenuItem(name, icon, tag, choose = choose)
