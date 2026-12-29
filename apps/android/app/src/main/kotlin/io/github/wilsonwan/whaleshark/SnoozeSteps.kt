package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.UNTIL_WOKEN
import io.github.wilsonwan.whaleshark.saved.SnoozeTime
import java.time.Instant
import kotlinx.coroutines.delay

private const val DATE = "date"
private const val TIME = "time"
private const val TICK = 10_000L

/**
 * The snooze menu. The times are those of when it opened, and are worked out again at the press.
 */
@Composable
internal fun SnoozeChoices(
    times: List<SnoozeTime>,
    manual: Boolean,
    enabled: Boolean,
    clock: () -> Long = System::currentTimeMillis,
    own: () -> Unit,
    snooze: (Long) -> Unit,
) {
    val words = rememberTimeWords()
    var now by remember { mutableLongStateOf(clock()) }
    SheetGroup {
        for (choice in times.choices(now, words.zone)) SheetRow(
            choice.time.label,
            choice.time.tag,
            opens(enabled) {
                val pressed = clock()
                val until = choice.time.until(pressed, words.zone)
                if (until == null) now = pressed else snooze(until)
            },
            height = menuRow,
            aside = { Aside(words.coming(choice.until, now)) },
        )
        if (manual)
            SheetRow(
                "Until I wake it",
                "snooze-manual",
                opens(enabled) { snooze(UNTIL_WOKEN) },
                height = menuRow,
            )
        SheetRow("Choose a time…", "snooze-own", opens(enabled, own), height = menuRow)
    }
}

/** A date and time, or a length, of the person's own. */
@Composable
internal fun OwnSnoozeTime(
    enabled: Boolean,
    clock: () -> Long = System::currentTimeMillis,
    snooze: (Long) -> Unit,
) {
    val words = rememberTimeWords()
    var now by remember { mutableLongStateOf(clock()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(TICK)
            now = clock()
        }
    }
    var length by rememberSaveable { mutableStateOf(false) }
    var at by rememberSaveable { mutableLongStateOf(inAnHour(now)) }
    var count by rememberSaveable { mutableStateOf("2") }
    var unit by rememberSaveable { mutableStateOf(LengthUnit.HOURS) }
    var picking by rememberSaveable { mutableStateOf<String?>(null) }
    fun entered(on: Long) = if (length) ownSnooze(count, unit, on) else ownSnooze(at, on)
    val result = entered(now)
    fun submit() {
        now = clock()
        val pressed = entered(now)
        if (enabled && pressed is OwnSnooze.Until) snooze(pressed.at)
    }

    Segments(
        listOf(
            Segment("Date and time", "snooze-date-time"),
            Segment("For a while", "snooze-while"),
        ),
        if (length) 1 else 0,
        stacks = true,
    ) {
        length = it == 1
    }
    if (length) {
        OutlinedTextField(
            count,
            { count = it },
            Modifier.fillMaxWidth().testTag("snooze-count"),
            label = { Text("How long") },
            isError = result is OwnSnooze.Refused,
            singleLine = true,
            keyboardOptions =
                KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions { submit() },
        )
        Segments(
            LengthUnit.entries.map { Segment(it.label, "snooze-${it.name}") },
            unit.ordinal,
            stacks = true,
        ) {
            unit = LengthUnit.entries[it]
        }
    } else
        SheetGroup {
            SheetRow(
                "Date",
                "snooze-date",
                opens(true) { picking = DATE },
                height = menuRow,
                aside = { Aside(words.date(at)) },
            )
            SheetRow(
                "Time",
                "snooze-time",
                opens(true) { picking = TIME },
                height = menuRow,
                aside = { Aside(words.clock(at)) },
            )
        }
    Text(
        when (result) {
            is OwnSnooze.Until -> "Comes back ${words.coming(result.at, now)}"
            is OwnSnooze.Refused -> result.why
        },
        Modifier.padding(horizontal = 10.dp).testTag("snooze-line").semantics {
            liveRegion = LiveRegionMode.Polite
        },
        color =
            if (result is OwnSnooze.Refused) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
    Action(
        "Snooze",
        "snooze-submit",
        Modifier.fillMaxWidth(),
        enabled = enabled && result is OwnSnooze.Until,
        look = Look.FILLED,
    ) {
        submit()
    }

    val chosen = Instant.ofEpochMilli(at).atZone(words.zone)
    val close = { picking = null }
    when (picking) {
        DATE ->
            DateSheet(
                chosen.toLocalDate(),
                Instant.ofEpochMilli(now).atZone(words.zone),
                words,
                close,
            ) {
                at = chosen.with(it).toInstant().toEpochMilli()
            }
        TIME ->
            TimeSheet(chosen.toLocalTime(), words, close, remove = null) {
                at = chosen.with(it).toInstant().toEpochMilli()
            }
    }
}
