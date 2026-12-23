package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.camera.core.ImageProxy
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.ResultMetadataType
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.nio.charset.CharacterCodingException
import java.util.concurrent.Executors

internal fun decodeQr(bytes: ByteArray, stride: Int, width: Int, height: Int): String? {
    val source = PlanarYUVLuminanceSource(bytes, stride, height, 0, 0, width, height, false)
    return try {
        val result =
            QRCodeReader()
                .decode(
                    BinaryBitmap(HybridBinarizer(source)),
                    mapOf(DecodeHintType.CHARACTER_SET to "UTF-8"),
                )
        val segments = result.resultMetadata?.get(ResultMetadataType.BYTE_SEGMENTS) as? List<*>
        var offset = 0
        for (segment in segments.orEmpty()) {
            val text = (segment as ByteArray).decodeToString(throwOnInvalidSequence = true)
            val start = result.text.indexOf(text, offset)
            if (start < 0) return null
            offset = start + text.length
        }
        result.text
    } catch (_: CharacterCodingException) {
        null
    } catch (_: ReaderException) {
        null
    }
}

private fun scan(image: ImageProxy): String? {
    try {
        val y = image.planes.first()
        val buffer = y.buffer
        val bytes = ByteArray(buffer.remaining())
        buffer.get(bytes)
        return decodeQr(bytes, y.rowStride, image.width, image.height)
    } finally {
        image.close()
    }
}

@Composable
internal fun AppSettingsAction() {
    val context = LocalContext.current
    Action("App settings", "app-settings") {
        context.startActivity(
            Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", context.packageName, null),
            )
        )
    }
}

@Composable
internal fun Scanner(
    start: Boolean = false,
    look: Look = Look.FILLED,
    onCode: (String) -> Unit,
) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var active by rememberSaveable { mutableStateOf(false) }
    var denied by rememberSaveable { mutableStateOf(false) }
    var unavailable by remember { mutableStateOf(false) }
    val request =
        rememberLauncherForActivityResult(RequestPermission()) { granted ->
            denied = !granted
            active = granted
        }
    fun begin() {
        unavailable = false
        if (
            context.checkSelfPermission(Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        ) {
            active = true
            denied = false
        } else request.launch(Manifest.permission.CAMERA)
    }
    var waiting by rememberSaveable { mutableStateOf(start) }
    LaunchedEffect(Unit) {
        if (waiting) begin()
        waiting = false
    }
    Action(
        "Scan a code",
        "scan",
        look = look,
        icon = LineIcons.scanLine,
        onClick = ::begin,
    )
    if (denied) {
        Text(
            "Whaleshark needs the camera to scan a code. You can type or paste the details instead."
        )
        AppSettingsAction()
    }
    if (unavailable) Text("Camera unavailable. Type or paste the details instead.")
    if (active) {
        BackHandler { active = false }
        val preview = remember { PreviewView(context) }
        val result by rememberUpdatedState(onCode)
        DisposableEffect(owner, preview) {
            val worker = Executors.newSingleThreadExecutor()
            var closed = false
            val controller = LifecycleCameraController(context)
            fun unavailableCamera() {
                if (!closed) {
                    unavailable = true
                    active = false
                }
            }
            try {
                controller.setEnabledUseCases(CameraController.IMAGE_ANALYSIS)
                controller.setImageAnalysisAnalyzer(worker) { image ->
                    val code = scan(image)
                    if (code != null)
                        context.mainExecutor.execute {
                            if (!closed && active) {
                                active = false
                                result(code)
                            }
                        }
                }
                preview.controller = controller
                controller.bindToLifecycle(owner)
                val ready = controller.initializationFuture
                ready.addListener(
                    {
                        try {
                            ready.get()
                        } catch (_: Exception) {
                            unavailableCamera()
                        }
                    },
                    context.mainExecutor,
                )
            } catch (_: RuntimeException) {
                unavailableCamera()
            }
            onDispose {
                closed = true
                controller.clearImageAnalysisAnalyzer()
                controller.unbind()
                preview.controller = null
                worker.shutdown()
            }
        }
        AndroidView(
            factory = { preview },
            modifier = Modifier.fillMaxWidth().height(300.dp).testTag("preview"),
        )
        Action("Stop scanning", "stop-scan", look = Look.DANGER) { active = false }
    }
}
