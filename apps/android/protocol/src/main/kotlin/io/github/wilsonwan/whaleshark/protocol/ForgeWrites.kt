package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

const val FORGE_FOOTER = "<sub>Sent from Whaleshark</sub>"

private fun forgeSpace(c: Char) = c == '\uFEFF' || c in '\t'..'\r' || Character.isSpaceChar(c)

fun String.forgeTrim() = trim(::forgeSpace)

fun forgeTitle(value: String) =
    value.codePointCount(0, value.length) in 1..256 &&
        value.none { it in "\u0000\r\n\u0085\u2028\u2029" } &&
        value.forgeTrim().isNotEmpty()

fun forgeCommentValid(value: String): Boolean {
    if (value.codePointCount(0, value.length) !in 1..ProtocolLimits.MAX_FORGE_COMMENT_LENGTH)
        return false
    var index = 0
    while (index < value.length) {
        val cp = value.codePointAt(index)
        if (cp in 0xd800..0xdfff || Character.isISOControl(cp) && value[index] !in "\t\r\n")
            return false
        index += Character.charCount(cp)
    }
    var end = value.length
    while (true) {
        while (end > 0 && forgeSpace(value[end - 1])) end--
        if (end == 0) return false
        val start = end - FORGE_FOOTER.length
        if (
            start < 0 ||
                !value.startsWith(FORGE_FOOTER, start) ||
                start > 0 && value[start - 1] !in "\r\n"
        )
            return true
        end = start
    }
}

sealed interface ForgeChange

data class CreatedIssue(
    val issue: ForgeIssue,
    val metadataFailed: String?,
    val parentFailed: String?,
) : ForgeChange

data class ChangedIssue(val issue: ForgeIssue) : ForgeChange

data class Posted(val comment: ForgeComment) : ForgeChange

data class ChangedLabels(val labels: List<ForgeLabel>) : ForgeChange

data class ChangedPeople(val assignees: List<ForgePerson>) : ForgeChange

data class ChangedMilestone(val milestone: ForgeMilestone?) : ForgeChange

data class ChangedChildren(val subIssues: ForgeProgress) : ForgeChange

data class AcceptedRun(val run: ForgeRun) : ForgeChange

object ForgeWrites {
    val createIssue =
        SessionMethod("forge.createIssue") { f ->
            CreatedIssue(
                readForgeIssue(f.fields("issue")),
                f.optional("metadataFailed") { _, _ -> f.text("metadataFailed", 1000) },
                f.optional("parentFailed") { _, _ -> f.text("parentFailed", 1000) },
            )
        }

    private fun changed(f: Fields) = ChangedIssue(readForgeIssue(f.fields("issue")))

    private fun children(f: Fields) = ChangedChildren(readForgeProgress(f.fields("subIssues")))

    private fun accepted(f: Fields) = AcceptedRun(readForgeRun(f.fields("run")))

    val editIssue = SessionMethod("forge.editIssue", ::changed)
    val setIssueState = SessionMethod("forge.setIssueState", ::changed)
    val addComment =
        SessionMethod("forge.addComment") { Posted(readForgeComment(it.fields("comment"))) }
    val setLabels =
        SessionMethod("forge.setLabels") {
            ChangedLabels(it.list("labels", max = 50, read = ::readForgeLabel))
        }
    val setAssignees =
        SessionMethod("forge.setAssignees") {
            ChangedPeople(it.list("assignees", max = 10, read = ::readForgePerson))
        }
    val setMilestone =
        SessionMethod("forge.setMilestone") { f ->
            ChangedMilestone(
                f.orNull("milestone") { _, _ -> readForgeMilestone(f.fields("milestone")) }
            )
        }
    val addSubIssue = SessionMethod("forge.addSubIssue", ::children)
    val removeSubIssue = SessionMethod("forge.removeSubIssue", ::children)
    val rerunRun = SessionMethod("forge.rerunRun", ::accepted)
    val approveRun = SessionMethod("forge.approveRun", ::accepted)
    val cancelRun = SessionMethod("forge.cancelRun", ::accepted)
    val methods: Set<SessionMethod<*>> =
        setOf(
            createIssue,
            editIssue,
            setIssueState,
            addComment,
            setLabels,
            setAssignees,
            setMilestone,
            addSubIssue,
            removeSubIssue,
            rerunRun,
            approveRun,
            cancelRun,
        ) + PullWrites.methods
}

private fun String.valid(max: Int, min: Int = 1) =
    codePointCount(0, length) in min..max && '\u0000' !in this

private fun String.loginValid() = valid(39) && none(Char::isISOControl)

fun validNames(names: List<String>, people: Boolean): Boolean =
    names.size <= (if (people) 10 else 50) &&
        names.all {
            if (people) it.loginValid() else it.valid(100) && it.forgeTrim().isNotEmpty()
        } &&
        names.distinctBy { it.lowercase() }.size == names.size

