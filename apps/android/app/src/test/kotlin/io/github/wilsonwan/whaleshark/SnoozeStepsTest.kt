package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.UNTIL_WOKEN
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class SnoozeStepsTest : ShellFixture() {
    private var now = at(10, 0)
    private val sent = mutableListOf<Long>()

    private fun at(hour: Int, minute: Int) =
        LocalDate.of(2026, 12, 15)
            .atTime(LocalTime.of(hour, minute))
            .atZone(ZoneId.systemDefault())
            .toInstant()
            .toEpochMilli()

    private fun show(content: @Composable () -> Unit) {
        compose.runOnUiThread {
            compose.activity.setContent { WhalesharkTheme { Column { content() } } }
        }
    }

    @Test
    fun theTimesAreWorkedOutAgainAtThePress() {
        show {
            SnoozeChoices(Settings.snoozeTimes.initial, true, true, { now }, {}) { sent += it }
        }
        tag("snooze-after-60").assertTextEquals("For 1 hour", "11:00 AM")
        tag("snooze-today-18:00").assertTextEquals("This evening", "6:00 PM")
        now = at(10, 20)
        tap("snooze-after-60")
        assertEquals(listOf(at(11, 20)), sent)
        now = at(18, 30)
        tap("snooze-today-18:00")
        assertEquals(1, sent.size)
        tag("snooze-today-18:00").assertDoesNotExist()
        tag("snooze-after-60").assertTextEquals("For 1 hour", "7:30 PM")
        tap("snooze-manual")
        assertEquals(UNTIL_WOKEN, sent.last())
    }

    @Test
    fun aTimeThatPassedMeanwhileIsRefusedAtThePress() {
        show { OwnSnoozeTime(true, { now }) { sent += it } }
        tag("snooze-line").assertTextEquals("Comes back 11:00 AM")
        now = at(11, 0)
        tap("snooze-submit")
        tag("snooze-line").assertTextEquals("This time has passed. Choose a later one.")
        tag("snooze-submit").assertIsNotEnabled()
        assertEquals(emptyList<Long>(), sent)
        tap("snooze-while")
        tag("snooze-line").assertTextEquals("Comes back 1:00 PM")
        tag("snooze-count").performTextReplacement("")
        tag("snooze-line").assertTextEquals("Enter a whole number from 1.")
        tag("snooze-count").performTextReplacement("366")
        tap("snooze-DAYS")
        tag("snooze-line").assertTextEquals("Choose a time in the next 365 days.")
        tag("snooze-count").performTextReplacement("3")
        tag("snooze-line").assertTextEquals("Comes back Fri 11:00 AM")
        tag("snooze-count").performImeAction()
        assertEquals(listOf(at(11, 0) + 3 * 86_400_000), sent)
    }
}
