package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

enum class PermissionMode(val wire: String) {
    ASK("ask"),
    ACCEPT_EDITS("accept-edits"),
    AUTO("auto"),
    FULL_ACCESS("full-access"),
}

/** How old a kept model list may be: about a minute, or not kept at all. */
enum class ModelsRefresh(val wire: String) {
    RECENT("recent"),
    NOW("now"),
}

enum class ModeEnforcer(val wire: String) {
    AGENT("agent"),
    APP("app"),
}

enum class AgentState(val wire: String) {
    READY("ready"),
    MISSING("missing"),
    OUTDATED("outdated"),
    SIGNED_OUT("signed-out"),
    UNKNOWN("unknown"),
}

data class OfferedMode(val mode: PermissionMode, val enforcedBy: ModeEnforcer)

data class AgentRelease(val latestVersion: String?, val checkedAt: Long, val newer: Boolean)

data class Agent(
    val id: String,
    val name: String,
    val state: AgentState,
    val version: String?,
    val message: String?,
    val permissionModes: List<OfferedMode>,
    val steer: Boolean,
    val models: Boolean = false,
    val contextUsage: Boolean = false,
    val compact: Boolean = false,
    val images: Boolean = false,
    val files: Boolean = false,
    val commands: Boolean = false,
    val setup: AgentSetup? = null,
    val canWriteTitles: Boolean = false,
    /** Whether it is given Whaleshark's tools, or null when an older server does not say. */
    val tools: Boolean? = null,
    /** Only with [AgentState.READY]: the server cannot learn whether anyone is signed in. */
    val signInUnknown: Boolean = false,
    /** Whether one of its running subagents can be stopped alone. */
    val stopSubagent: Boolean = false,
    /** Whether it can use the computer's MCP servers, or null when an older server does not say. */
    val mcpServers: Boolean? = null,
    /** Whether a session of it can have a side chat. */
    val sideChat: Boolean = false,
    val acp: AcpDetails? = null,
    /** The name without the person's choice, only where [name] is their own. */
    val usualName: String? = null,
    val release: AgentRelease? = null,
)

class ListedAgents(private val offered: List<Agent>, val removed: Map<String, String>) :
    AbstractList<Agent>() {
    override val size
        get() = offered.size

    override fun get(index: Int) = offered[index]
}

data class StartedSession(val id: String, val data: EntityData.Session)

private fun readMode(f: Fields): OfferedMode? {
    val id = f.text("mode", Limits.MAX_MODE_ID_LENGTH)
    val by = f.text("enforcedBy", Limits.MAX_MODE_ID_LENGTH)
    return OfferedMode(
        PermissionMode.entries.find { it.wire == id } ?: return null,
        ModeEnforcer.entries.find { it.wire == by } ?: return null,
    )
}

private fun readAgent(f: Fields): Agent {
    fun text(key: String): String {
        val value = f.string(key)
        if (value.codePointCount(0, value.length) > Limits.MAX_AGENT_TEXT_LENGTH)
            invalid(f.at(key), "agent text too long")
        return value
    }
    val id = f.text("id", Limits.MAX_AGENT_ID_LENGTH)
    if (!agentId.matches(id)) invalid(f.at("id"), "invalid agent id")
    val state = f.string("state")
    val modes =
        if ("permissionModes" in f.json)
            f.list("permissionModes", max = Limits.MAX_OFFERED_MODES, read = ::readMode)
                .filterNotNull()
        else emptyList()
    val caps = if ("capabilities" in f.json) f.fields("capabilities") else null
    fun offers(key: String) = caps != null && key in caps.json && caps.boolean(key)
    return Agent(
        id,
        text("name"),
        AgentState.entries.find { it.wire == state } ?: AgentState.UNKNOWN,
        f.orNull("version") { _, _ -> text("version") },
        f.orNull("message") { _, _ -> text("message") },
        modes,
        offers("steer"),
        offers("models"),
        offers("contextUsage"),
        offers("compact"),
        offers("images"),
        offers("files"),
        offers("commands"),
        f.optional("setup", ::readAgentSetup),
        f.json["canWriteTitles"] == JsonPrimitive(true),
        f.optional("tools") { _, _ -> f.boolean("tools") },
        state == AgentState.READY.wire && f.json["signInUnknown"] == JsonPrimitive(true),
        offers("stopSubagent"),
        caps?.optional("relayedServers", ::readBoolean),
        offers("sideChat"),
        f.optional("acp", ::readAcp),
        f.optional("usualName") { _, _ -> text("usualName") },
        f.optional("release") { _, _ ->
            val release = f.fields("release")
            AgentRelease(
                release.orNull("latestVersion") { _, _ ->
                    release.text("latestVersion", Limits.MAX_AGENT_TEXT_LENGTH)
                },
                release.count("checkedAt"),
                release.boolean("newer"),
            )
        },
    )
}

class SessionMethod<T> internal constructor(val name: String, private val read: (Fields) -> T) {
    fun result(json: JsonObject): T = read(Fields(json, "result"))
}

