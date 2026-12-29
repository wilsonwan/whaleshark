package io.github.wilsonwan.whaleshark.protocol

private val valueOptions =
    setOf(
        "--branch",
        "--bundle-uri",
        "--config",
        "--depth",
        "--filter",
        "--jobs",
        "--object-storage-format",
        "--origin",
        "--ref-format",
        "--ref-storage-format",
        "--reference",
        "--reference-if-able",
        "--revision",
        "--separate-git-dir",
        "--server-option",
        "--shallow-exclude",
        "--shallow-since",
        "--template",
        "--upload-pack",
        "--upstream-remote-name",
    )
private const val SHORT_VALUE_OPTIONS = "bcjou"
private val prompts = setOf("$", "%", ">")

/** The words of the first command in a text, without their quotes. */
private fun commandWords(text: String): List<String> {
    val words = mutableListOf<String>()
    var word: StringBuilder? = null
    var quote: Char? = null
    for (sign in text) {
        when {
            sign == quote -> quote = null
            quote == null && sign in "\"'" -> {
                quote = sign
                word = word ?: StringBuilder()
            }
            quote == null && sign in ";&|" -> break
            quote == null && sign.isSpace() -> {
                word?.let { words += it.toString() }
                word = null
            }
            else -> word = (word ?: StringBuilder()).append(sign)
        }
    }
    word?.let { words += it.toString() }
    return words.filter { it != "\\" }
}

/** The words after `git clone` or `gh repo clone`, or null for another command. */
private fun cloneArguments(words: List<String>): List<String>? {
    fun named(at: Int, name: String) = words.getOrNull(at)?.lowercase() == name
    if (named(0, "gh")) return if (named(1, "repo") && named(2, "clone")) words.drop(3) else null
    if (!named(0, "git")) return null
    var at = 1
    while (words.getOrNull(at)?.startsWith('-') == true) at += if (named(at, "-c")) 2 else 1
    return if (named(at, "clone")) words.drop(at + 1) else null
}

private fun takesNextWord(option: String) =
    option in valueOptions ||
        !option.startsWith("--") &&
            option.length > 1 &&
            option.indexOfAny(SHORT_VALUE_OPTIONS.toCharArray()) == option.lastIndex

private fun firstArgument(words: List<String>): String? {
    var at = 0
    while (at < words.size) {
        val word = words[at]
        if (word == "--") return words.getOrNull(at + 1)
        if (!word.startsWith('-')) return word
        at += if (takesNextWord(word)) 2 else 1
    }
    return null
}

/** What a clone command names: its first argument. Any other text comes back trimmed. */
fun withoutCloneCommand(text: String): String {
    val words = commandWords(text)
    val command = cloneArguments(if (words.firstOrNull() in prompts) words.drop(1) else words)
    return command?.let(::firstArgument)?.trimmed()?.ifEmpty { null } ?: text.trimmed()
}
