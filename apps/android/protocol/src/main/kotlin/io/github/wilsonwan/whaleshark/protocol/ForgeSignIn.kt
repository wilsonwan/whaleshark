package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

const val GITHUB_SIGN_IN = "github-sign-in"

/** Asks the server to tell how far the download of GitHub's tool is. */
const val GITHUB_TOOL = "github-tool"
const val SIGN_IN_CHANGED = "forge.signInChanged"

/** What came of also giving Git the account. */
enum class GitSetUp(val wire: String) {
    SET_UP("set-up"),
    LEFT_ALONE("left-alone"),
    FAILED("failed"),
}

/** Every one but [GettingTool] and [Waiting] ends the sign-in. */
sealed interface SignInChange {
    /** The computer had no tool of GitHub, and downloads it. [percent] is from 0 to 100. */
    data class GettingTool(val percent: Int) : SignInChange

    /** [link] is an address on github.com itself, over HTTPS. */
    data class Waiting(val code: String, val link: String) : SignInChange

    data class SignedIn(val login: String, val git: GitSetUp) : SignInChange

    data class Failed(val message: String) : SignInChange

    data object Stopped : SignInChange

    data object TimedOut : SignInChange
}

data class SignInEvent(val run: String, val change: SignInChange)

private val oneTimeCode = Regex("[A-Z0-9]{4}-[A-Z0-9]{4}")
private val gitHubLink = Regex("https://github\\.com/[A-Za-z0-9_/-]*")

private val states =
    arrayOf("getting-tool", "waiting", "signed-in", "failed", "stopped", "timed-out")

fun readSignInEvent(data: JsonObject): SignInEvent {
    val f = Fields(data, "data")
    val change = f.fields("change")
    return SignInEvent(
        f.runId("run"),
        when (change.one("state", *states)) {
            "getting-tool" -> SignInChange.GettingTool(change.percent())
            "waiting" ->
                SignInChange.Waiting(
                    change.matching("code", oneTimeCode),
                    change.matching("link", gitHubLink),
                )
            "signed-in" -> {
                val git = change.one("git", *GitSetUp.entries.map { it.wire }.toTypedArray())
                SignInChange.SignedIn(
                    change.text("login", 39),
                    GitSetUp.entries.first { it.wire == git },
                )
            }
            "failed" -> SignInChange.Failed(change.text("message", 500))
            "stopped" -> SignInChange.Stopped
            else -> SignInChange.TimedOut
        },
    )
}

private fun Fields.percent(): Int {
    val percent = count("percent")
    if (percent > 100) invalid(at("percent"), "expected at most 100")
    return percent.toInt()
}

internal fun Fields.matching(key: String, form: Regex, max: Int = 300) =
    text(key, max).also { if (!form.matches(it)) invalid(at(key), "unexpected form") }

/** Starts GitHub's sign-in with a one-time code. [git] also gives Git the account. */
fun signInToGitHub(git: Boolean) =
    SessionCall(
        Forge.signIn,
        buildJsonObject {
            put("forge", "github")
            put("git", git)
        },
    )

fun stopGitHubSignIn(run: String) =
    SessionCall(Forge.signInStop, buildJsonObject { put("run", run) })
