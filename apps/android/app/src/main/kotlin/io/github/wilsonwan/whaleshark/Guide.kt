package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext

internal enum class GuidePage(path: String) {
    START("docs/README.md"),
    PHONE("docs/connect-your-phone.md"),
    GUESTS("docs/guests.md");

    val url = "$REPOSITORY/blob/main/$path"
}

@Composable
internal fun PhoneGuideLink() {
    val context = LocalContext.current
    Action("How to connect your phone", "phone-guide") { context.openPage(GuidePage.PHONE.url) }
}
