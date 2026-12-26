package io.github.wilsonwan.whaleshark

/** What a person can set of a time: its kind with the days or the interval, or the clock. */
internal enum class TimePart {
    WHEN,
    CLOCK,
}

/** The [note] says what of [time] came from the message. */
internal class WrittenTime(val time: TimeDraft, val note: String?)

/** This time with what the person wrote, except for the parts they set [byHand]. */
internal fun TimeDraft.with(written: SaidTime?, byHand: Set<TimePart>): WrittenTime {
    val nothing = WrittenTime(this, null)
    if (written == null) return nothing
    if (written.minutes != null && byHand.isEmpty())
        return WrittenTime(
            copy(kind = TimeKind.EVERY, minutes = written.minutes),
            "from what you wrote",
        )
    val days = written.days.takeUnless { TimePart.WHEN in byHand }
    val times = written.times.takeUnless { TimePart.CLOCK in byHand }
    val repeats = kind == TimeKind.DAILY || TimePart.WHEN !in byHand
    if (!repeats || days == null && times == null) return nothing
    return WrittenTime(
        copy(kind = TimeKind.DAILY, days = days ?: this.days, times = times ?: this.times),
        when {
            times == null -> "days from what you wrote"
            days == null -> "time from what you wrote"
            else -> "from what you wrote"
        },
    )
}

private fun TimeDraft.sameWhen(other: TimeDraft) =
    kind == other.kind &&
        days.toSet() == other.days.toSet() &&
        minutes == other.minutes &&
        at == other.at

/**
 * The draft of [values] in which the person made [next] out of the time shown. What they did not
 * change goes on following the message.
 */
internal fun chooseTime(values: AutomationValues, next: TimeDraft): AutomationDraft {
    val shown = values.time
    val changed = buildSet {
        if (!next.sameWhen(shown)) add(TimePart.WHEN)
        if (next.times != shown.times) add(TimePart.CLOCK)
    }
    val base = values.unwrittenTime
    val time = if (TimePart.WHEN in changed) next else base
    return values.draft.copy(
        time =
            time.copy(
                times = if (TimePart.CLOCK in changed) next.times else base.times,
                zone = next.zone,
            ),
        byHand = values.draft.byHand + changed,
        zoneChosen =
            next.zone != shown.zone || (values.draft.zoneChosen ?: (values.draft.time != null)),
    )
}
