package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

enum class RequestOutcome {
    OPEN,
    ANSWERED,
    DISMISSED,
    CANCELLED,
}

sealed interface ApprovalSubject {
    data class Command(val command: String) : ApprovalSubject

    data class ToolCall(val name: String, val input: String?) : ApprovalSubject
}

data class ApprovalChoice(val id: String, val label: String, val allows: Boolean)

data class ChosenApproval(val label: String, val allows: Boolean)

data class QuestionOption(val label: String, val description: String?)

data class Question(
    val text: String,
    val header: String?,
    val options: List<QuestionOption>,
    val multiple: Boolean,
    val written: Boolean,
)

data class QuestionAnswer(val chosen: List<String>, val written: String?)

sealed class RequestDetails(val kind: String) {
    data class Approval(
        val title: String,
        val reason: String?,
        val subject: ApprovalSubject,
        val choices: List<ApprovalChoice>,
    ) : RequestDetails("approval")

    data class Questions(val questions: List<Question>) : RequestDetails("question")

    data class Secret(val label: String, val reason: String?) : RequestDetails("secret")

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
    return Question(
        f.text("text", Limits.MAX_QUESTION_TEXT_LENGTH),
        f.nullableText("header", Limits.MAX_QUESTION_HEADER_LENGTH),
        options,
        f.boolean("multiple"),
        written,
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
            )
        }
        "question" ->
            RequestDetails.Questions(f.list("questions", 1, Limits.MAX_QUESTIONS, ::readQuestion))
        "secret" ->
            RequestDetails.Secret(
                f.text("label", Limits.MAX_SECRET_LABEL_LENGTH),
                f.nullableText("reason", Limits.MAX_SECRET_REASON_LENGTH),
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
    )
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
    return ItemContent.Request(id, details, outcome, choice, answers, trusted)
}

sealed interface Answer {
    data class Approval(val choice: String) : Answer

    data class Questions(val answers: List<QuestionAnswer>) : Answer

    data object Dismiss : Answer

    data class Trust(val trusted: Boolean) : Answer
}

private fun QuestionAnswer.fits(question: Question): Boolean =
    (chosen.isNotEmpty() || written != null) &&
        (written == null ||
            question.written &&
                written.codePointCount(0, written.length) in 1..Limits.MAX_WRITTEN_LENGTH) &&
        chosen.size <= question.options.size &&
        (question.multiple || chosen.size <= 1) &&
        chosen.distinct().size == chosen.size &&
        chosen.all { label -> question.options.any { it.label == label } }

fun Answer.matches(details: RequestDetails): Boolean =
    when (this) {
        is Answer.Approval ->
            details is RequestDetails.Approval && details.choices.any { it.id == choice }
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
                        }
                    }
                ),
            )
        }
    }
}