object SessionMethods {
    val dictationSubscribe = SessionMethod("dictation.subscribe", ::readDictationState)
    val dictationRecommend = SessionMethod("dictation.recommend", ::readRecommendedModel)
    val dictationBegin = SessionMethod("dictation.begin", ::readDictationBegin)
    val dictationAudio = SessionMethod("dictation.audio") { Unit }
    val dictationSkipCleanUp = SessionMethod("dictation.skipCleanUp") { Unit }
    val dictationFinish = SessionMethod("dictation.finish") { Unit }
    val dictationCancel = SessionMethod("dictation.cancel") { Unit }
    val dictationDownload = SessionMethod("dictation.download") { Unit }
    val dictationCancelDownload = SessionMethod("dictation.cancelDownload") { Unit }
    val dictationDeleteModel = SessionMethod("dictation.deleteModel") { Unit }
    val dictationWordList = SessionMethod("dictation.wordList", ::readWordList)
    val dictationAddTerm = SessionMethod("dictation.addTerm", ::readWordListTerm)
    val dictationUpdateTerm = SessionMethod("dictation.updateTerm", ::readWordListTerm)
    val dictationRemoveTerm = SessionMethod("dictation.removeTerm") { Unit }
    val dictationUnload = SessionMethod("dictation.unload") { Unit }
    val dictationConfigure = SessionMethod("dictation.configure") { Unit }
    val dictationSetKey = SessionMethod("dictation.setKey") { Unit }
    val dictationConsent = SessionMethod("dictation.consent") { Unit }
    val readAloudSubscribe = SessionMethod("readAloud.subscribe", ::readReadAloudState)
    val readAloudDownload = SessionMethod("readAloud.download") { Unit }
    val readAloudCancelDownload = SessionMethod("readAloud.cancelDownload") { Unit }
    val readAloudDeleteModel = SessionMethod("readAloud.deleteModel") { Unit }
    val readAloudConfigure = SessionMethod("readAloud.configure") { Unit }
    val readAloudSetKey = SessionMethod("readAloud.setKey") { Unit }
    val readAloudRemoveKey = SessionMethod("readAloud.removeKey") { Unit }
    val readAloudConsent = SessionMethod("readAloud.consent") { Unit }
    val readAloudCloudModels = SessionMethod("readAloud.cloudModels", ::readCloudModels)
    val readAloudCloudVoices = SessionMethod("readAloud.cloudVoices", ::readCloudVoices)
    val readAloudStart = SessionMethod("readAloud.start", ::readStartedReading)
    val readAloudNext = SessionMethod("readAloud.next", ::readReadPiece)
    val readAloudStop = SessionMethod("readAloud.stop") { Unit }
    val notifications = SessionMethod("notifications.subscribe", ::readStanding)
    val acpOffers = SessionMethod("agents.acpOffers", ::readAcpOffers)
    val agentSecret = SessionMethod("agents.setSecret") { Unit }
    val acp = SessionMethod("agents.acp", ::readAcpResult)
    val setupStart = SessionMethod("agents.setupStart") { readSetupRun(it.fields("run")) }
    val setupProviders = SessionMethod("agents.setupProviders", ::readSetupProviders)
    val setupInput = SessionMethod("agents.setupInput") { Unit }
    val setupStop = SessionMethod("agents.setupStop") { Unit }
    val setupRuns = SessionMethod("agents.setupRuns", ::readSetupRuns)
    val schedule = SessionMethod("schedules.get") { readSchedule(it.fields("schedule")) }
    val createSchedule = SessionMethod("schedules.create") { readSchedule(it.fields("schedule")) }
    val updateSchedule = SessionMethod("schedules.update") { readSchedule(it.fields("schedule")) }
    val deleteSchedule = SessionMethod("schedules.delete") { Unit }
    val runSchedule = SessionMethod("schedules.runNow") { readScheduleRun(it.fields("run")) }
    val scheduleRuns = SessionMethod("schedules.runs", ::readScheduleRuns)
    val folders = SessionMethod("folders.list", ::readFolders)
    val addProject = SessionMethod("projects.add", ::readAddedProject)
    val createProject = SessionMethod("projects.create", ::readAddedProject)
    val freeFolderName = SessionMethod("projects.freeName", ::readFreeName)
    val cloneProject = SessionMethod("projects.clone") { it.runId("clone") }
    val bringProject = SessionMethod("projects.bring", ::readBrought)
    val setProjectApart = SessionMethod("projects.setApart") { Unit }
    val reviewRepositoryCommand = SessionMethod("projects.reviewRepositoryCommand") { Unit }
    val setProjectChoices = SessionMethod("projects.setChoices") { Unit }
    val setWorktreeSettings = SessionMethod("projects.setWorktreeSettings") { Unit }
    val clones = SessionMethod("clones.subscribe", ::readClones)
    val cancelClone = SessionMethod("clones.cancel") { Unit }
    val projectRepositories = SessionMethod("projects.repositories", ::readProjectRepositories)
    val projectPlaces = SessionMethod("projects.places", ::readProjectPlaces)
    val moveToFolder =
        SessionMethod("sessions.moveToFolder") {
            it.text("project", Limits.MAX_ENTITY_ID_LENGTH)
        }
    val continueWithoutFolder =
        SessionMethod("sessions.continueWithoutFolder") {
            it.text("project", Limits.MAX_ENTITY_ID_LENGTH)
        }
    val projectMissing = SessionMethod("projects.missing") { it.boolean("missing") }
    val relocateProject =
        SessionMethod("projects.relocate") {
            Relocation(
                it.string("warning"),
                it.string("confirm"),
                it.list("missing") { row -> row.string("folder") },
            )
        }
    val projectToTrust = SessionMethod("projects.toTrust") { it.boolean("holds") }
    val setProjectArchived = SessionMethod("projects.setArchived", ::readProjectResult)
    val renameProject = SessionMethod("projects.rename", ::readProjectResult)
    val titleApiState =
        SessionMethod("titleApi.state") {
            TitleApiState(it.boolean("keySet"), it.boolean("canWriteTitles"))
        }
    val setTitleKey = SessionMethod("titleApi.setKey") { Unit }
    val removeTitleKey = SessionMethod("titleApi.removeKey") { Unit }
    val checkTitleApi =
        SessionMethod("titleApi.check") { fields ->
            fields.array("models").mapIndexed { index, id -> readText(id, "models[$index]", 256) }
        }
    val checkWindowsShells = SessionMethod("settings.checkWindowsShells") { Unit }
    val updateSettings = SessionMethod("settings.update") { Unit }
    val followSettings = SessionMethod("settings.follow") { Unit }
    val setTrust = SessionMethod("projects.setTrust") { Unit }
    val getLaunch = SessionMethod("agents.getLaunch", ::readLaunch)
    val setLaunch = SessionMethod("agents.setLaunch", ::readLaunch)
    val setAgentSecret = SessionMethod("agents.setSecret") { Unit }
    val setProjectVariables = SessionMethod("projects.setVariables") { Unit }
    val setProjectSecret = SessionMethod("projects.setSecret") { Unit }
    val projectIcon = SessionMethod("projects.icon", ::readProjectIcon)
    val projectIcons = SessionMethod("projects.icons", ::readIconChoices)
    val projectRemoval = SessionMethod("projects.removal", ::readProjectRemoval)
    val removeProject = SessionMethod("projects.remove", ::readKeptWorktrees)
    val pages =
        SessionMethod("pages.list") {
            it.list("pages", max = Limits.MAX_PAGES_PER_SESSION, read = ::readPageRecord)
        }
    val page = SessionMethod("pages.read", ::readPageResult)
    val restorePage = SessionMethod("pages.restore") { readPageRecord(it.fields("page")) }
    val agents =
        SessionMethod("agents.list") {
            ListedAgents(
                it.list("agents", max = Limits.MAX_AGENTS, read = ::readAgent),
                it.optional("removed") { value, path ->
                        readObject(value, path).mapValues { (id, name) ->
                            if (id.length > Limits.MAX_AGENT_ID_LENGTH || !agentId.matches(id))
                                invalid(path, "invalid agent id")
                            readText(name, path, 128)
                        }
                    }
                    .orEmpty(),
            )
        }
    val commands = SessionMethod("sessions.commands", ::readCommands)
    val skills = SessionMethod("skills.list", ::readSkills)
    val skillText = SessionMethod("skills.read", ::readSkillText)
    val listFiles = SessionMethod("files.list", ::readFileListing)
    val readLinkedFile = SessionMethod("files.readLinked", ::readFilePage)
    val readFile = SessionMethod("files.read", ::readFilePage)
    val searchFiles = SessionMethod("files.search", ::readFileSearch)
    val findFiles = SessionMethod("files.find", ::readFoundFiles)
    val locateFiles = SessionMethod("files.locate", ::readLocatedFiles)
    val copilotAgents = SessionMethod("copilot.agents", ::readCopilotAgents)
    val models = SessionMethod("agents.models", ::readModels)
    val setModel = SessionMethod("sessions.setModel") { Unit }
    val compact = SessionMethod("sessions.compact") { Unit }
    val switchAgent = SessionMethod("sessions.switchAgent") { Unit }
    val restartAgent = SessionMethod("sessions.restartAgent") { Unit }
    val gitInit = SessionMethod("git.init") { Unit }
    val gitStatus = SessionMethod("git.status", ::readGitStatus)
    val gitTurnChanges = SessionMethod("git.turnChanges", ::readTurnChanges)
    val gitTurnDiff = SessionMethod("git.turnDiff", ::readGitDiff)
    val gitDiff = SessionMethod("git.diff", ::readGitDiff)
    val gitCommits = SessionMethod("git.commits", ::readBranchCommits)
    val gitBaseFiles = SessionMethod("git.baseFiles", ::readBranchChanges)
    val readImage = SessionMethod("images.read", ::readImagePage)
    val readMedia = SessionMethod("media.read", ::readMediaPage)
    val listPorts = SessionMethod("ports.list", ::readPorts)
    val stopPort = SessionMethod("ports.stop") { Unit }
    val usageReport = SessionMethod("usage.report", ::readUsageReport)
    val spendReset = SessionMethod("usage.spendReset", ::readAgentLimits)
    val customLimits = SessionMethod("usage.customLimits", ::readCustomLimits)
    val usageLimits = SessionMethod("usage.limits", ::readUsageLimits)
    val usageSources = SessionMethod("usage.sources", ::readUsageSources)
    val computerProcesses = SessionMethod("computer.processes", ::readComputerProcesses)
    val stopProcess = SessionMethod("computer.stopProcess") { Unit }
    val computerUse = SessionMethod("computer.use", ::readComputerUse)
    val recordReport = SessionMethod("record.report", ::readDiagnosticsReport)
    val recordExport = SessionMethod("record.export", ::readExportedRecord)
    val addFavorite = SessionMethod("favorites.add") { Unit }
    val removeFavorite = SessionMethod("favorites.remove") { Unit }
    val cli = SessionMethod("sessions.cli", ::readCli)
    val continueCli =
        SessionMethod("sessions.continueCli") { it.text("session", Limits.MAX_ENTITY_ID_LENGTH) }
    val startComparison = SessionMethod("sessions.startComparison", ::readComparisonResult)
    val start =
        SessionMethod("sessions.start") {
            val session = it.fields("session")
            StartedSession(
                session.text("id", Limits.MAX_ENTITY_ID_LENGTH),
                readSession(session.fields("data")),
            )
        }
    val prepareWorktree = SessionMethod("worktrees.prepare") { it.boolean("accepted") }
    val releaseWorktree = SessionMethod("worktrees.release") { Unit }
    val bases = SessionMethod("worktrees.bases", ::readBases)
    val worktreeSetup = SessionMethod("sessions.worktreeSetup", ::readWorktreeSetup)
    val cancelWorktreeSetup = SessionMethod("sessions.cancelWorktreeSetup", ::readWorktreeSetup)
    val setupAfterCleanup = SessionMethod("sessions.setupAfterCleanup", ::readWorktreeSetup)
    val retryWorktreeSetup = SessionMethod("sessions.retryWorktreeSetup", ::readWorktreeSetup)
    val worktreeFolder =
        SessionMethod("sessions.worktree") { it.text("sessionFolder", Limits.MAX_PATH_LENGTH) }
    val upload = SessionMethod("attachments.upload") { readAttachment(it.fields("attachment")) }
    val sendWithSecrets = SessionMethod("sessions.sendWithSecrets") { Unit }
    val retiredSecrets =
        SessionMethod("projects.retiredSecrets") {
            it.list("entries") { row -> RetiredSecret(row.string("id"), row.string("name")) }
        }
    val restoreSecret = SessionMethod("projects.restoreSecret") { Unit }
    val send = SessionMethod("sessions.send") { Unit }
    val queue = SessionMethod("sessions.queue") { it.list("entries", read = ::readQueueEntry) }
    val unqueue = SessionMethod("sessions.unqueue") { Unit }
    val editQueued = SessionMethod("sessions.editQueued") { Unit }
    val moveQueued = SessionMethod("sessions.moveQueued") { Unit }
    val sendQueued = SessionMethod("sessions.sendQueued") { Unit }
    val restoreQueued = SessionMethod("sessions.restoreQueued") { Unit }
    val suggestName =
        SessionMethod("sessions.suggestName") { it.text("title", Limits.MAX_TITLE_LENGTH) }
    val rename = SessionMethod("sessions.rename") { Unit }
    val unsent = SessionMethod("sessions.unsent") { Unit }
    val setAutoArchive = SessionMethod("sessions.setAutoArchive") { Unit }
    val previewArchive = SessionMethod("sessions.previewArchive") { it.count("count") }
    val pin = SessionMethod("sessions.pin") { Unit }
    val keep = SessionMethod("sessions.keep") { Unit }
    val privateFiles =
        SessionMethod("sessions.privateFiles") {
            DeletionCheck(
                if ("folder" !in it.json) null
                else
                    with(it.fields("folder")) {
                        PrivateFiles(
                            text("path", Limits.MAX_PATH_LENGTH),
                            if ("bytes" in json) count("bytes") else null,
                            boolean("shared"),
                        )
                    },
                if ("worktree" in it.json) readDeletedWorktree(it.fields("worktree")) else null,
            )
        }
    val delete =
        SessionMethod("sessions.delete") {
            DeleteResult(
                if ("keptPath" in it.json) it.text("keptPath", Limits.MAX_PATH_LENGTH) else null,
                if ("keptWorktree" !in it.json) null
                else
                    with(it.fields("keptWorktree")) {
                        LeftWorktree(text("folder", Limits.MAX_PATH_LENGTH), keptReason())
                    },
            )
        }
    val archive = SessionMethod("sessions.archive") { Unit }
    val archived = SessionMethod("sessions.archived", ::readArchived)
    val get = SessionMethod("sessions.get", ::readSessions)
    val search = SessionMethod("sessions.search", ::readFoundPlaces)
    val snooze = SessionMethod("sessions.snooze") { Unit }
    val goOn = SessionMethod("sessions.goOn") { Unit }
    val markRead = SessionMethod("sessions.markRead") { Unit }
    val markUnread = SessionMethod("sessions.markUnread") { Unit }
    val stop = SessionMethod("sessions.stop") { Unit }
    val stopSubagent = SessionMethod("sessions.stopSubagent") { Unit }
    val stopBackground = SessionMethod("sessions.stopBackground") { Unit }
    val setMode = SessionMethod("sessions.setMode") { Unit }
    val answer = SessionMethod("sessions.answer") { Unit }
    val findTimeline = SessionMethod("timeline.find", ::readTimelineFind)
    val fetch =
        SessionMethod("timeline.fetch") {
            TimelinePage(it.list("items", read = ::readItem), it.boolean("older"))
        }
    val subscribe =
        SessionMethod("timeline.subscribe") {
            TimelineSubscription(
                it.text("epoch", Limits.MAX_EPOCH_LENGTH),
                it.count("seq"),
                it.boolean("reset"),
                it.list("items", read = ::readItem),
                it.boolean("older"),
            )
        }
    val unsubscribe = SessionMethod("timeline.unsubscribe") { Unit }

