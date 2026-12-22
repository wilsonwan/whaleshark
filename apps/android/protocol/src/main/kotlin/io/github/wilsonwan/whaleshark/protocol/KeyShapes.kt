package io.github.wilsonwan.whaleshark.protocol

/** A kind of key a client recognises in pasted text. [prefix] starts every key of this shape. */
class KeyShape(val service: String, val prefix: String, body: String, val name: String) {
    internal val pattern = Regex(Regex.escape(prefix) + body)
}

/** The longest text [matchKey] looks at, once trimmed. */
const val MAX_KEY_LENGTH = 512

private const val LOOSE = "[A-Za-z0-9_-]{20,}"

private fun alphanumeric(count: String) = "[A-Za-z0-9]{$count}"

/** Checked in order: a shape whose prefix starts another's comes after it. */
val keyShapes =
    listOf(
        KeyShape("OpenRouter", "sk-or-", LOOSE, "OPENROUTER_API_KEY"),
        KeyShape("Anthropic", "sk-ant-", LOOSE, "ANTHROPIC_API_KEY"),
        KeyShape("OpenAI", "sk-proj-", LOOSE, "OPENAI_API_KEY"),
        KeyShape("OpenAI", "sk-", LOOSE, "OPENAI_API_KEY"),
        KeyShape("GitHub", "ghp_", alphanumeric("36"), "GITHUB_TOKEN"),
        KeyShape("GitHub", "gho_", alphanumeric("36"), "GITHUB_TOKEN"),
        KeyShape("GitHub", "github_pat_", "[A-Za-z0-9_]{22,}", "GITHUB_TOKEN"),
        KeyShape("GitLab", "glpat-", "[A-Za-z0-9_-]{20,}", "GITLAB_TOKEN"),
        KeyShape("AWS", "AKIA", "[A-Z0-9]{16}", "AWS_ACCESS_KEY_ID"),
        KeyShape("Google", "AIza", "[A-Za-z0-9_-]{35}", "GOOGLE_API_KEY"),
        KeyShape("Slack", "xoxb-", "[A-Za-z0-9-]{10,}", "SLACK_BOT_TOKEN"),
        KeyShape("Slack", "xoxp-", "[A-Za-z0-9-]{10,}", "SLACK_USER_TOKEN"),
        KeyShape("Stripe", "sk_live_", alphanumeric("16,"), "STRIPE_SECRET_KEY"),
        KeyShape("Stripe", "rk_live_", alphanumeric("16,"), "STRIPE_RESTRICTED_KEY"),
        KeyShape("Hugging Face", "hf_", alphanumeric("30,"), "HF_TOKEN"),
        KeyShape("npm", "npm_", alphanumeric("36"), "NPM_TOKEN"),
        KeyShape("Groq", "gsk_", alphanumeric("20,"), "GROQ_API_KEY"),
        KeyShape("xAI", "xai-", alphanumeric("20,"), "XAI_API_KEY"),
    )

/** [key] is the trimmed text. */
class KeyMatch(val key: String, val shape: KeyShape) {
    /** The key's prefix, eight dots and its last four characters, whatever its length. */
    val masked
        get() = shape.prefix + "••••••••" + key.takeLast(4)

    override fun toString() = "KeyMatch($masked)"
}

/** The first shape the trimmed text matches whole, or null. */
fun matchKey(text: String): KeyMatch? {
    val key = text.trimmed()
    if (key.length > MAX_KEY_LENGTH) return null
    val shape = keyShapes.firstOrNull { it.pattern.matches(key) } ?: return null
    return KeyMatch(key, shape)
}

private val keyWord = Regex("[A-Za-z0-9_-]+")

/** The [text] with the mask in place of each key in it, wherever the key stands. */
fun hideKeys(text: String) =
    keyWord.replace(text) { word -> matchKey(word.value)?.masked ?: word.value }
