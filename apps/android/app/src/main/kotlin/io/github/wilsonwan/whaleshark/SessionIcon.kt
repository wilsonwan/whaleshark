package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What stands at the start of a row in a list of sessions. */
internal enum class SessionIcon(val label: String) {
    PROJECT("Project"),
    AGENT("Agent"),
}

@Stable
internal class SessionIconSetting(
    private val scope: CoroutineScope? = null,
    private val context: Context? = null,
) {
    var value by mutableStateOf(SessionIcon.PROJECT)
        private set

    private var chosen = false

    private fun store(): SharedPreferences? =
        context?.getSharedPreferences("display", Context.MODE_PRIVATE)

    suspend fun load() {
        val name = withContext(Dispatchers.IO) { store()?.getString(KEY, null) }
        if (!chosen) SessionIcon.entries.find { it.name == name }?.let { value = it }
    }

    fun choose(icon: SessionIcon) {
        chosen = true
        value = icon
        scope?.launch(Dispatchers.IO) { store()?.edit { putString(KEY, icon.name) } }
    }

    private companion object {
        const val KEY = "session-icon"
    }
}

internal val LocalSessionIcon = staticCompositionLocalOf { SessionIconSetting() }

private val tileColors =
    with(ColorTokens) {
        listOf(
            synKw,
            accent,
            ultracode4,
            synStr,
            githubOpen,
            synType,
            ultracode1,
            synNum,
            ultracode2,
        )
    }

/** The same name has the same colour on every phone. */
internal fun tileColor(name: String) =
    tileColors[name.trim().lowercase().hashCode().mod(tileColors.size)].light

internal fun tileLetter(name: String): String {
    val start = name.indices.firstOrNull { Character.isLetterOrDigit(name.codePointAt(it)) }
    return if (start == null) "?"
    else String(Character.toChars(Character.toUpperCase(name.codePointAt(start))))
}

@Composable
internal fun ProjectIcon(name: String, modifier: Modifier = Modifier, size: Dp = 34.dp) {
    val letter = with(LocalDensity.current) { (size * 0.48f).toSp() }
    Box(
        modifier
            .size(size)
            .background(tileColor(name), RoundedCornerShape(size * 0.3f))
            .testTag("project-icon"),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            tileLetter(name),
            color = ColorTokens.qrLight.light,
            maxLines = 1,
            style = TextStyle(fontSize = letter, fontWeight = FontWeight.SemiBold),
        )
    }
}