    internal val readers =
        listOf(
                AppRecord.add,
                SavedSettings.subscribe,
                SavedSettings.put,
                checkWindowsShells,
                followSettings,
                PullWatching.get,
                PullWatching.watch,
                PullPublishing.generate,
                PullPublishing.publish,
                TerminalMethods.list,
                TerminalMethods.create,
                TerminalMethods.attach,
                TerminalMethods.detach,
                TerminalMethods.input,
                TerminalMethods.read,
                TerminalMethods.resize,
                TerminalMethods.close,
                DeviceMethods.conditions,
                DeviceMethods.setCondition,
                DeviceMethods.helperStatus,
                DeviceMethods.setHelpers,
                DeviceMethods.list,
                DeviceMethods.unwatch,
                DeviceMethods.attach,
                DeviceMethods.control,
                DeviceMethods.detach,
                DeviceMethods.giveBack,
                BuildMethods.open,
                BuildMethods.read,
                ProofMethods.video,
                DeviceMethods.start,
                DeviceMethods.stop,
                DeviceMethods.create,
                DeviceMethods.change,
                DeviceMethods.delete,
                DeviceMethods.setAtOnce,
                DeviceMethods.pair,
                DeviceMethods.connect,
                DeviceSetupMethods.moreVersions,
                DeviceSetupMethods.offer,
                DeviceSetupMethods.install,
                DeviceSetupMethods.cancel,
                PullWrites.lineComment,
                PullWrites.reply,
                PullWrites.review,
                PullWrites.resolveThread,
                PullWrites.editPullRequest,
                PullWrites.requestReviews,
                PullWrites.revertPullRequest,
                PullWrites.setDraft,
                PullWrites.updateBranch,
                PullWrites.previewStackMerge,
                PullWrites.mergeStack,
                PullWrites.merge,
                PullWrites.setAutoMerge,
                PullWrites.setPullRequestState,
                ForgeWrites.createIssue,
                ForgeWrites.editIssue,
                ForgeWrites.setIssueState,
                ForgeWrites.addComment,
                ForgeWrites.setLabels,
                ForgeWrites.setAssignees,
                ForgeWrites.setMilestone,
                ForgeWrites.addSubIssue,
                ForgeWrites.removeSubIssue,
                ForgeWrites.rerunRun,
                ForgeWrites.approveRun,
                ForgeWrites.cancelRun,
                Forge.account,
                Forge.issues,
                Forge.pullRequests,
                Forge.runs,
                Forge.issue,
                Forge.comments,
                Forge.comment,
                Forge.choices,
                Forge.pullRequest,
                Forge.changedFiles,
                Forge.fileDiff,
                Forge.run,
                Forge.log,
                Forge.logSearch,
                Forge.startText,
                Forge.signIn,
                Forge.signInStop,
                Forge.repositories,
                Forge.repository,
                dictationSubscribe,
                dictationRecommend,
                dictationBegin,
                dictationAudio,
                dictationSkipCleanUp,
                dictationFinish,
                dictationCancel,
                dictationDownload,
                dictationCancelDownload,
                dictationDeleteModel,
                dictationWordList,
                dictationAddTerm,
                dictationUpdateTerm,
                dictationRemoveTerm,
                dictationConfigure,
                dictationUnload,
                dictationSetKey,
                dictationConsent,
                readAloudSubscribe,
                readAloudDownload,
                readAloudCancelDownload,
                readAloudDeleteModel,
                readAloudConfigure,
                readAloudSetKey,
                readAloudRemoveKey,
                readAloudConsent,
                readAloudCloudModels,
                readAloudCloudVoices,
                readAloudStart,
                readAloudNext,
                readAloudStop,
                Phones.arrived,
                Phones.introduce,
                Phones.subscribe,
                Phones.remove,
                Phones.signOutOthers,
                notifications,
                schedule,
                createSchedule,
                updateSchedule,
                deleteSchedule,
                runSchedule,
                scheduleRuns,
                folders,
                addProject,
                createProject,
                freeFolderName,
                cloneProject,
                bringProject,
                setProjectApart,
                setProjectChoices,
                reviewRepositoryCommand,
                setWorktreeSettings,
                clones,
                cancelClone,
                projectRepositories,
                projectPlaces,
                projectToTrust,
                moveToFolder,
                continueWithoutFolder,
                projectMissing,
                relocateProject,
                renameProject,
                setProjectArchived,
                setTrust,
                getLaunch,
                setLaunch,
                setAgentSecret,
                setProjectVariables,
                setProjectSecret,
                retiredSecrets,
                restoreSecret,
                updateSettings,
                titleApiState,
                setTitleKey,
                removeTitleKey,
                checkTitleApi,
                *McpMethods.all.toTypedArray(),
                projectIcon,
                projectIcons,
                projectRemoval,
                removeProject,
                pages,
                page,
                restorePage,
                agents,
                copilotAgents,
                setupStart,
                acp,
                setupProviders,
                setupInput,
                setupStop,
                setupRuns,
                models,
                commands,
                skills,
                skillText,
                listFiles,
                readFile,
                readLinkedFile,
                searchFiles,
                findFiles,
                locateFiles,
                setModel,
                compact,
                cli,
                continueCli,
                startComparison,
                start,
                upload,
                send,
                sendWithSecrets,
                queue,
                unqueue,
                editQueued,
                moveQueued,
                sendQueued,
                restoreQueued,
                suggestName,
                rename,
                pin,
                unsent,
                setAutoArchive,
                previewArchive,
                keep,
                privateFiles,
                delete,
                archive,
                archived,
                get,
                search,
                snooze,
                goOn,
                markRead,
                markUnread,
                stop,
                stopSubagent,
                stopBackground,
                setMode,
                switchAgent,
                restartAgent,
                listApprovals,
                revokeApprovals,
                gitInit,
                gitStatus,
                gitDiff,
                gitBaseFiles,
                gitTurnChanges,
                gitTurnDiff,
                gitCommits,
                GitWrites.stage,
                GitWrites.unstage,
                GitWrites.commit,
                GitWrites.stop,
                GitWrites.fetch,
                GitWrites.pull,
                GitWrites.push,
                GitWrites.branches,
                GitWrites.switchBranch,
                GitWrites.createBranch,
                GitWrites.owners,
                GitWrites.putOnGitHub,
                GitWrites.startBranch,
                GitWrites.writeMessage,
                prepareWorktree,
                releaseWorktree,
                worktreeFolder,
                worktreeSetup,
                cancelWorktreeSetup,
                setupAfterCleanup,
                retryWorktreeSetup,
                readImage,
                readMedia,
                listPorts,
                stopPort,
                usageReport,
                customLimits,
                usageLimits,
                usageSources,
                spendReset,
                computerUse,
                computerProcesses,
                stopProcess,
                recordReport,
                recordExport,
                addFavorite,
                removeFavorite,
                answer,
                findTimeline,
                fetch,
                subscribe,
                unsubscribe,
            )
            .plus(SideChats.methods)
            .plus(GoingBack.methods)
            .plus(SessionMoves.methods)
            .plus(Missions.methods)
            .plus(MissionLibrary.methods)
            .associateBy { it.name }
}

