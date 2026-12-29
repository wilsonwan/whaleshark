package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ApprovalChoice
import io.github.wilsonwan.whaleshark.protocol.ChoiceReach
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.RequestDetails

/** A choice that allows, as how far the yes reaches and what its button says. */
internal data class Reach(
    val choice: ApprovalChoice,
    val how: ChoiceReach,
    val words: String,
    val button: String,
)

private val olderLabels =
    listOf(
        Regex("allow once", RegexOption.IGNORE_CASE) to ChoiceReach.ONCE,
        Regex("allow for this turn", RegexOption.IGNORE_CASE) to ChoiceReach.TURN,
        Regex("allow for this session", RegexOption.IGNORE_CASE) to ChoiceReach.SESSION,
    )

private fun ApprovalChoice.how() =
    reach ?: olderLabels.find { (label, _) -> label.matches(this.label) }?.second

private fun ApprovalChoice.rule(reason: String?): String? {
    val prefix = "Session rules: "
    if (reach != ChoiceReach.SESSION || words != "The rules shown on this card") return words
    if (reason == null || !reason.startsWith(prefix)) return words
    return reason.removePrefix(prefix).substringBefore('\n')
}

private val durationOnly =
    Regex(
        "(?:(?:always )?(?:allow|approve) )?(?:(?:for|in|during) )?" +
            "(?:this |the current |the rest of (?:this|the) )?session[.!]?",
        RegexOption.IGNORE_CASE,
    )

private val ChoiceReach.words
    get() =
        when (this) {
            ChoiceReach.ONCE -> "Only this time"
            ChoiceReach.TURN -> "Only for this turn"
            ChoiceReach.SESSION -> "For the rest of this session"
            ChoiceReach.ALWAYS -> "Always"
        }

private val ChoiceReach.button
    get() =
        when (this) {
            ChoiceReach.ONCE,
            ChoiceReach.TURN -> "Allow"
            ChoiceReach.SESSION -> "Allow for now"
            ChoiceReach.ALWAYS -> "Always allow"
        }

/**
 * The choices that allow, the usual one first, when each says how far it reaches. Null when one
 * does not: it may do something else than allow, so each needs a button of its own.
 */
internal fun List<ApprovalChoice>.reaches(reason: String? = null): List<Reach>? {
    val reaches = filter {
        it.allows
    }
        .map { choice ->
            val how = choice.how() ?: return null
            val own =
                choice.rule(reason)?.takeUnless {
                    it.isEmpty() || (how == ChoiceReach.SESSION && durationOnly.matches(it.trim()))
                }
            Reach(choice, how, how.words + own?.let { ": $it" }.orEmpty(), how.button)
        }
        .sortedBy { it.how }
    return reaches.map { reach ->
        val same = reaches.any { it !== reach && it.words == reach.words }
        when {
            !same -> reach
            reach.how == ChoiceReach.SESSION ->
                reach.copy(words = "${reach.words} — ${reach.choice.label}")
            else -> reach.copy(words = reach.choice.label)
        }
    }
}

/** Whether the reach has to be shown: there is one to pick, or the only one lasts. */
internal fun List<Reach>.show() = size > 1 || single().how != ChoiceReach.ONCE

internal fun ItemContent.Request.allowedForSession(): Boolean {
    val selected = choice?.takeIf { it.allows } ?: return false
    val offered = (details as? RequestDetails.Approval)?.choices ?: return false
    return offered.singleOrNull { it.allows && it.label == selected.label }?.reach ==
        ChoiceReach.SESSION
}
