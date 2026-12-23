package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.os.PersistableBundle
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import io.github.wilsonwan.whaleshark.connection.PhoneKey
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun keyQr(line: String) = QRCodeWriter().encode(line, BarcodeFormat.QR_CODE, 0, 0)

@Composable
internal fun PhoneKeyScreen(keys: PhoneKeys, back: (() -> Unit)?) {
    val context = LocalContext.current
    var key by remember { mutableStateOf<PhoneKey?>(null) }
    var failed by remember { mutableStateOf(false) }
    var confirm by rememberSaveable { mutableStateOf(false) }
    var replace by remember { mutableStateOf(false) }
    LaunchedEffect(replace) {
        failed = false
        key =
            withContext(Dispatchers.IO) {
                try {
                    if (replace) keys.makeNew() else keys.getOrMake()
                } catch (_: Exception) {
                    null
                }
            }
        failed = key == null
        if (failed) replace = false
    }
    Page("Phone key", back) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (failed) {
                Text(
                    "The phone's key cannot be read. Make a new key. Your computers must then let this phone in again."
                )
                Action("Make a new key", "replace") { confirm = true }
            }
            key?.let { phone ->
                val line = phone.openSshLine
                Text(
                    "Scanning a code adds this key for you, and so does the app when you sign in with a password and let this phone in. To add it by hand, put this line in ~/.ssh/authorized_keys on the computer. Computers with Tailscale SSH need no key."
                )
                PhoneGuideLink()
                Text(line, Modifier.testTag("public-key"))
                Text(phone.fingerprint)
                Row {
                    Action("Copy", "copy") {
                        val clip = ClipData.newPlainText("Phone public key", line)
                        clip.description.extras =
                            PersistableBundle().apply {
                                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, false)
                            }
                        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
                    }
                    Action("Share", "share") {
                        val send =
                            Intent(Intent.ACTION_SEND)
                                .setType("text/plain")
                                .putExtra(Intent.EXTRA_TEXT, line)
                        context.startActivity(Intent.createChooser(send, null))
                    }
                }
                val qr = remember(line) { keyQr(line) }
                val colors = LocalWhalesharkColors.current
                val (ink, paper) =
                    listOf(colors[ColorTokens.textPrimary], colors[ColorTokens.bgSheet]).sortedBy {
                        it.luminance()
                    }
                Canvas(
                    Modifier.size(280.dp)
                        .align(Alignment.CenterHorizontally)
                        .testTag("qr")
                        .semantics { contentDescription = "Phone public key QR code" }
                ) {
                    drawRect(paper)
                    val unit = (size.minDimension / qr.width).toInt().toFloat()
                    val start = (size.minDimension - unit * qr.width) / 2
                    for (y in 0 until qr.height) for (x in 0 until qr.width) if (qr[x, y]) {
                        drawRect(
                            ink,
                            Offset(start + x * unit, start + y * unit),
                            Size(unit, unit),
                        )
                    }
                }
            }
        }
    }
    if (confirm)
        Confirm(
            "Make a new phone key? Your computers must then let this phone in again.",
            "Make a new key",
            { confirm = false },
        ) {
            confirm = false
            replace = true
        }
}