class SessionCall<T> internal constructor(val method: SessionMethod<T>, val params: JsonObject)

internal fun entityId(id: String): String {
    require(id.codePointCount(0, id.length) in 1..Limits.MAX_ENTITY_ID_LENGTH)
    return id
}

internal fun itemId(id: String): String {
    require(id.codePointCount(0, id.length) in 1..Limits.MAX_ITEM_ID_LENGTH)
    return id
}

/**
 * With [audio] the bytes are a WAV recording of at most 5 MiB, sent as it is. With [asFile] the
 * bytes stay a file whatever they are, for [MissionLibrary.add].
 */
fun uploadAttachment(
    name: String,
    size: Long,
    transfer: Int,
    audio: Boolean = false,
    asFile: Boolean = false,
) =
    SessionCall(
        SessionMethods.upload,
        buildJsonObject {
            require(!(audio && asFile))
            require(name.codePointCount(0, name.length) in 1..Limits.MAX_ATTACHMENT_NAME_LENGTH)
            require(
                size in 0L..(if (audio) MAX_RECORDING_BYTES else Limits.MAX_FILE_BYTES.toLong())
            )
            require(transfer in 1..Limits.MAX_UPLOAD_TRANSFER)
            put("name", name)
            put("size", size)
            put("transfer", transfer)
            if (audio) put("audio", true)
            if (asFile) put("asFile", true)
        },
    )

