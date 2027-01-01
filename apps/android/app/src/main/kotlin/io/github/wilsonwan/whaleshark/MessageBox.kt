package io.github.wilsonwan.whaleshark

import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setText
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

internal val boxShape = RoundedCornerShape(28.dp)
private const val DISABLED_ALPHA = 0.38f
private val messageControlPadding = 4.dp

/** A text longer than this part of the window, or of the pane above the keyboard, scrolls. */
private const val WINDOW_SHARE = 1f / 3
private const val PANE_SHARE = 1f / 2
private val SUGGESTIONS_HEIGHT = 264.dp

/** What stands between the conversation and the message box. It scrolls when it is long. */
@Composable
internal fun Notices(room: Dp, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth()
            .heightIn(max = room * 0.3f)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
        Arrangement.spacedBy(4.dp),
        content = content,
    )
}

/**
 * The [room] is the height of the pane the box stands in. An [open] box has its controls in a row
 * under the text, with [middle] between them, and a closed one is a single row. While the owner
 * dictates, the row holds the controls and the [actions]. A [prediction] takes the place of the
 * [placeholder], and [shortPlaceholder] is what is seen of that until the box has its full width.
 * The line of a [waiting] request stands above the text, with what else goes [above] it under that
 * line. A [textOnly] box offers no attachments. The sheet that names a folder on the computer
 * begins in [folder], or in the home folder. With a [projectFolder] the plus menu can give the
 * project another one.
 */
@Composable
internal fun MessageBox(
    owner: Dictated,
    placeholder: String,
    room: Dp,
    enabled: Boolean,
    attachable: Boolean,
    open: Boolean,
    dictate: Connected?,
    modifier: Modifier = Modifier,
    offerPhone: Boolean = false,
    shortPlaceholder: String = placeholder,
    busy: Boolean = false,
    focus: FocusRequester = remember { FocusRequester() },
    left: (() -> Unit)? = null,
    prediction: Prediction? = null,
    activate: (() -> Unit)? = null,
    launcher: Boolean = false,
    waiting: (@Composable () -> Unit)? = null,
    above: (@Composable () -> Unit)? = null,
    textOnly: Boolean = false,
    unattachable: String? = null,
    folder: String? = null,
    projectFolder: ProjectFolder? = null,
    onReturn: (() -> Unit)? = null,
    expand: () -> Unit = {},
    share: Float = messageMotion(open || owner.dictating, open && owner.input.focused).value,
    middle: @Composable (Float) -> Unit = {},
    actions: @Composable RowScope.() -> Unit,
) {
    val input = owner.input
    val recording = owner.dictating
    val closing = !open && !recording && enabled && !busy && share > 0f
    val travel = share * share * share * share
    val words = if (recording) owner.listening() else placeholder
    val colors = MaterialTheme.colorScheme
    val window = LocalWindowInfo.current.containerSize.height
    val limit = with(LocalDensity.current) { window.toDp() } * WINDOW_SHARE
    Surface(
        modifier
            .then(
                if (owner is ComposerState && enabled && !busy && !recording)
                    Modifier.pictureDrop(input)
                else Modifier
            )
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp),
        shape = boxShape,
        color = LocalLookColors.current.box,
        border =
            if (input.draft.attempted != null) BorderStroke(1.dp, colors.error)
            else if (waiting != null) BorderStroke(requestEdge, requestEdgeColor)
            else BorderStroke(1.dp, LocalLookColors.current.boxLine),
    ) {
        OnBox {
            Column {
                waiting?.invoke()
                above?.invoke()
                FollowThreads(input)
                SuggestionList(input, minOf(SUGGESTIONS_HEIGHT, room * PANE_SHARE))
                input.secretTextProblem()?.let { MessageLine(it) }
                SecretChips(input)
                DraftAttachments(input, input.draft, busy || recording)
                QuoteSheets(owner, !busy && !recording, enabled && !busy, focus)
                if (recording) RecordingLevel(owner, Modifier.align(Alignment.CenterHorizontally))
                Layout({
                    DraftField(
                        input,
                        Modifier.dictationKeys(owner)
                            .heightIn(max = minOf(limit, room * PANE_SHARE))
                            .pointerInput(
                                closing,
                                focus,
                            ) {
                                if (closing)
                                    awaitEachGesture {
                                        awaitFirstDown(false, PointerEventPass.Initial)
                                        focus.requestFocus()
                                    }
                            },
                        enabled,
                        words,
                        (recording && owner.conversation != null) ||
                            (launcher && busy) ||
                            (owner is ComposerState && owner.savingDraft && !offerPhone),
                        focus,
                        left,
                        prediction.takeUnless { recording },
                        activate,
                        launcher,
                        onReturn,
                        seen = if (recording || share == 1f) words else shortPlaceholder,
                    )
                    Box(Modifier.padding(messageControlPadding).zIndex(1f)) {
                        if (recording) CancelDictation(owner)
                        else if (!textOnly)
                            Plus(
                                input,
                                attachable,
                                busy,
                                expand,
                                unattachable,
                                folder,
                                projectFolder,
                                focus,
                            )
                    }
                    Box(Modifier.zIndex(1f)) {
                        if (!recording) middle(share)
                    }
                    Row(
                        Modifier.padding(messageControlPadding).zIndex(1f),
                        Arrangement.End,
                        Alignment.CenterVertically,
                    ) {
                        if (offerPhone || dictate != null) Dictate(owner, dictate, activate, focus)
                        actions()
                    }
                }) { (field, start, model, end), constraints ->
                    val width = constraints.maxWidth
                    val lead = start.measure(Constraints(maxWidth = width))
                    val rest = end.measure(Constraints(maxWidth = width - lead.width))
                    val space = width - lead.width - rest.width
                    val choice = model.measure(Constraints(maxWidth = space))
                    val compact = minOf(choice.width, touchTarget.roundToPx())
                    val left = lerp(lead.width + compact, 0, travel)
                    val right = lerp(rest.width, 0, travel)
                    val extra = (12.dp * (1f - travel)).roundToPx()
                    val text =
                        field.measure(Constraints.fixedWidth(width - left - right + 2 * extra))
                    val row = maxOf(lead.height, choice.height, rest.height)
                    val height =
                        when (share) {
                            0f -> maxOf(row, text.height)
                            1f -> text.height + row
                            else -> {
                                val narrow = space - compact + 2 * 12.dp.roundToPx()
                                val small = maxOf(row, field.minIntrinsicHeight(narrow))
                                val large = field.minIntrinsicHeight(width) + row
                                lerp(small, large, share)
                            }
                        }
                    layout(width, height) {
                        text.placeRelative(left - extra, 0)
                        lead.placeRelative(0, height - row)
                        choice.placeRelative(lead.width, height - row + (row - choice.height) / 2)
                        rest.placeRelative(width - rest.width, height - row)
                    }
                }
            }
        }
    }
}

