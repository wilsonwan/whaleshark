package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val ANSWER_ATTACHMENTS = "answer-attachments"
const val QUESTION_LIMITS = "question-limits"

enum class RequestOutcome {
    OPEN,
    ANSWERED,
    DISMISSED,
    CANCELLED,
}

data class McpDestination(val name: String, val scope: String, val variable: String)

sealed interface ApprovalSubject {
    data class Command(val command: String) : ApprovalSubject

    data class ToolCall(val name: String, val input: String?) : ApprovalSubject
}

/** The server takes what to do instead with a refusal. */
const val SAY_INSTEAD = "say-instead"

const val BACKGROUND_REQUESTS = "background-requests"

/** The server continues one session by itself after its usage limit. */
const val GO_ON = "go-on"

/** Every session goes on by itself after the server was stopped for an update. */
const val SESSIONS_GO_ON = "sessions-go-on"

/** What an approval asks about a command when the server cannot say safely what it does. */
const val PLAIN_COMMAND_WORDS = "Run this command?"

/** How far a yes reaches. */
enum class ChoiceReach {
    ONCE,
    TURN,
    SESSION,
    ALWAYS,
}

/** [words] is what the agent calls the choice, when that says more than its [reach]. */
data class ApprovalChoice(
    val id: String,
    val label: String,
    val allows: Boolean,
    val reach: ChoiceReach? = null,
    val words: String? = null,
)

enum class Installation {
    DEVICE_TOOLS
}

/** The mission that a yes writes to. */
data class MessageTarget(val mission: String, val title: String)

data class ChosenApproval(val label: String, val allows: Boolean)

data class QuestionOption(val label: String, val description: String?)

data class PiDialog(val method: String, val titleLength: Int, val placeholder: String?)

data class Question(
    val text: String,
    val header: String?,
    val options: List<QuestionOption>,
    val multiple: Boolean,
    val written: Boolean,
    val minItems: Long? = null,
    val maxItems: Long? = null,
    val piDialog: PiDialog? = null,
) {
    val title
        get() = piDialog?.let { text.take(it.titleLength) } ?: text

    val body
        get() = piDialog?.let { text.drop(it.titleLength + 1) }.orEmpty()
}

data class QuestionAnswer(
    val chosen: List<String>,
    val written: String?,
    val attachments: List<Attachment> = emptyList(),
)

sealed class RequestDetails(val kind: String) {
    data class Approval(
        val title: String,
        val reason: String?,
        val subject: ApprovalSubject,
        val choices: List<ApprovalChoice>,
        /** What will happen, as one question. Null from an older server. */
        val asks: String? = null,
        /** What a yes allows beyond the subject. Null when the server knows of nothing. */
        val more: String? = null,
        /** The one file a yes lets the agent read, and nothing more. */
        val reads: String? = null,
        /** A yes lets the agent change the files of [subject] as shown, and nothing more. */
        val edits: Boolean? = null,
        /** Every file of [reads] or [edits] is outside the session's folder. */
        val outside: Boolean? = null,
        /** What a yes installs, for which it accepts the terms of the maker. */
        val installs: Installation? = null,
        /** Then the input of [subject] is a message to that mission. */
        val message: MessageTarget? = null,
        val folderChoice: FolderChoice? = null,
    ) : RequestDetails("approval")

    data class Questions(val questions: List<Question>) : RequestDetails("question")

    data class Secret(
        val label: String,
        val reason: String?,
        val mcp: McpDestination? = null,
        val mcpSaveFailed: Boolean? = null,
    ) : RequestDetails("secret")

    data class Trust(val folder: String, val why: String?) : RequestDetails("trust")
}

private fun Fields.nullableText(key: String, max: Int) =
    orNull(key) { value, path -> readText(value, path, max) }

private fun readSubject(f: Fields): ApprovalSubject =
    when (f.string("kind")) {
        "command" -> ApprovalSubject.Command(f.string("command"))
        "edit" -> readEdit(f)
        "tool" ->
            ApprovalSubject.ToolCall(
                f.text("name", Limits.MAX_TOOL_NAME_LENGTH),
                f.orNull("input", ::readString),
            )
        else -> invalid(f.at("kind"), "unknown subject")
    }

/** Null also for one that cannot be read. The request then shows as that of any other tool. */
private fun Fields.messageTarget(): MessageTarget? =
    try {
        if ("message" !in json) null
        else
            fields("message").let {
                val mission = it.string("mission")
                val title = it.text("title", MissionLimits.TITLE)
                MessageTarget(mission, title).takeIf {
                    isMissionId(mission) && title.isNotBlank() && title.none(Char::isISOControl)
                }
            }
    } catch (_: JsonReadException) {
        null
    }