/** The protocol's limit for a recording sent as it is. */
const val MAX_RECORDING_BYTES = 5L * 1024 * 1024

fun listAgents(checkUpdates: Boolean = false) =
    SessionCall(
        SessionMethods.agents,
        buildJsonObject { if (checkUpdates) put("checkUpdates", true) },
    )

fun listCopilotAgents(target: FileTarget) =
    SessionCall(SessionMethods.copilotAgents, buildJsonObject { fileTarget(target) })

fun listModels(agent: String, refresh: ModelsRefresh? = null) =
    SessionCall(
        SessionMethods.models,
        buildJsonObject {
            require(agent.length <= Limits.MAX_AGENT_ID_LENGTH && agentId.matches(agent))
            put("agent", agent)
            refresh?.let { put("refresh", it.wire) }
        },
    )

/**
 * Without [fast], the session keeps its speed for the model it has and goes back to normal for
 * another. Only Claude Code changes the speed of a running session.
 */
fun setModel(
    session: String,
    model: String?,
    thinkingLevel: String?,
    fast: Boolean? = null,
    ultracode: Boolean? = null,
    contextTier: String? = null,
    resetContextTier: Boolean = false,
    acpOptions: Map<String, String>? = null,
) =
    SessionCall(
        SessionMethods.setModel,
        buildJsonObject {
            if (acpOptions != null) {
                if (acpOptions.isEmpty()) put("acpOptions", JsonArray(emptyList()))
                else putAcpOptions(acpOptions)
            }
            require(validChoice(model, thinkingLevel))
            put("session", entityId(session))
            put("model", model)
            put("thinkingLevel", thinkingLevel)
            if (fast != null) {
                require(!fast || model != null)
                put("fast", fast)
            }
            if (contextTier != null || resetContextTier) {
                require(contextTier == null || validChoice(model, contextTier))
                put("contextTier", contextTier)
            }
            if (ultracode != null) put("ultracode", ultracode)
        },
    )

