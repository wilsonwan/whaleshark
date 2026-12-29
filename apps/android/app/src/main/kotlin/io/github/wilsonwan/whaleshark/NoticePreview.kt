package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import java.text.Normalizer

private const val PREVIEW = 1000
private const val LABEL = 30
private const val SHORT = 140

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

private fun String.startingWith(verb: String) =
    if (substringBefore(' ').equals(verb, ignoreCase = true)) this else "$verb $this"

/** One line of at most 140 characters. What follows [text], as " and 2 more", is never cut. */
private fun short(text: String, others: Long = 0): String {
    val more = if (others > 0) " and $others more" else ""
    return noticeText(hideKeys(text), SHORT - more.length) + more
}

/** What the server says will happen, unless it only says that a command wants to run. */
internal val RequestDetails.Approval.sentence
    get() = asks?.takeUnless {
        subject is ApprovalSubject.Command && it == PLAIN_COMMAND_WORDS
    }

private fun RequestDetails.Approval.wanted() =
    sentence?.let { short(it) }
        ?: when (val subject = subject) {
            is ApprovalSubject.Command -> short("$PLAIN_COMMAND_WORDS " + subject.command.trim())
            is ApprovalSubject.ToolCall ->
                short(if (subject.name in title) title else "$title (${subject.name})")
            is Tool.Edit -> {
                val deletes =
                    subject.changesOmitted == 0L &&
                        subject.changes.all { it.change == ChangeKind.DELETED }
                val paths = subject.changes.map { it.path }.distinct()
                short(
                    (if (deletes) "Delete: " else "Edit: ") + paths.first(),
                    paths.size - 1 + subject.changesOmitted,
                )
            }
        }

/** How the session's last turn ended, or null from a server that does not say. */
internal fun EntityData.Session.ending(words: String?) =
    line
        ?.takeIf { it.kind == SessionLineKind.ANSWER }
        ?.let { short(listOfNotNull(words, it.text).joinToString(": ")) }

internal fun EntityData.Session.asked() =
    line?.takeIf { it.kind == SessionLineKind.REQUEST }?.let { short(it.text) }

/** One line for each input, or the input as it came when one of them would break its line. */
private fun inputLines(input: String?): List<String> {
    if (input == null) return emptyList()
    val lines = namedInputs(input)?.map { "${it.name}: ${it.value}" }
    return if (lines == null || lines.any { line -> line.any(Char::isISOControl) }) listOf(input)
    else lines
}

private fun RequestDetails.Approval.preview(): NoticePreview {
    if (installsTools)
        return NoticePreview(wanted(), lines(listOfNotNull(asks, reason)), emptyList())
    val parts =
        listOfNotNull(asks) +
            when (val subject = subject) {
                is ApprovalSubject.Command -> listOf(subject.command)
                is ApprovalSubject.ToolCall ->
                    if (message != null) listOfNotNull(subject.input)
                    else listOf(subject.name) + inputLines(subject.input)
                is Tool.Edit ->
                    buildList {
                        val total = subject.changes.size + subject.changesOmitted
                        if (asks == null) add("Edit $total files")
                        for (change in subject.changes.take(5)) add(change.path)
                        if (total > 5 || subject.changesOmitted > 0) add("…")
                    }
            }
    val complete =
        more == null &&
            subject !is Tool.Edit &&
            parts.all { it.complete(PREVIEW) && hideKeys(it) == it } &&
            parts.sumOf { it.points() } + parts.size - 1 <= PREVIEW
    val reaches = choices.reaches()
    val choices = choices.inWords()
    val buttons = buildList {
        val allow = choices.first { it.allows }
        val label = allow.label
        val button = reaches?.first()?.button ?: label.startingWith("Allow")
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
            add(NoticeButton(NoticeAction.ALLOW, button, allow.id))
        val deny = choices.first { !it.allows }
        val refusing = noticeText(deny.label, LABEL).startingWith("Deny")
        add(NoticeButton(NoticeAction.DENY, refusing, deny.id))
    }
    return NoticePreview(wanted(), lines(parts.map(::hideKeys)), buttons)
}

internal fun RequestDetails.noticePreview(): NoticePreview =
    when (this) {
        is RequestDetails.Approval -> preview()
        is RequestDetails.Secret ->
            short("Needs a secret: $label").let { NoticePreview(it, it, emptyList()) }
        is RequestDetails.Trust ->
            NoticePreview(
                short("Trust this folder: $folder"),
                noticeText(hideKeys(folder), PREVIEW),
                emptyList(),
            )
        is RequestDetails.Questions -> {
            val first = questions.first()
            val others = questions.size - 1
            val suffix = if (others == 0) "" else "\nand $others more"
            val text = noticeText(hideKeys(first.text), PREVIEW - suffix.length) + suffix
            val buttons =
                if (questions.size == 1 && first.written && first.options.isEmpty())
                    listOf(NoticeButton(NoticeAction.REPLY, "Reply"))
                else emptyList()
            NoticePreview(short(first.text, others.toLong()), text, buttons)
        }
    }