private fun readQuestion(f: Fields): Question {
    val options =
        f.list("options", max = Limits.MAX_OPTIONS) {
            QuestionOption(
                it.text("label", Limits.MAX_OPTION_LABEL_LENGTH),
                it.nullableText("description", Limits.MAX_OPTION_DESCRIPTION_LENGTH),
            )
        }
    if (options.distinctBy { it.label }.size != options.size)
        invalid(f.at("options"), "expected unique labels")
    val written = f.boolean("written")
    if (options.isEmpty() && !written) invalid(f.at("written"), "expected a written answer")
    val text = f.text("text", Limits.MAX_QUESTION_TEXT_LENGTH)
    val dialog =
        f.optional("piDialog") { _, path ->
            val d = f.fields("piDialog")
            val method = d.string("method")
            val length = d.count("titleLength")
            if (
                method !in setOf("confirm", "select", "input", "editor") ||
                    length !in 1L..text.length.toLong() ||
                    (length.toInt() != text.length && text[length.toInt()] != '\n')
            )
                invalid(path, "invalid Pi question")
            PiDialog(
                method,
                length.toInt(),
                d.optional("placeholder") { value, at ->
                    readText(value, at, Limits.MAX_QUESTION_TEXT_LENGTH)
                },
            )
        }
    return Question(
        text,
        f.nullableText("header", Limits.MAX_QUESTION_HEADER_LENGTH),
        options,
        f.boolean("multiple"),
        written,
        f.optional("minItems", ::readCount),
        f.optional("maxItems", ::readCount),
        dialog,
    )
}

private fun readDetails(f: Fields): RequestDetails =
    when (f.string("kind")) {
        "approval" -> {
            val choices =
                f.list("choices", Limits.MIN_CHOICES, Limits.MAX_CHOICES) {
                    ApprovalChoice(
                        it.text("id", Limits.MAX_CHOICE_ID_LENGTH),
                        it.text("label", Limits.MAX_CHOICE_LABEL_LENGTH),
                        it.boolean("allows"),
                        it.optional("reach") { value, _ ->
                            ChoiceReach.entries.find { reach ->
                                JsonPrimitive(reach.name.lowercase()) == value
                            }
                        },
                        it.optional("words") { value, path ->
                            readText(value, path, Limits.MAX_CHOICE_LABEL_LENGTH)
                        },
                    )
                }
            if (
                choices.distinctBy { it.id }.size != choices.size ||
                    choices.none { it.allows } ||
                    choices.all { it.allows }
            )
                invalid(f.at("choices"), "expected unique choices allowing and denying")
            RequestDetails.Approval(
                f.text("title", Limits.MAX_REQUEST_TITLE_LENGTH),
                f.nullableText("reason", Limits.MAX_REQUEST_REASON_LENGTH),
                readSubject(f.fields("subject")),
                choices,
                f.optional("asks") { value, path ->
                    readText(value, path, Limits.MAX_REQUEST_TITLE_LENGTH)
                },
                f.optional("more") { value, path ->
                    readText(value, path, Limits.MAX_REQUEST_TITLE_LENGTH)
                },
                f.optional("reads") { value, path ->
                    readText(value, path, Limits.MAX_PATH_LENGTH)
                },
                f.optional("edits", ::readBoolean),
                f.optional("outside", ::readBoolean),
                Installation.DEVICE_TOOLS.takeIf { f.textOrNull("installs") == "device-tools" },
                f.messageTarget(),
                f.optional("folderChoice") { value, path ->
                    val folder = readFolderChoice(Fields(readObject(value, path), path))
                    if (choices.any { it.id == folder.choice.id }) invalid(path, "duplicate choice")
                    folder
                },
            )
        }
        "question" ->
            RequestDetails.Questions(f.list("questions", 1, Limits.MAX_QUESTIONS, ::readQuestion))
        "secret" ->
            RequestDetails.Secret(
                f.text("label", Limits.MAX_SECRET_LABEL_LENGTH),
                f.nullableText("reason", Limits.MAX_SECRET_REASON_LENGTH),
                f.optional("mcp") { raw, path ->
                    val data = Fields(readObject(raw, path), path)
                    val name = data.text("name", 32)
                    val variable = data.text("variable", 128)
                    if (!validMcpName(name) || !validEnvName(variable))
                        invalid(path, "invalid MCP destination")
                    McpDestination(name, data.one("scope", "project", "all"), variable)
                },
                f.optional("mcpSaveFailed", ::readBoolean),
            )
        "trust" ->
            RequestDetails.Trust(
                f.text("folder", Limits.MAX_PATH_LENGTH),
                f.nullableText("why", Limits.MAX_REQUEST_REASON_LENGTH),
            )
        else -> invalid(f.at("kind"), "unknown request")
    }

internal fun readQuestionAnswer(f: Fields): QuestionAnswer {
    val chosen = f.array("chosen")
    if (chosen.size > Limits.MAX_OPTIONS) invalid(f.at("chosen"), "too many options")
    return QuestionAnswer(
        buildList(chosen.size) {
            chosen.forEach { add(readText(it, f.at("chosen"), Limits.MAX_OPTION_LABEL_LENGTH)) }
        },
        f.nullableText("written", Limits.MAX_WRITTEN_LENGTH),
        f.attachments(),
    )
}