fun compactSession(session: String) =
    SessionCall(SessionMethods.compact, buildJsonObject { put("session", entityId(session)) })

fun startSession(
    project: String,
    agent: String,
    mode: PermissionMode? = null,
    model: String? = null,
    thinkingLevel: String? = null,
    fast: Boolean = false,
    worktree: Base? = null,
    ultracode: Boolean = false,
    from: StartedFrom? = null,
    contextTier: String? = null,
    copilotAgent: String? = null,
    acpOptions: Map<String, String> = emptyMap(),
    preparation: String? = null,
) =
    SessionCall(
        SessionMethods.start,
        buildJsonObject {
            require(agent.length <= Limits.MAX_AGENT_ID_LENGTH && agentId.matches(agent))
            putAcpOptions(acpOptions)
            require(validChoice(model, thinkingLevel))
            if (model != null) put("model", model)
            if (thinkingLevel != null) put("thinkingLevel", thinkingLevel)
            if (fast) {
                require(model != null)
                put("fast", true)
            }
            put("project", entityId(project))
            put("agent", agent)
            if (mode != null) put("mode", mode.wire)
            if (contextTier != null) {
                require(agent == "copilot" && validChoice(model, contextTier))
                put("contextTier", contextTier)
            }
            if (copilotAgent != null) {
                require(agent == "copilot" && Regex("[a-f0-9]{64}").matches(copilotAgent))
                put("copilotAgent", copilotAgent)
            }
            if (ultracode) put("ultracode", true)
            if (worktree != null)
                putJsonObject("worktree") {
                    put("base", worktree.json())
                    preparation?.let { put("preparation", it) }
                }
            if (from != null) {
                require(from.number > 0)
                putJsonObject("from") {
                    put("kind", if (from.pull) "pullRequest" else "issue")
                    put("number", from.number)
                    from.source?.let { put("source", it.json()) }
                }
            }
        },
    )