data class ForgeDestination(
    val project: String,
    val repository: ForgeRepository,
    val login: String,
) {
    val valid
        get() =
            project.valid(200) &&
                repository.forge == "github" &&
                repository.owner.valid(39) &&
                repository.name.valid(100) &&
                login.loginValid()

    internal fun <T : ForgeChange> call(
        method: SessionMethod<T>,
        number: Int? = null,
        fields: JsonObjectBuilder.() -> Unit,
    ) =
        SessionCall(
            method,
            buildJsonObject {
                require(valid)
                fileTarget(FileTarget.Project(project))
                put("login", login)
                putJsonObject("repository") {
                    put("forge", repository.forge)
                    put("owner", repository.owner)
                    put("name", repository.name)
                }
                if (number != null) {
                    require(number > 0)
                    put("number", number)
                }
                fields()
            },
        )

    private fun JsonObjectBuilder.names(values: List<String>, people: Boolean) {
        require(validNames(values, people))
        put(if (people) "assignees" else "labels", JsonArray(values.map(::JsonPrimitive)))
    }

    private fun JsonObjectBuilder.optionalNumber(key: String, value: Int?) {
        require(value == null || value > 0)
        put(key, JsonPrimitive(value))
    }

    fun create(
        title: String,
        body: String,
        labels: List<String>,
        assignees: List<String>,
        milestone: Int?,
        parent: Int?,
    ) =
        call(ForgeWrites.createIssue) {
            require(forgeTitle(title) && body.valid(65536, 0))
            put("title", title.forgeTrim())
            put("body", body)
            names(labels, false)
            names(assignees, true)
            optionalNumber("milestone", milestone)
            optionalNumber("parent", parent)
        }

    fun edit(number: Int, expectedUpdatedAt: Long, title: String?, body: String?) =
        call(ForgeWrites.editIssue, number) {
            require(expectedUpdatedAt in 0..MAX_SAFE_INTEGER && (title != null || body != null))
            put("expectedUpdatedAt", expectedUpdatedAt)
            title?.let {
                require(forgeTitle(it))
                put("title", it.forgeTrim())
            }
            body?.let {
                require(it.valid(65536, 0))
                put("body", it)
            }
        }

    fun state(
        number: Int,
        closed: Boolean,
        reason: String? = null,
        duplicateOf: Int? = null,
        comment: String? = null,
    ) =
        call(ForgeWrites.setIssueState, number) {
            require(
                reason == null || closed && reason in setOf("completed", "not-planned", "duplicate")
            )
            require((reason == "duplicate") == (duplicateOf != null))
            put("state", if (closed) "closed" else "open")
            reason?.let { put("reason", it) }
            duplicateOf?.let {
                require(it > 0 && it != number)
                put("duplicateOf", it)
            }
            comment?.let {
                require(forgeCommentValid(it))
                put("comment", it)
            }
        }

    fun comment(number: Int, body: String) =
        call(ForgeWrites.addComment, number) {
            require(forgeCommentValid(body))
            put("body", body)
        }

    fun labels(number: Int, values: List<String>, expectedUpdatedAt: Long? = null) =
        call(ForgeWrites.setLabels, number) {
            names(values, false)
            expectedUpdatedAt?.let { put("expectedUpdatedAt", it) }
        }

    fun assignees(number: Int, values: List<String>, expectedUpdatedAt: Long? = null) =
        call(ForgeWrites.setAssignees, number) {
            names(values, true)
            expectedUpdatedAt?.let { put("expectedUpdatedAt", it) }
        }

    fun milestone(number: Int, value: Int?, expectedUpdatedAt: Long? = null) =
        call(ForgeWrites.setMilestone, number) {
            optionalNumber("milestone", value)
            expectedUpdatedAt?.let { put("expectedUpdatedAt", it) }
        }

    fun child(number: Int, child: Int, remove: Boolean) =
        call(if (remove) ForgeWrites.removeSubIssue else ForgeWrites.addSubIssue, number) {
            require(child > 0 && child != number)
            put("child", child)
        }

    fun rerun(run: String, failedOnly: Boolean, pullRequest: Int? = null) =
        call(ForgeWrites.rerunRun) {
            require(forgeReadId(run))
            put("run", run)
            put("failedOnly", failedOnly)
            if (pullRequest != null) optionalNumber("pullRequest", pullRequest)
        }

    fun approveRun(run: String, headCommit: String) =
        call(ForgeWrites.approveRun) {
            require(forgeReadId(run))
            require(headCommit.matches(Regex("(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")))
            put("run", run)
            put("headCommit", headCommit)
        }

    fun cancel(run: String, attempt: Long) =
        call(ForgeWrites.cancelRun) {
            require(forgeReadId(run))
            put("run", run)
            require(attempt in 1..MAX_SAFE_INTEGER)
            put("expectedAttempt", attempt)
        }
}
