package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MAX_DAILY_TIMES
import io.github.wilsonwan.whaleshark.protocol.scheduleDays
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.Locale

private const val DATE = "date"
private const val TIME = "time"
private const val ZONE = "zone"

/** When the automation runs. */
@Composable
internal fun AutomationTiming(
    time: TimeDraft,
    words: TimeWords,
    now: Long,
    enabled: Boolean,
    change: (TimeDraft) -> Unit,
) {
    var picking by rememberSaveable { mutableStateOf<String?>(null) }
    val zone = words.zone
    val at = (time.at ?: now).let { Instant.ofEpochMilli(it).atZone(zone) }
    Group("When")
    Segments(
        listOf(
            Segment("Once", "automation-once"),
            Segment("Every", "automation-every"),
            Segment("On days", "automation-daily"),
        ),
        time.kind.ordinal,
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        enabled,
    ) {
        change(time.choose(TimeKind.entries[it], System.currentTimeMillis()))
    }
    when (time.kind) {
        TimeKind.ONCE -> {
            val chosen = time.at
            NavRow(
                "Date",
                "automation-date",
                value = chosen?.let(words::date) ?: "Choose",
                enabled = enabled,
            ) {
                picking = DATE
            }
            NavRow(
                "Time",
                "automation-time",
                value = chosen?.let(words::clock) ?: "Choose",
                enabled = enabled,
            ) {
                picking = TIME
            }
        }
        TimeKind.EVERY ->
            FormText(
                "Minutes",
                "automation-minutes",
                time.minutes,
                false,
                enabled,
                note = "15 to 10,080. An hour is 60, a day is 1,440.",
                keyboard = KeyboardOptions(keyboardType = KeyboardType.Number),
            ) {
                change(time.copy(minutes = it))
            }
        TimeKind.DAILY -> {
            FlowRow(
                Modifier.padding(horizontal = 20.dp),
                Arrangement.spacedBy(6.dp),
            ) {
                for (day in scheduleDays) ToggleChip(
                    day.replaceFirstChar(Char::uppercase),
                    "automation-day-$day",
                    null,
                    day in time.days,
                    enabled,
                ) { on ->
                    change(time.copy(days = if (on) time.days + day else time.days - day))
                }
            }
            FlowRow(
                Modifier.padding(horizontal = 20.dp),
                Arrangement.spacedBy(6.dp),
            ) {
                for (clock in time.times.sorted()) Chip(
                    words.clock(clock),
                    "automation-at-$clock",
                    label = "Change ${words.clock(clock)}",
                    enabled = enabled,
                    opens = true,
                ) {
                    picking = clock
                }
                if (time.times.size < MAX_DAILY_TIMES)
                    Chip("Add a time", "automation-add-time", enabled = enabled) { picking = TIME }
            }
            NavRow(
                "Time zone",
                "automation-zone",
                value = time.zone,
                enabled = enabled,
            ) {
                picking = ZONE
            }
        }
    }
    nextWords(time, words, now)?.let {
        Text(
            it,
            Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
                .testTag("automation-next")
                .semantics { liveRegion = LiveRegionMode.Polite },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    val close = { picking = null }
    when (val open = picking.takeIf { enabled }) {
        null -> Unit
        DATE ->
            DateSheet(at.toLocalDate(), Instant.ofEpochMilli(now).atZone(zone), words, close) {
                change(
                    time.copy(at = at.with(it).withSecond(0).withNano(0).toInstant().toEpochMilli())
                )
            }
        ZONE -> ZoneSheet(time.zone, zone, close) { change(time.copy(zone = it)) }
        else -> {
            val once = time.kind == TimeKind.ONCE
            val old = open.takeIf { it != TIME }
            val start =
                when {
                    once -> at.toLocalTime()
                    else -> old?.let(LocalTime::parse) ?: LocalTime.of(9, 0)
                }
            TimeSheet(
                start,
                words,
                close,
                remove =
                    if (old == null || time.times.size < 2) null
                    else ({ change(time.copy(times = time.times - old)) }),
            ) {
                val clock = "$it"
                change(
                    if (once) time.copy(at = at.with(it).toInstant().toEpochMilli())
                    else time.copy(times = (time.times - setOfNotNull(old) + clock).distinct())
                )
            }
        }
    }
}

@Composable
private fun DateSheet(
    current: LocalDate,
    now: ZonedDateTime,
    words: TimeWords,
    close: () -> Unit,
    choose: (LocalDate) -> Unit,
) {
    val today = now.toLocalDate()
    val days = remember(today) { (0..FURTHEST_DAYS).map { today.plusDays(it.toLong()) } }
    Sheet("Date", close, tall = true) {
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("dates"),
            rememberLazyListState(days.indexOf(current).coerceAtLeast(0)),
            PaddingValues(bottom = 16.dp),
        ) {
            items(days, { "$it" }) { day ->
                Option(
                    words.date(day),
                    "date-$day",
                    selected = day == current,
                    mark =
                        when (day) {
                            today -> "Today"
                            today.plusDays(1) -> "Tomorrow"
                            else -> null
                        },
                ) {
                    choose(day)
                    close()
                }
            }
        }
    }
}

@Composable
private fun TimeSheet(
    start: LocalTime,
    words: TimeWords,
    close: () -> Unit,
    remove: (() -> Unit)?,
    choose: (LocalTime) -> Unit,
) {
    var hour by rememberSaveable { mutableIntStateOf(start.hour) }
    var minute by rememberSaveable { mutableIntStateOf(start.minute) }
    Sheet("Time", close) {
        Row(Modifier.weight(1f, fill = false).heightIn(max = 336.dp)) {
            Numbers(24, hour, "hour", words::hour) { hour = it }
            Numbers(60, minute, "minute", { "%02d".format(Locale.ROOT, it) }) { minute = it }
        }
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(4.dp)) {
            val chosen = LocalTime.of(hour, minute)
            Action(
                "Choose ${words.clock("$chosen")}",
                "confirm",
                Modifier.fillMaxWidth(),
                look = Look.FILLED,
            ) {
                choose(chosen)
                close()
            }
            if (remove != null)
                Action(
                    "Remove this time",
                    "remove-time",
                    Modifier.fillMaxWidth(),
                    look = Look.DANGER,
                ) {
                    remove()
                    close()
                }
        }
    }
}

@Composable
private fun RowScope.Numbers(
    count: Int,
    chosen: Int,
    tag: String,
    name: (Int) -> String,
    choose: (Int) -> Unit,
) =
    LazyColumn(
        Modifier.weight(1f).selectableGroup().testTag("${tag}s"),
        rememberLazyListState((chosen - 2).coerceAtLeast(0)),
    ) {
        items(count, { it }) { number ->
            Option(name(number), "$tag-$number", selected = number == chosen) { choose(number) }
        }
    }

@Composable
private fun ZoneSheet(current: String, phone: ZoneId, close: () -> Unit, choose: (String) -> Unit) {
    val search = rememberTextFieldState()
    val all =
        remember(current, phone) {
            (listOf(current, phone.id, "UTC") + ZoneId.getAvailableZoneIds().sorted()).distinct()
        }
    val query = search.text.trim().toString().replace(' ', '_')
    Sheet("Time zone", close, tall = true) {
        SheetSearch(search, "Search time zones", "zone-search")
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("zones"),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            items(all.filter { it.contains(query, ignoreCase = true) }, { it }) { id ->
                Option(
                    id,
                    "zone-$id",
                    selected = id == current,
                    mark = "This phone".takeIf { id == phone.id },
                ) {
                    choose(id)
                    close()
                }
            }
        }
    }
}