data class StartedFrom(val pull: Boolean, val number: Int, val source: PullSource? = null)

data class PullSource(
    val owner: String,
    val name: String,
    val remote: String,
    val branch: String,
    val base: String,
) {
    fun json() = buildJsonObject {
        put("owner", owner)
        put("name", name)
        put("remote", remote)
        put("branch", branch)
        put("base", base)
    }
}

internal val nonWhitespace = Regex("""[^\t-\r\p{Z}\uFEFF]""")

fun validMessage(text: String, hasAttachments: Boolean = false) =
    text.codePointCount(0, text.length) <= Limits.MAX_MESSAGE_LENGTH &&
        (hasAttachments || nonWhitespace.containsMatchIn(text))

fun readQueue(session: String) =
    SessionCall(SessionMethods.queue, buildJsonObject { put("session", entityId(session)) })

private fun queuedEntry(session: String, entry: String, revision: Long? = null) = buildJsonObject {
    require(queueId.matches(entry))
    revision?.let { put("revision", it) }
    put("session", entityId(session))
    put("entry", entry)
}

fun unqueueMessage(session: String, entry: String, revision: Long? = null) =
    SessionCall(SessionMethods.unqueue, queuedEntry(session, entry, revision))

fun sendQueuedMessage(
    session: String,
    entry: String,
    revision: Long? = null,
    quickReply: Boolean = false,
) =
    SessionCall(
        SessionMethods.sendQueued,
        buildJsonObject {
            for ((name, value) in queuedEntry(session, entry, revision)) put(name, value)
            if (quickReply) put("quickReply", true)
        },
    )

fun restoreQueuedMessage(session: String, entry: String) =
    SessionCall(SessionMethods.restoreQueued, queuedEntry(session, entry))

/** Puts [entry] right before the entry [before], or at the end when it is null. */
fun moveQueuedMessage(session: String, entry: String, before: String?) =
    SessionCall(
        SessionMethods.moveQueued,
        buildJsonObject {
            require(before == null || queueId.matches(before))
            for ((name, value) in queuedEntry(session, entry)) put(name, value)
            put("before", before)
        },
    )

internal fun quotePlaces(quotes: List<QuoteLink>) =
    JsonArray(
        quotes.map {
            buildJsonObject {
                put("item", itemId(it.item))
                put("seq", it.seq)
                put("start", it.start)
                put("end", it.end)
            }
        }
    )

fun editQueuedMessage(
    session: String,
    entry: String,
    text: String,
    attachments: List<String>,
    quotes: List<QuoteLink> = emptyList(),
    revision: Long? = null,
) =
    SessionCall(
        SessionMethods.editQueued,
        buildJsonObject {
            require(queueId.matches(entry))
            require(validMessage(text, attachments.isNotEmpty()))
            put("session", entityId(session))
            put("entry", entry)
            revision?.let { put("revision", it) }
            put("text", text)
            if (quotes.isNotEmpty()) put("quotes", quotePlaces(quotes))
            if (attachments.isNotEmpty()) {
                require(validAttachmentIds(attachments))
                put("attachments", JsonArray(attachments.map(::JsonPrimitive)))
            }
        },
    )

class MessageSecret(val name: String, val value: String) {
    init {
        require(validEnvName(name) && validSecret(value) && '\r' !in value && '\n' !in value)
    }
}

fun sendWithSecrets(
    session: String,
    text: String,
    key: String,
    attachments: List<String>?,
    quotes: List<QuoteLink>,
    secrets: List<MessageSecret>,
): SessionCall<Unit> {
    require(secrets.size in 1..8 && secrets.distinctBy { it.name }.size == secrets.size)
    val plain = sendMessage(session, text, attachments = attachments, key = key, quotes = quotes)
    return SessionCall(
        SessionMethods.sendWithSecrets,
        JsonObject(
            plain.params +
                ("secrets" to
                    JsonArray(
                        secrets.map { secret ->
                            buildJsonObject {
                                put("name", secret.name)
                                put("value", secret.value)
                            }
                        }
                    ))
        ),
    )
}

/**
 * It takes the place of the message [replaces] and of all after it, which leave the conversation.
 */
fun sendMessage(
    session: String,
    text: String,
    delivery: Delivery? = null,
    attachments: List<String>? = null,
    again: Boolean = false,
    key: String? = null,
    replaces: String? = null,
    replaceThrough: Long? = null,
    quotes: List<QuoteLink> = emptyList(),
    quickReply: Boolean = false,
) =
    SessionCall(
        SessionMethods.send,
        buildJsonObject {
            require(validMessage(text, !attachments.isNullOrEmpty()))
            if (delivery != null) put("delivery", delivery.wire)
            if (quickReply) put("quickReply", true)
            if (attachments != null) {
                require(validAttachmentIds(attachments))
                put("attachments", JsonArray(attachments.map(::JsonPrimitive)))
            }
            if (again) put("again", true)
            if (key != null) put("key", key)
            if (quotes.isNotEmpty()) put("quotes", quotePlaces(quotes))
            if (replaces != null) put("replaces", itemId(replaces))
            if (replaceThrough != null) put("replaceThrough", replaceThrough)
            put("session", entityId(session))
            put("text", text)
        },
    )

