package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*

private const val PREVIEW = 1000
private const val LABEL = 30

internal enum class NoticeAction {
    ALLOW,
    DENY,
    REPLY,
}

internal data class NoticeButton(
    val action: NoticeAction,
    val label: String,
    val choice: String? = null,
)

internal data class NoticePreview(
    val short: String,
    val expanded: String,
    val buttons: List<NoticeButton>,
)

private fun String.points() = codePointCount(0, length)

private fun String.complete(limit: Int) =
    length <= limit * 2 && points() <= limit && none { it in hiddenCharacters || it.isISOControl() }

private fun lines(parts: List<String>): String = buildString {
    var left = PREVIEW
    for ((index, part) in parts.withIndex()) {
        if (index > 0) {
            append('\n')
            left--
        }
        val more = index < parts.lastIndex
        val text = noticeText(part, left)
        if (more && text.points() >= left - 1) {
            append(noticeText(part, left - 1))
            if (!endsWith("…")) append("…")
            break
        }
        append(text)
        left -= text.points()
    }
}

private fun RequestDetails.Approval.preview(): NoticePreview {
    val parts =
        when (val subject = subject) {
            is ApprovalSubject.Command -> listOf(subject.command)
            is ApprovalSubject.ToolCall -> listOfNotNull(subject.name, subject.input)
            is Tool.Edit ->
                buildList {
                    val total = subject.changes.size + subject.changesOmitted
                    add("Edit $total files")
                    for (change in subject.changes.take(5)) add(change.path)
                    if (total > 5 || subject.changesOmitted > 0) add("…")
                }
        }
    val complete =
        subject !is Tool.Edit &&
            parts.all { it.complete(PREVIEW) } &&
            parts.sumOf { it.points() } + parts.size - 1 <= PREVIEW
    val buttons = buildList {
        val allow = choices.first { it.allows }
        val label = allow.label
        if (
            complete &&
                label.complete(LABEL) &&
                label.isNotBlank() &&
                choices.none {
                    it !== allow &&
                        noticeText(it.label, LABEL).trim().equals(label.trim(), ignoreCase = true)
                }
        )
            add(NoticeButton(NoticeAction.ALLOW, "Allow $label", allow.id))
        val deny = choices.first { !it.allows }
        add(NoticeButton(NoticeAction.DENY, "Deny " + noticeText(deny.label, LABEL), deny.id))
    }
    return NoticePreview(
        noticeText(title, ProtocolLimits.MAX_REQUEST_TITLE_LENGTH),
        lines(parts),
        buttons,
    )
}

internal fun RequestDetails.noticePreview(): NoticePreview =
    when (this) {
        is RequestDetails.Approval -> preview()
        is RequestDetails.Trust ->
            NoticePreview("Trust this folder?", noticeText(folder, PREVIEW), emptyList())
        is RequestDetails.Questions -> {
            val first = questions.first()
            val suffix =
                if (questions.size == 1) "" else "\nand ${questions.size - 1} more questions"
            val text = noticeText(first.text, PREVIEW - suffix.length) + suffix
            val buttons =
                if (questions.size == 1 && first.written && first.options.isEmpty())
                    listOf(NoticeButton(NoticeAction.REPLY, "Reply"))
                else emptyList()
            NoticePreview(text, text, buttons)
        }
    }
