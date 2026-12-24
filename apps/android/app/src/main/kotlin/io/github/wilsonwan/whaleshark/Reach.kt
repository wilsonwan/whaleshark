package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ApprovalChoice
import io.github.wilsonwan.whaleshark.protocol.ChoiceReach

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
internal fun List<ApprovalChoice>.reaches(): List<Reach>? {
    val reaches = filter {
        it.allows
    }
        .map { choice ->
            val how = choice.how() ?: return null
            val own = choice.words.takeIf { how != ChoiceReach.SESSION }
            Reach(choice, how, how.words + own?.let { ": $it" }.orEmpty(), how.button)
        }
    return reaches.map { reach ->
        val same = reaches.any { it !== reach && it.words == reach.words }
        if (same) reach.copy(words = reach.choice.label) else reach
    }
}

/** Whether the reach has to be shown: there is one to pick, or the only one lasts. */
internal fun List<Reach>.show() = size > 1 || single().how != ChoiceReach.ONCE