fun stopSession(session: String) =
    SessionCall(SessionMethods.stop, buildJsonObject { put("session", entityId(session)) })

fun stopSubagent(session: String, item: String) =
    SessionCall(
        SessionMethods.stopSubagent,
        buildJsonObject {
            put("session", entityId(session))
            put("item", item)
        },
    )

fun setMode(session: String, mode: PermissionMode) =
    SessionCall(
        SessionMethods.setMode,
        buildJsonObject {
            put("session", entityId(session))
            put("mode", mode.wire)
        },
    )

fun validSecret(value: String) =
    value.length <= Limits.MAX_SECRET_BYTES &&
        '\u0000' !in value &&
        value.codePointCount(0, value.length) >= Limits.MIN_SECRET_LENGTH &&
        value.setupBytes() <= Limits.MAX_SECRET_BYTES

fun answerSecret(session: String, request: String, details: RequestDetails, value: String?) =
    SessionCall(
        SessionMethods.answer,
        buildJsonObject {
            require(details is RequestDetails.Secret && requestId.matches(request))
            require(
                value == null ||
                    (validSecret(value) && (details.mcp == null || validSecretValue(value)))
            )
            put("session", entityId(session))
            put("request", request)
            put(
                "answer",
                buildJsonObject {
                    put("kind", "secret")
                    put("value", value)
                },
            )
        },
    )

fun answerRequest(session: String, request: String, details: RequestDetails, answer: Answer) =
    SessionCall(
        SessionMethods.answer,
        buildJsonObject {
            require(requestId.matches(request) && answer.matches(details))
            put("session", entityId(session))
            put("request", request)
            put("answer", answer.json())
        },
    )

fun fetchTimeline(session: String, before: Long? = null) =
    SessionCall(
        SessionMethods.fetch,
        buildJsonObject {
            put("session", entityId(session))
            if (before != null) {
                require(before in 1..MAX_SAFE_INTEGER)
                put("before", before)
            }
        },
    )

/** With [whole], the server sends this subscription every item whole and none as added text. */
fun subscribeTimeline(session: String, cursor: Cursor? = null, whole: Boolean = false) =
    SessionCall(
        SessionMethods.subscribe,
        buildJsonObject {
            put("session", entityId(session))
            if (cursor != null) {
                require(
                    cursor.seq in 0..MAX_SAFE_INTEGER &&
                        cursor.epoch.codePointCount(0, cursor.epoch.length) in
                            1..Limits.MAX_EPOCH_LENGTH
                )
                put("cursor", directorySubscribeParams(cursor).getValue("cursor"))
            }
            if (whole) put("whole", true)
        },
    )

fun unsubscribeTimeline(session: String) =
    SessionCall(SessionMethods.unsubscribe, buildJsonObject { put("session", entityId(session)) })

fun listPages(session: String) =
    SessionCall(SessionMethods.pages, buildJsonObject { put("session", entityId(session)) })

fun readPage(session: String, page: String, version: Long? = null) =
    SessionCall(SessionMethods.page, pageParams(session, page, version))

fun restorePage(session: String, page: String, version: Long) =
    SessionCall(SessionMethods.restorePage, pageParams(session, page, version))

private fun pageParams(session: String, page: String, version: Long?) = buildJsonObject {
    require(pageId.matches(page))
    require(version == null || version >= 1)
    put("session", entityId(session))
    put("page", page)
    version?.let { put("version", it) }
}

fun restartAgent(session: String) =
    SessionCall(SessionMethods.restartAgent, buildJsonObject { put("session", entityId(session)) })

fun switchAgent(session: String, agent: String, giveSummary: Boolean? = null) =
    SessionCall(
        SessionMethods.switchAgent,
        buildJsonObject {
            giveSummary?.let { put("giveSummary", it) }
            require(agent.length <= Limits.MAX_AGENT_ID_LENGTH && agentId.matches(agent))
            put("session", entityId(session))
            put("agent", agent)
        },
    )

fun addFavorite(favorite: FavoriteModel) =
    SessionCall(
        SessionMethods.addFavorite,
        buildJsonObject {
            require(validFavorite(favorite))
            put("agent", favorite.agent)
            put("model", favorite.model)
            put("name", favorite.name)
            favorite.provider?.let { put("provider", it) }
        },
    )

fun removeFavorite(agent: String, model: String) =
    SessionCall(
        SessionMethods.removeFavorite,
        buildJsonObject {
            require(agentId.matches(agent) && validChoice(model, null))
            put("agent", agent)
            put("model", model)
        },
    )

/** Whether the server takes the entry, apart from the size of its whole list. */
fun validFavorite(favorite: FavoriteModel) =
    favorite.agent.length <= Limits.MAX_AGENT_ID_LENGTH &&
        agentId.matches(favorite.agent) &&
        validChoice(favorite.model, null) &&
        favorite.name.codePointCount(0, favorite.name.length) in 1..Limits.MAX_MODEL_NAME_LENGTH &&
        favorite.provider.let {
            it == null || it.codePointCount(0, it.length) in 1..Limits.MAX_MODEL_NAME_LENGTH
        }
