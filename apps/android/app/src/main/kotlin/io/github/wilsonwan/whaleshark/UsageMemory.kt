package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal const val MOST_ANSWERS = 48

internal data class UsageOrigin(
    val server: String?,
    val epoch: String?,
    val settings: Long?,
    val choices: Map<String, Boolean>?,
)

internal fun MachineSessions.usageOrigin(): UsageOrigin {
    val snapshot = link.directory.snapshot.value
    return UsageOrigin(
        snapshot.server,
        snapshot.cursor?.epoch,
        snapshot.entities[EntityKey("settings", "machine")]?.seq,
        outside.over(snapshot.settings()?.usageSources),
    )
}

internal class UsageFailure(val connection: Connected, val message: String, val old: Boolean)

internal class UsageEntry(
    val answer: UsageAnswer?,
    val single: UsagePage?,
    val failure: UsageFailure? = null,
)

internal data class UsageContribution(
    val source: UsageSource,
    val revision: Any,
    val current: Boolean,
    val scanning: Boolean,
    val pending: Set<String>,
    val moreRows: Boolean,
)

internal class UsagePage(
    val range: UsageRange?,
    val parts: List<UsageContribution>,
    val labels: UsageLabels,
    val summary: UsageSummary?,
    val limits: UsageLimits?,
    val size: Int,
) {
    val members = parts.associateBy { it.source }
    val hasFigures = summary != null || limits?.forAgent(null)?.plans?.isNotEmpty() == true
}

private fun UsageShown.contribution(): UsageContribution? {
    val answer = answer ?: return null
    return UsageContribution(
        source,
        answer.revision,
        answer is UsageAnswer.Report || current && failure == null,
        answer is UsageAnswer.Report && answer.report.scanning,
        (answer as? UsageAnswer.Limits)?.pending.orEmpty(),
        answer is UsageAnswer.Report && answer.report.next != null && !answer.cut,
    )
}

internal fun prepareUsagePage(
    range: UsageRange?,
    shown: List<UsageShown>,
    labels: UsageLabels,
    now: Long,
): UsagePage {
    val answers = shown.mapNotNull { it.answer }
    val summary = range?.let {
        summarizeUsage(answers.filterIsInstance<UsageAnswer.Report>(), labels, it.days == 1)
    }
    val limits =
        if (range != null) null
        else {
            val readings = shown.flatMap { one ->
                val answer = one.answer as? UsageAnswer.Limits
                answer?.entries.orEmpty().map {
                    Reading(one.source.id, one.source.name, it, one.current && one.failure == null)
                }
            }
            UsageLimits(readings, labels, now)
        }
    return UsagePage(
        range,
        shown.mapNotNull { it.contribution() },
        labels,
        summary,
        limits,
        answers.sumOf { it.size },
    )
}

/** The answers and finished pages of the running app. Only the visible set may exceed a budget. */
internal class UsageMemory {
    private val entries = mutableStateMapOf<UsageQuestion, UsageEntry>()
    private val recent = LinkedHashSet<UsageQuestion>()
    private var combined by mutableStateOf(emptyList<UsagePage>())
    private var onPage = emptySet<UsageQuestion>()

    val kept
        get() = entries.values.sumOf { it.answer?.size ?: 1 }

    val count
        get() = entries.size

    operator fun get(question: UsageQuestion) = entries[question]

    operator fun set(question: UsageQuestion, entry: UsageEntry) {
        entries[question] = entry
        visit(question)
        trim()
    }

    fun show(questions: Set<UsageQuestion>) {
        onPage = questions
        for (question in questions) if (question in entries) visit(question)
        trim()
    }

    private fun visit(question: UsageQuestion) {
        recent.remove(question)
        recent.add(question)
    }

    fun forget(sessions: MachineSessions) {
        recent.filter { it.sessions === sessions }.forEach(::forget)
        if (building?.parts?.any { it.source.sessions === sessions } == true) stop()
    }

    private fun forget(question: UsageQuestion) {
        recent.remove(question)
        entries.remove(question)
        combined = combined.filterNot { page ->
            page.range == question.range &&
                page.parts.any { it.source.sessions === question.sessions }
        }
    }

    private fun trim() {
        var size = kept
        for (question in recent.toList()) {
            if (entries.size <= MOST_ANSWERS && size <= MOST_KEPT) break
            if (question in onPage) continue
            size -= entries[question]?.answer?.size ?: 1
            forget(question)
        }
        if (onPage.isEmpty()) {
            stop()
            combined = combined.filter { it.size <= MOST_KEPT }
        }
    }

    private fun UsageShown.single(range: UsageRange?): UsagePage? {
        if (answer == null) return null
        return entries[UsageQuestion(source.sessions, range)]?.single?.takeIf {
            source in it.members
        }
    }

    /** A page for the chosen computers, or the largest part already finished. */
    fun page(range: UsageRange?, shown: List<UsageShown>): UsagePage? {
        if (shown.size == 1) return shown.first().single(range)
        val available = shown.filter { it.answer != null }
        if (available.isEmpty()) return null
        if (available.size == 1) return available.first().single(range)
        val sources = available.mapTo(mutableSetOf()) { it.source }
        var best: UsagePage? = null
        for (page in combined) {
            if (page.range != range || page.parts.size <= (best?.parts?.size ?: 0)) continue
            if (page.parts.size > available.size) continue
            if (page.parts.all { it.source in sources }) {
                best = page
                if (page.parts.size == available.size) break
            }
        }
        if (best?.hasFigures == true) return best
        for (one in available) {
            val single = one.single(range) ?: continue
            if (single.hasFigures) return single
            if (best == null) best = single
        }
        return best
    }

    private class Build(val parts: List<UsageContribution>, val labels: UsageLabels) {
        var job: Job? = null
    }

    private var building by mutableStateOf<Build?>(null)

    val preparing
        get() = building != null

    private fun stop() {
        building?.job?.cancel()
        building = null
    }

    fun prepare(
        range: UsageRange?,
        shown: List<UsageShown>,
        labels: UsageLabels,
        now: Long,
    ) {
        val parts = shown.mapNotNull { it.contribution() }
        if (building?.let { it.parts == parts && it.labels == labels } == true) return
        stop()
        if (parts.isEmpty()) return
        val ready = page(range, shown)
        if (ready != null && ready.parts == parts && ready.labels == labels) {
            if (parts.size > 1 && combined.firstOrNull() !== ready) remember(ready)
            return
        }
        val build = Build(parts, labels)
        building = build
        val owner = parts.first().source.sessions
        build.job =
            owner.scope.launch {
                try {
                    val result =
                        withContext(owner.worker) {
                            prepareUsagePage(range, shown, labels, now)
                        }
                    if (building === build) remember(result)
                } finally {
                    if (building === build) building = null
                }
            }
    }

    private fun remember(page: UsagePage) {
        val one = page.parts.singleOrNull()
        if (one != null) {
            val question = UsageQuestion(one.source.sessions, page.range)
            val entry = entries[question] ?: return
            if (entry.answer?.revision === one.revision)
                entries[question] = UsageEntry(entry.answer, page, entry.failure)
            return
        }
        combined = buildList {
            add(page)
            var size = page.size
            for (old in combined) {
                if (old.range == page.range && old.members.keys == page.members.keys) continue
                if (this.size == MOST_ANSWERS || size + old.size > MOST_KEPT) break
                add(old)
                size += old.size
            }
        }
    }
}
