package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.scheduleDays
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZonedDateTime
import java.time.format.TextStyle
import java.util.Locale

private const val DATE = "date"
private const val TIME = "time"
private const val REPEATS = "repeats"
private const val HOUR = 60
private val intervals =
    listOf(15, 30, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 8 * HOUR, 12 * HOUR)
private val dayCircle = 42.dp

/** When the automation runs. The [note] says what was read from the message. */
@Composable
internal fun AutomationTiming(
    time: TimeDraft,
    note: String?,
    words: TimeWords,
    now: Long,
    enabled: Boolean,
    change: (TimeDraft) -> Unit,
) {
    var picking by rememberSaveable { mutableStateOf<String?>(null) }
    val zone = words.zone
    val at = (time.at ?: now).let { Instant.ofEpochMilli(it).atZone(zone) }
    WhenHeading(note)
    when (time.kind) {
        TimeKind.ONCE -> {
            val chosen = time.at
            NavRow(
                "Date",
                "automation-date",
                LineIcons.calendarClock,
                chosen?.let(words::date) ?: "Choose",
                enabled,
            ) {
                picking = DATE
            }
            NavRow(
                "Time",
                "automation-time",
                LineIcons.clock,
                chosen?.let(words::clock) ?: "Choose",
                enabled,
            ) {
                picking = TIME
            }
        }
        TimeKind.EVERY -> Unit
        TimeKind.DAILY -> {
            DayCircles(time.days, enabled) { change(time.copy(days = it)) }
            for (clock in time.times.sorted()) NavRow(
                "Time",
                "automation-at-$clock",
                LineIcons.clock,
                words.clock(clock),
                enabled,
            ) {
                picking = clock
            }
        }
    }
    NavRow(
        "Repeats",
        "automation-repeats",
        LineIcons.refreshCw,
        when (time.kind) {
            TimeKind.ONCE -> "Once"
            TimeKind.EVERY -> every(time.minutes)
            TimeKind.DAILY -> "On days"
        },
        enabled,
    ) {
        picking = REPEATS
    }
    val close = { picking = null }
    when (val open = picking.takeIf { enabled }) {
        null -> Unit
        REPEATS -> RepeatSheet(time, close, change)
        DATE ->
            DateSheet(at.toLocalDate(), Instant.ofEpochMilli(now).atZone(zone), words, close) {
                change(
                    time.copy(at = at.with(it).withSecond(0).withNano(0).toInstant().toEpochMilli())
                )
            }
        TIME ->
            TimeSheet(at.toLocalTime(), words, close, remove = null) {
                change(time.copy(at = at.with(it).toInstant().toEpochMilli()))
            }
        else ->
            TimeSheet(
                LocalTime.parse(open),
                words,
                close,
                remove =
                    if (time.times.size < 2) null
                    else ({ change(time.copy(times = time.times - open)) }),
            ) {
                change(time.copy(times = (time.times - open + "$it").distinct()))
            }
    }
}

@Composable
private fun WhenHeading(note: String?) {
    val colors = MaterialTheme.colorScheme
    FlowRow(Modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 8.dp)) {
        ProvideTextStyle(MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Normal)) {
            Text("When", Modifier.semantics { heading() }, color = colors.onSurfaceVariant)
            if (note != null)
                Text(
                    " · $note",
                    Modifier.testTag("automation-written").semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    color = colors.primary,
                )
        }
    }
}

@Composable
private fun DayCircles(days: List<String>, enabled: Boolean, change: (List<String>) -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        for ((index, day) in scheduleDays.withIndex()) {
            val on = day in days
            val name = DayOfWeek.of(index + 1).getDisplayName(TextStyle.FULL, Locale.ENGLISH)
            Box(
                Modifier.weight(1f)
                    .heightIn(min = touchTarget)
                    .toggleable(on, enabled, Role.Checkbox) {
                        change(if (it) days + day else days - day)
                    }
                    .testTag("automation-day-$day")
                    .clearAndSetSemantics {
                        contentDescription = name
                        role = Role.Checkbox
                        toggleableState = ToggleableState(on)
                        if (enabled)
                            onClick {
                                change(if (on) days - day else days + day)
                                true
                            }
                        else disabled()
                    },
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.size(dayCircle)
                        .background(if (on) colors.primary else fillColor(), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        name.take(1),
                        color = if (on) colors.onPrimary else colors.onSurfaceVariant,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }
    }
}

@Composable
private fun RepeatSheet(time: TimeDraft, close: () -> Unit, change: (TimeDraft) -> Unit) {
    fun choose(kind: TimeKind, minutes: Int = time.minutes) {
        change(time.choose(kind, System.currentTimeMillis()).copy(minutes = minutes))
        close()
    }
    val current = time.minutes.takeIf { time.kind == TimeKind.EVERY }
    Sheet("Repeats", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .selectableGroup()
                .padding(vertical = 8.dp)
        ) {
            Option("On days", "automation-daily", time.kind == TimeKind.DAILY) {
                choose(TimeKind.DAILY)
            }
            for (minutes in (intervals + listOfNotNull(current)).distinct().sorted()) Option(
                every(minutes),
                "automation-every-$minutes",
                current == minutes,
            ) {
                choose(TimeKind.EVERY, minutes)
            }
            Option("Once", "automation-once", time.kind == TimeKind.ONCE) {
                choose(TimeKind.ONCE)
            }
        }
    }
}

@Composable
internal fun DateSheet(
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
internal fun TimeSheet(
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
