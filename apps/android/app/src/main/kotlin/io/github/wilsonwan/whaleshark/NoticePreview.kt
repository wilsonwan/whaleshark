package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import java.text.Normalizer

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

private fun String.normalizedLabel() =
    Normalizer.normalize(trim(), Normalizer.Form.NFKC).lowercase()

private val refusal =
    Regex(
        """\b(no|nope|not|deny|reject|decline|disallow|disapprove|refuse|cancel|block|never|don['’]t)\b"""
    )
private val approval =
    Regex("""\b(yes|allow|approve|accept|permit|grant|confirm|agree|ok|okay)\b""")

private fun ApprovalChoice.contradictsEffect(): Boolean {
    val text = label.normalizedLabel()
    val negative = refusal.containsMatchIn(text)
    return if (allows) negative else !negative && approval.containsMatchIn(text)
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
                    it.contradictsEffect() ||
                        (it !== allow &&
                            noticeText(it.label, LABEL).normalizedLabel() ==
                                label.normalizedLabel())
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
        is RequestDetails.Secret ->
            NoticePreview("Needs you: Secret", "Needs you: Secret", emptyList())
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
