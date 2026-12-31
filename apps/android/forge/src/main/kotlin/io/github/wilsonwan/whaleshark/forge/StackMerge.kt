package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.protocol.*

sealed interface StackDialog {
    class Loading : StackDialog

    class Confirm(
        val destination: ForgeDestination,
        val plan: StackPlan,
        internal val eligible: () -> Boolean,
    ) : StackDialog

    data object Running : StackDialog

    class Report(val steps: List<StackStep> = emptyList(), val error: String? = null) : StackDialog
}

fun PullDetail.hasPrerequisite(): Boolean {
    val at = chain.indexOfFirst { it.number == summary.number }
    return summary.state == "open" &&
        viewer.canMerge &&
        at > 0 &&
        chain.take(at).any { it.state == "open" || it.state == "draft" }
}
