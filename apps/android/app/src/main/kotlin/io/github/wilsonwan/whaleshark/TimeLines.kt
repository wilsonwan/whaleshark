package io.github.wilsonwan.whaleshark

import android.icu.text.DateFormat
import android.icu.util.TimeZone
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay

/** Such as "Today, 11:39", in the order of the [locale]. The year stands only on another one. */
internal fun saidAt(
    time: Long,
    today: LocalDate,
    zone: ZoneId,
    locale: Locale,
    hours24: Boolean,
): String {
    fun written(skeleton: String) =
        DateFormat.getInstanceForSkeleton(skeleton, locale)
            .apply { timeZone = TimeZone.getTimeZone(zone.id) }
            .format(Date(time))
    val day = Instant.ofEpochMilli(time).atZone(zone).toLocalDate()
    val name =
        when {
            day == today -> "Today"
            day == today.minusDays(1) -> "Yesterday"
            day.year == today.year -> written("dMMMM")
            else -> written("dMMMMy")
        }
    return "$name, ${written(if (hours24) "Hm" else "hm")}"
}

/** The day it is on this phone, also after midnight and after the phone slept. */
@Composable
private fun rememberToday(zone: ZoneId, now: () -> Long): LocalDate {
    fun today() = Instant.ofEpochMilli(now()).atZone(zone).toLocalDate()
    val phase by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    var today by remember(zone) { mutableStateOf(today()) }
    LaunchedEffect(zone, phase) {
        while (true) {
            today = today()
            val midnight = today.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
            delay((midnight - now()).coerceAtLeast(1))
        }
    }
    return today
}

/** When the message below was written. */
@Composable
internal fun TimeLine(time: Long, now: () -> Long = System::currentTimeMillis) {
    val zone = ZoneId.systemDefault()
    val today = rememberToday(zone, now)
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val hours24 = android.text.format.DateFormat.is24HourFormat(context)
    val words =
        remember(time, today, zone, locale, hours24) { saidAt(time, today, zone, locale, hours24) }
    RuledLine(
        words,
        "time",
        MaterialTheme.colorScheme.onSurfaceVariant,
        MaterialTheme.colorScheme.outlineVariant,
    )
}

/** What the person has not seen begins below. */
@Composable
internal fun NewLine() {
    val blue = LocalWhalesharkColors.current[ColorTokens.statusWorking]
    RuledLine("New", "new-line", blue, blue)
}

@Composable
private fun RuledLine(words: String, tag: String, color: Color, rule: Color) =
    Row(
        Modifier.fillMaxWidth().padding(vertical = 12.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        HorizontalDivider(Modifier.weight(1f), color = rule)
        Text(
            words,
            Modifier.testTag(tag).semantics { heading() },
            color = color,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodySmall,
        )
        HorizontalDivider(Modifier.weight(1f), color = rule)
    }