private fun Fields.answeredBy(): AnsweredBy? {
    if ("answeredBy" !in json) return null
    return try {
        AnsweredBy(fields("answeredBy").text("session", Limits.MAX_ENTITY_ID_LENGTH))
    } catch (_: JsonReadException) {
        AnsweredBy(null)
    }
}

internal fun readRequestItem(f: Fields): ItemContent.Request {
    val id = f.string("request")
    if (!requestId.matches(id)) invalid(f.at("request"), "invalid request id")
    val details = readDetails(f.fields("details"))
    val outcome = f.enum<RequestOutcome>("outcome")
    if (details is RequestDetails.Secret) {
        if (
            f.json.keys !=
                setOf("id", "seq", "rev", "time", "kind", "request", "details", "outcome")
        )
            invalid(f.path, "unexpected secret request fields")
    } else if (outcome == RequestOutcome.DISMISSED && details !is RequestDetails.Questions)
        invalid(f.at("outcome"), "unexpected dismissal")
    val answered = outcome == RequestOutcome.ANSWERED
    f.presentIf("choice", answered && details is RequestDetails.Approval)
    f.presentIf("answers", answered && details is RequestDetails.Questions)
    f.presentIf("trusted", answered && details is RequestDetails.Trust)
    val choice =
        if (answered && details is RequestDetails.Approval)
            f.fields("choice").let {
                ChosenApproval(
                    it.text("label", Limits.MAX_CHOICE_LABEL_LENGTH),
                    it.boolean("allows"),
                )
            }
        else null
    val answers =
        if (answered && details is RequestDetails.Questions) {
            val count = details.questions.size
            f.list("answers", count, count, ::readQuestionAnswer)
        } else null
    val trusted = if (answered && details is RequestDetails.Trust) f.boolean("trusted") else null
    f.presentIf("instead", "instead" in f.json && choice?.allows == false)
    val instead =
        f.optional("instead") { value, path -> readText(value, path, Limits.MAX_WRITTEN_LENGTH) }
    val background = f.optional("background", ::readBoolean)
    val answeredBy =
        if (
            details is RequestDetails.Questions && (answered || outcome == RequestOutcome.DISMISSED)
        )
            f.answeredBy()
        else null
    return ItemContent.Request(
        id,
        details,
        outcome,
        choice,
        answers,
        trusted,
        instead,
        background,
        answeredBy,
    )
}

sealed interface Answer {
    /** [instead], beside a choice that denies, is what the agent should do. */
    data class Approval(val choice: String, val instead: String? = null) : Answer

    data class Questions(val answers: List<QuestionAnswer>) : Answer

    data object Dismiss : Answer

    data class Trust(val trusted: Boolean) : Answer
}

fun QuestionAnswer.fits(question: Question): Boolean {
    val count = chosen.size + if (written != null || attachments.isNotEmpty()) 1 else 0
    return count > 0 &&
        (question.minItems == null || count >= question.minItems) &&
        (question.maxItems == null || count <= question.maxItems) &&
        (attachments.isEmpty() ||
            question.written && validAttachments(attachments, legacyAttachments)) &&
        (written == null ||
            question.written &&
                written.codePointCount(0, written.length) in 1..Limits.MAX_WRITTEN_LENGTH) &&
        chosen.size <= question.options.size &&
        (question.multiple || chosen.size <= 1) &&
        chosen.distinct().size == chosen.size &&
        chosen.all { label -> question.options.any { it.label == label } }
}

fun Answer.matches(details: RequestDetails): Boolean =
    when (this) {
        is Answer.Approval ->
            details is RequestDetails.Approval &&
                (details.choices.any { it.id == choice && (instead == null || !it.allows) } ||
                    (instead == null && details.folderChoice?.choice?.id == choice)) &&
                (instead == null ||
                    instead.isNotBlank() &&
                        instead.codePointCount(0, instead.length) <= Limits.MAX_WRITTEN_LENGTH)
        is Answer.Questions ->
            details is RequestDetails.Questions &&
                answers.size == details.questions.size &&
                answers.indices.all { answers[it].fits(details.questions[it]) }
        Answer.Dismiss -> details is RequestDetails.Questions
        is Answer.Trust -> details is RequestDetails.Trust
    }

internal fun Answer.json(): JsonObject = buildJsonObject {
    when (val answer = this@json) {
        is Answer.Approval -> {
            put("kind", "approval")
            put("choice", answer.choice)
            answer.instead?.let { put("instead", it) }
        }
        is Answer.Trust -> {
            put("kind", "trust")
            put("trusted", answer.trusted)
        }
        Answer.Dismiss -> {
            put("kind", "question")
            put("answers", JsonNull)
        }
        is Answer.Questions -> {
            put("kind", "question")
            put(
                "answers",
                JsonArray(
                    answer.answers.map { entry ->
                        buildJsonObject {
                            put("chosen", JsonArray(entry.chosen.map(::JsonPrimitive)))
                            put("written", entry.written)
                            if (entry.attachments.isNotEmpty())
                                put(
                                    "attachments",
                                    JsonArray(entry.attachments.map { JsonPrimitive(it.id) }),
                                )
                        }
                    }
                ),
            )
        }
    }
}
