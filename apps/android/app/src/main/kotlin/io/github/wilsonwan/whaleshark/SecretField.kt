package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.text.InputFilter
import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.view.DragEvent
import android.view.KeyEvent
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.textclassifier.TextClassifier
import android.widget.EditText
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits.MAX_SECRET_BYTES
import io.github.wilsonwan.whaleshark.protocol.setupBytes
import io.github.wilsonwan.whaleshark.protocol.validSecret
import io.github.wilsonwan.whaleshark.protocol.validSecretValue

private const val TOO_LONG = "The secret is too long"
private const val MULTILINE = "A secret of several lines cannot be given here"
private const val OMITTED = "The line break at the end was left out"

private class Mask(private val source: CharSequence) : CharSequence {
    override val length
        get() = source.length

    override fun get(index: Int) = '•'

    override fun subSequence(startIndex: Int, endIndex: Int) = passwordDots(endIndex - startIndex)

    override fun toString() = subSequence(0, length)
}

internal class SecretField(context: Context, mcp: Boolean) :
    EditText(context, null, 0, R.style.SecretInput) {
    constructor(context: Context) : this(context, mcp = false)

    var visible by mutableStateOf(false)
        private set

    var feedback by mutableStateOf<String?>(null)
        private set

    var valid by mutableStateOf(false)
        private set

    var submit: () -> Unit = {}
    private var redisplaying = false

    init {
        isSaveEnabled = false
        isSaveFromParentEnabled = false
        importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        importantForContentCapture = IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        inputType =
            InputType.TYPE_CLASS_TEXT or
                InputType.TYPE_TEXT_VARIATION_PASSWORD or
                InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        imeOptions =
            EditorInfo.IME_ACTION_DONE or
                EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or
                EditorInfo.IME_FLAG_NO_EXTRACT_UI
        setTextClassifier(TextClassifier.NO_OP)
        isLongClickable = false
        setHorizontallyScrolling(true)
        display(false)
        filters =
            arrayOf(
                InputFilter { source, start, end, dest, from, to ->
                    if (redisplaying) return@InputFilter null
                    if (!isEnabled) return@InputFilter dest.subSequence(from, to)
                    fun reject(message: String): CharSequence {
                        refuse(message)
                        return dest.subSequence(from, to)
                    }
                    var limit = end
                    while (limit > start && source[limit - 1] in "\r\n") limit--
                    if (limit - start > MAX_SECRET_BYTES + 1 - (dest.length - (to - from)))
                        return@InputFilter reject(TOO_LONG)
                    val insertion = source.subSequence(start, limit).toString()
                    if ('\n' in insertion || '\r' in insertion) return@InputFilter reject(MULTILINE)
                    val candidate = dest.replaceRange(from, to, insertion).toString()
                    val bytes = candidate.setupBytes()
                    if (bytes > MAX_SECRET_BYTES + 1) return@InputFilter reject(TOO_LONG)
                    val invalidKey = mcp && candidate.isNotEmpty() && !validSecretValue(candidate)
                    valid = validSecret(candidate) && !invalidKey
                    feedback =
                        when {
                            bytes > MAX_SECRET_BYTES -> TOO_LONG
                            '\u0000' in candidate ->
                                "The secret contains a hidden null character. Clear the field and type the secret again."
                            invalidKey -> "Use a single line without control characters"
                            limit < end -> OMITTED
                            else -> null
                        }
                    if (limit < end) insertion else null
                }
            )
        setOnEditorActionListener { _, action, event ->
            if (event == null && action == EditorInfo.IME_ACTION_DONE) confirm()
            true
        }
    }

    private fun refuse(message: String): Boolean {
        feedback = message
        valid = false
        return false
    }

    private fun confirm() {
        if (isEnabled && valid && BaseInputConnection.getComposingSpanStart(text) < 0) submit()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER) {
            if (event.repeatCount == 0 && event.hasNoModifiers()) confirm()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    fun display(show: Boolean) {
        val start = selectionStart
        val end = selectionEnd
        redisplaying = true
        visible = show
        transformationMethod =
            object : PasswordTransformationMethod() {
                override fun getTransformation(source: CharSequence, view: View): CharSequence =
                    if (show) source else Mask(source)
            }
        if (start >= 0 && end >= 0) setSelection(start, end)
        redisplaying = false
    }

    fun discard() {
        submit = {}
        erase()
        isEnabled = false
    }

    fun erase() {
        BaseInputConnection.removeComposingSpans(text)
        text.clear()
        display(false)
        feedback = null
        valid = false
    }

    override fun getAutofillType() = AUTOFILL_TYPE_NONE

    override fun onDragEvent(event: DragEvent) = false

    override fun onTextContextMenuItem(id: Int): Boolean {
        if (id == android.R.id.selectAll) return super.onTextContextMenuItem(id)
        if (!isEnabled || id != android.R.id.paste && id != android.R.id.pasteAsPlainText)
            return false
        val clip = context.getSystemService(ClipboardManager::class.java).primaryClip
        if (clip != null && clip.itemCount > 1) return refuse("Paste one item at a time.")
        val pasted = clip?.takeIf { it.itemCount == 1 }?.getItemAt(0)?.text
        if (pasted.isNullOrEmpty()) return refuse("There is no text to paste.")
        val start = selectionStart.coerceAtLeast(0)
        val end = selectionEnd.coerceAtLeast(0)
        text.replace(minOf(start, end), maxOf(start, end), pasted.toString())
        return true
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean =
        when (action) {
            AccessibilityNodeInfo.ACTION_COPY,
            AccessibilityNodeInfo.ACTION_CUT -> false
            AccessibilityNodeInfo.ACTION_PASTE -> onTextContextMenuItem(android.R.id.paste)
            AccessibilityNodeInfo.ACTION_SET_TEXT -> {
                if (!isEnabled) false
                else {
                    val replacement =
                        arguments?.getCharSequence(
                            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE
                        )
                    text.replace(0, length(), replacement?.toString().orEmpty())
                    setSelection(length())
                    true
                }
            }
            else -> super.performAccessibilityAction(action, arguments)
        }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.isPassword = true
        info.contentDescription = contentDescription
        info.text = passwordDots(length())
        info.error = feedback
        info.removeAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_COPY)
        info.removeAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CUT)
    }

    override fun onPopulateAccessibilityEvent(event: AccessibilityEvent) {
        super.onPopulateAccessibilityEvent(event)
        redact(event)
    }

    override fun sendAccessibilityEventUnchecked(event: AccessibilityEvent) {
        redact(event)
        super.sendAccessibilityEventUnchecked(event)
    }

    private fun redact(event: AccessibilityEvent) {
        event.isPassword = true
        event.text.clear()
        if (length() > 0) event.text.add(passwordDots(length()))
        event.beforeText = event.beforeText?.let { passwordDots(it.length) }
    }
}
