package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*

private fun Tool.isKindOf(subject: ApprovalSubject) =
    when (subject) {
        is ApprovalSubject.Command -> this is Tool.Command
        is Tool.Edit -> this is Tool.Edit
        is ApprovalSubject.ToolCall -> this !is Tool.Command && this !is Tool.Edit
    }

private fun Tool.isAbout(subject: ApprovalSubject) =
    when (subject) {
        is ApprovalSubject.Command ->
            this is Tool.Command && command.trim() == subject.command.trim()
        is Tool.Edit ->
            this is Tool.Edit && changes.any { own -> subject.changes.any { it.path == own.path } }
        is ApprovalSubject.ToolCall -> this is Tool.Other && name == subject.name
    }

/**
 * The ids of the steps that an open approval is about. A request does not name its step, so it is
 * the running one with the same subject, or the only running one of the same kind.
 */
internal fun waitingSteps(items: List<TimelineItem>): Set<String> {
    val running = items.mapNotNull { item ->
        (item.content as? ItemContent.ToolRun)
            ?.takeIf { it.status == ToolStatus.RUNNING }
            ?.let { item.id to it.tool }
    }
    if (running.isEmpty()) return emptySet()
    return buildSet {
        for (item in items) {
            val request = item.content as? ItemContent.Request ?: continue
            val approval = request.details as? RequestDetails.Approval ?: continue
            if (request.background == true || request.outcome != RequestOutcome.OPEN) continue
            val left = running.filter { (id, tool) ->
                id !in this && tool.isKindOf(approval.subject)
            }
            val step = left.lastOrNull { it.second.isAbout(approval.subject) }
            (step ?: left.singleOrNull())?.let { add(it.first) }
        }
    }
}