@Composable
private fun Plus(
    input: MessageInput,
    attachable: Boolean,
    busy: Boolean,
    expand: () -> Unit,
    unattachable: String?,
    folder: String?,
    projectFolder: ProjectFolder?,
    focus: FocusRequester,
) {
    var open by input::showAdd
    var kept by input::showKept
    var prompts by input::showPrompts
    var folders by input::showFolders
    val keyboard = LocalSoftwareKeyboardController.current
    fun write(act: MessageInput.() -> Unit) {
        expand()
        input.act()
        focus.requestFocus()
        keyboard?.show()
    }
    val rows: @Composable ColumnScope.() -> Unit = {
        if (input.secretsAllowed)
            PlusRow("Add secret", "add-secret", LineIcons.lockKeyhole) {
                open = false
                expand()
                input.addSecret()
            }
        if (input.listsFiles)
            PlusRow(
                if (input.threads == null) "A file from the folder" else "A thread or a file",
                "add-project-file",
                LineIcons.atSign,
            ) {
                open = false
                expand()
                input.browseFiles()
            }
        if (input.machine.connection != null)
            PlusRow("A folder on the computer", "add-folder", LineIcons.folder) {
                open = false
                folders = true
            }
        if (projectFolder != null) ProjectFolderRow(projectFolder) { open = false }
        if (input.listsSkills)
            PlusRow("Skills", "add-skill", LineIcons.wandSparkles) {
                open = false
                write { begin('/') }
            }
        if (input.offersLater) {
            val draft = input.draft
            if (draft.text.isNotEmpty() || draft.chips.isNotEmpty() || draft.excerpts.isNotEmpty())
                PlusRow("Keep for later", "keep-message", LineIcons.clock) {
                    open = false
                    expand()
                    input.exchange()
                }
            if (input.kept.isNotEmpty() || input.removedKept.isNotEmpty())
                PlusRow("Kept messages (${input.kept.size})", "kept-messages", LineIcons.archive) {
                    open = false
                    kept = true
                }
        }
        PlusRow("Saved prompts", "add-prompt", LineIcons.bookBookmark) {
            open = false
            prompts = true
        }
    }
    // Read as state, so that what can be attached follows the connection.
    val connection = input.machine.link.state.collectAsState().value as? Connected
    val loading = connection != null && input.machine.agents.current(connection) == null
    val target = input.attachmentTarget()
    if (busy) PlusButton("attach-off", enabled = false) {}
    else if (target != null)
        AttachButton(
            target.agent.images,
            target.agent.files,
            target,
            input.photoDestination(target),
            { input.current(target) },
            open,
            { open = it },
            rows,
        ) { files, errors ->
            input.attach(target, files, errors)
            if (files.isNotEmpty()) expand()
        }
    else {
        val refuse = {
            open = false
            unattachable?.let(input::report)
            Unit
        }
        val sources =
            if (unattachable == null || !attachable) emptyList()
            else fileSources(true, refuse, refuse, refuse)
        BackHandler(open && loading) { open = false }
        PlusMenu(open && !loading, { open = it }, sources = sources, rows = rows)
    }
    if (kept)
        KeptSheet(input, { kept = false }) {
            expand()
            input.exchange(it)
        }
    if (prompts)
        PromptSheet(input.draft.text, { prompts = false }) { text -> write { putIn(text) } }
    if (folders)
        NameFolderSheet(input, folder, { folders = false }) { path -> write { nameFolder(path) } }
}

