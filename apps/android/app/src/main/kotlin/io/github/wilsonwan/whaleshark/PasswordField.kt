package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.editableText
import androidx.compose.ui.semantics.password
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType

internal fun passwordDots(length: Int) = "•".repeat(length)

/**
 * The field for a password, key or token. A screen reader hears its [label] and one dot for each
 * character, also while [visible] shows them on the screen. A password manager fills it in and
 * saves it as usual.
 */
@Composable
internal fun PasswordField(
    state: TextFieldState,
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    visible: Boolean = false,
    isError: Boolean = false,
    inputTransformation: InputTransformation? = null,
    onDone: KeyboardActionHandler? = null,
) =
    OutlinedSecureTextField(
        state = state,
        modifier =
            modifier.fillMaxWidth().semantics {
                password(isPasswordObfuscated = true)
                editableText = AnnotatedString(passwordDots(state.text.length))
            },
        enabled = enabled,
        label = { Text(label) },
        isError = isError,
        inputTransformation = inputTransformation,
        textObfuscationMode =
            if (visible) TextObfuscationMode.Visible else TextObfuscationMode.Hidden,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = KeyboardType.Password,
                autoCorrectEnabled = false,
                imeAction = if (onDone == null) ImeAction.Unspecified else ImeAction.Done,
            ),
        onKeyboardAction = onDone,
    )
