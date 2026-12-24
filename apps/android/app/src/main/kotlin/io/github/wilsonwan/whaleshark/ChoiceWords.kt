package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*

private val allowEcho =
    Regex("(?:(?:allow|approve|accept|yes)(?: once)?|once)", RegexOption.IGNORE_CASE)
private val denyEcho = Regex("(?:deny|reject|decline|no)(?: once)?", RegexOption.IGNORE_CASE)

/** Older servers put "Allow — " or "Deny — " before words that say the same. */
internal fun withoutEcho(label: String, allows: Boolean): String {
    val prefix = if (allows) "Allow — " else "Deny — "
    val echo = if (allows) allowEcho else denyEcho
    if (!label.startsWith(prefix) || !echo.matches(label.removePrefix(prefix))) return label
    return if (allows) "Allow once" else "Deny"
}

/** These choices with what their buttons say, which is never made the same for two of them. */
internal fun List<ApprovalChoice>.inWords() = map { choice ->
    val label = withoutEcho(choice.label, choice.allows)
    val same = any { it !== choice && withoutEcho(it.label, it.allows) == label }
    if (same) choice else choice.copy(label = label)
}

private val plainTitles =
    setOf(
        "bash",
        "edit",
        "edit a file",
        "edit a notebook",
        "edit files",
        "run a command",
        "run a tool",
        "shell",
        "use a tool",
        "write",
        "write a file",
    )

private val editCount = Regex("edit \\d+ files")

/** What the agent called its request, unless the title or what is asked says it already. */
internal fun RequestDetails.Approval.agentWords(): String? {
    val words = title.trim()
    val plain = words.lowercase()
    val asked =
        when (val subject = subject) {
            is ApprovalSubject.Command -> subject.command.trim()
            is ApprovalSubject.ToolCall -> subject.name
            is Tool.Edit -> null
        }
    val said =
        asks == null ||
            words.isEmpty() ||
            words == asks ||
            words == asked ||
            plain in plainTitles ||
            editCount.matches(plain)
    return title.takeUnless { said }
}