/** Gives what stands in the box fills that can be told from it in both themes. */
@Composable
internal fun OnBox(content: @Composable () -> Unit) {
    val quiet = LocalLookColors.current.quiet
    MaterialTheme(
        MaterialTheme.colorScheme.copy(surfaceContainer = quiet, surfaceContainerHighest = quiet),
        content = content,
    )
}

/** A round button of the box, with the full touch target around it. */
@Composable
internal fun QuietDisc(content: @Composable () -> Unit) =
    Box(
        Modifier.size(40.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }

@Composable
private fun KeyboardAway(act: () -> Unit) {
    val window = LocalWindowInfo.current
    val visible by rememberUpdatedState(typing())
    val current by rememberUpdatedState(act)
    LaunchedEffect(window) {
        var shown = false
        snapshotFlow { visible }
            .collect {
                if (shown && !it && window.isWindowFocused) current()
                shown = it
            }
    }
}

private fun MessageInput.returnPressed(
    key: KeyEvent,
    choice: String,
    send: (() -> Unit)?,
): Boolean {
    if (key.flags and KeyEvent.FLAG_SOFT_KEYBOARD != 0) return false
    if (value.composition != null) return true
    val plain = key.hasNoModifiers()
    val shift = key.hasModifiers(KeyEvent.META_SHIFT_ON)
    val shortcut =
        key.hasModifiers(KeyEvent.META_CTRL_ON) || key.hasModifiers(KeyEvent.META_META_ON)
    if (!plain && !shift && !shortcut) return false
    val list = suggestions
    if (!shift && list?.loading == true && (!plain || list.rows.isEmpty())) return true
    if (plain && list != null && list.title != SKILLS_TITLE) {
        val row = list.rows.getOrNull(list.active)
        if (row != null || preparingConversation) {
            if (key.repeatCount == 0) {
                if (row != null) pick(list, row) else retry(list)
            }
            return true
        }
    }
    if (plain && list?.title == SKILLS_TITLE) {
        val row = list.rows.getOrNull(list.active)
        if (list.failure != null && row == null) {
            if (key.repeatCount == 0) retry(list)
            return true
        }
        if (
            row != null && (row.kind == SuggestionKind.SKILL || row.kind == SuggestionKind.ACTION)
        ) {
            if (key.repeatCount == 0) pick(list, row)
            return true
        }
    }
    if (send != null && (shortcut || plain && choice == "send")) {
        if (key.repeatCount == 0) send()
        return true
    }
    if (key.keyCode != KeyEvent.KEYCODE_NUMPAD_ENTER || shortcut) return false
    val at = value.selection
    change(TextFieldValue(value.text.replaceRange(at.min, at.max, "\n"), TextRange(at.min + 1)))
    return true
}

/** A screen reader hears the [placeholder], of which [seen] is shown. */
@Composable
internal fun DraftField(
    input: MessageInput,
    modifier: Modifier,
    enabled: Boolean,
    placeholder: String,
    readOnly: Boolean = false,
    requester: FocusRequester = remember { FocusRequester() },
    left: (() -> Unit)? = null,
    prediction: Prediction? = null,
    activate: (() -> Unit)? = null,
    launcher: Boolean = false,
    onReturn: (() -> Unit)? = null,
    seen: String = placeholder,
) {
    val focus = LocalFocusManager.current
    val window = LocalWindowInfo.current
    var placed by remember { mutableStateOf<LayoutCoordinates?>(null) }
    val shown by rememberUpdatedState(prediction)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val typing = retain(input) { mutableStateOf(false) }
    LaunchedEffect(typing, requester) {
        val hidden = input.hiddenAtSize
        input.hiddenAtSize = null
        if (typing.value || hidden != null && hidden != window.containerSize)
            requester.requestFocus()
    }
    DisposableEffect(input) { onDispose { input.focus(false) } }
    val prompts by LocalSharers.current.settings.prompts.all.collectAsState()
    val showSkillsInSlash = LocalPhoneSettings.current.showSkillsInSlash
    val returnKey = LocalPhoneSettings.current.returnKey
    val clipboard =
        androidx.compose.ui.platform.LocalContext.current.getSystemService(
            android.content.ClipboardManager::class.java
        )
    SideEffect {
        input.prompts = prompts
        input.showSkillsInSlash = showSkillsInSlash
        input.validate()
    }
    KeyboardAway {
        if (input.focused && !readOnly && lifecycle.currentState == Lifecycle.State.RESUMED) {
            input.hiddenAtSize = window.containerSize
            left?.invoke() ?: focus.clearFocus()
        }
    }
    val lock = secretColour()
    CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
        TextField(
            value =
                input.value.let { it.copy(annotatedString = it.annotatedString.secretMarks(lock)) },
            onValueChange = input::type,
            readOnly = readOnly,
            enabled = enabled,
            modifier =
                modifier
                    .onGloballyPositioned { placed = it }
                    .predictionSwipes(window.containerSize.width, { placed }) { shown }
                    .testTag(if (launcher) "new-session" else "message")
                    .semantics {
                        if (launcher) contentDescription = placeholder
                        if (enabled && !readOnly && "🔒" in input.draft.text)
                            setText { input.replaceText(it.text) }
                    }
                    .focusRequester(requester)
                    .onFocusChanged {
                        input.focus(it.isFocused)
                        if (it.isFocused) activate?.invoke()
                        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
                            typing.value = it.isFocused
                    }
                    .onPreviewKeyEvent { event ->
                        val key = event.nativeKeyEvent
                        val plainPaste =
                            event.type == KeyEventType.KeyDown &&
                                event.key == Key.V &&
                                key.isShiftPressed &&
                                (key.isCtrlPressed || key.isMetaPressed)
                        if (plainPaste) {
                            val clip =
                                clipboard.primaryClip
                                    ?.takeIf { it.itemCount > 0 }
                                    ?.getItemAt(0)
                                    ?.text
                                    ?.toString()
                            if (clip != null && enabled && !readOnly && input.review == null)
                                input.literalPaste(clip)
                            return@onPreviewKeyEvent true
                        }
                        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                        if (
                            event.key == Key.Z &&
                                (key.isCtrlPressed || key.isMetaPressed) &&
                                !key.isShiftPressed &&
                                !key.isAltPressed
                        )
                            return@onPreviewKeyEvent input.undoInsertion()
                        val list = input.suggestions
                        if (list != null && event.key == Key.Escape) {
                            input.dismiss()
                            return@onPreviewKeyEvent true
                        }
                        if (event.key == Key.Enter || event.key == Key.NumPadEnter)
                            return@onPreviewKeyEvent enabled &&
                                !readOnly &&
                                input.returnPressed(key, returnKey, onReturn)
                        if (list == null || input.value.composition != null)
                            return@onPreviewKeyEvent false
                        when (event.key) {
                            Key.DirectionUp -> list.move(-1)
                            Key.DirectionDown -> list.move(1)
                            Key.Tab -> {
                                if (!event.nativeKeyEvent.hasNoModifiers())
                                    return@onPreviewKeyEvent false
                                val row =
                                    list.rows.getOrNull(list.active)
                                        ?: return@onPreviewKeyEvent false
                                input.pick(list, row)
                                true
                            }
                            else -> false
                        }
                    },
            placeholder = {
                if (prediction == null)
                    Text(
                        seen,
                        Modifier.semantics { text = AnnotatedString(placeholder) },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                else
                    Text(
                        revealHidden(prediction.text),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        inlineContent = marks,
                    )
            },
            trailingIcon =
                prediction?.let {
                    {
                        Chip("Use", "use-suggestion", label = "Use the suggestion") {
                            it.accept()
                            requester.requestFocus()
                        }
                    }
                },
            colors = clearField(),
        )
    }
    BackHandler(enabled = input.suggestions?.isEmpty == false) { input.dismiss() }
    KeyPasteDialog(input)
}

/** A text field that draws nothing but its text, for one that stands in a box already. */
@Composable
internal fun clearField() =
    TextFieldDefaults.colors(
        focusedContainerColor = Color.Transparent,
        unfocusedContainerColor = Color.Transparent,
        disabledContainerColor = Color.Transparent,
        errorContainerColor = Color.Transparent,
        focusedIndicatorColor = Color.Transparent,
        unfocusedIndicatorColor = Color.Transparent,
        disabledIndicatorColor = Color.Transparent,
        errorIndicatorColor = Color.Transparent,
    )
