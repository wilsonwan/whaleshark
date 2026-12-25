package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.PhonePairing

internal const val CONNECT_PHONE = "Connect a phone"

/** Says how a real phone comes to the list, and takes its code when the server [pairs]. */
@Composable
internal fun ConnectPhoneSheet(
    desk: PhoneDesk,
    form: PhoneForm,
    computer: String,
    live: Boolean,
    pairs: Boolean,
) {
    Sheet(CONNECT_PHONE, desk::close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(top = 8.dp, bottom = 20.dp)
                .testTag("connect-phone-sheet"),
            Arrangement.spacedBy(16.dp),
        ) {
            Line(
                "For another phone than this one, so that you and your agents can use it from here."
            )
            Way(
                "With a cable",
                "Plug it into $computer, then say yes on the phone to “Allow USB debugging?”",
            )
            if (pairs)
                Way(
                    "Over Wi-Fi",
                    "On the phone, open Settings, Developer options, and turn on “Wireless " +
                        "debugging”. Open it, choose “Pair device with pairing code” and type " +
                        "the code here.",
                ) {
                    PairPhone(desk, form, live)
                }
            Way(
                "The first time",
                "On the phone, open Settings, About phone, and tap “Build number” seven times. " +
                    "Then turn on “USB debugging” in Developer options.",
            )
        }
    }
}

@Composable
private fun Line(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
) = Text(text, modifier, color = color, style = MaterialTheme.typography.bodyMedium)

@Composable
private fun Way(title: String, text: String, under: @Composable ColumnScope.() -> Unit = {}) =
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            title,
            Modifier.semantics { heading() },
            style = MaterialTheme.typography.titleSmall,
        )
        Line(text)
        under()
    }

private val PhonePairing.asks
    get() =
        when (this) {
            PhonePairing.NOT_FOUND ->
                "The phone was not found. Type the address that it shows under the code."
            PhonePairing.PAIRED ->
                "Paired. Now type the address that the page “Wireless debugging” shows."
            PhonePairing.CONNECTED -> null
        }

@Composable
private fun ColumnScope.PairPhone(desk: PhoneDesk, form: PhoneForm, live: Boolean) {
    val step = form.step
    if (step != PhonePairing.PAIRED)
        OutlinedTextField(
            form.code,
            { desk.type(form, it) },
            Modifier.fillMaxWidth().testTag("phone-code"),
            enabled = live,
            readOnly = form.isBusy,
            textStyle = MaterialTheme.typography.titleLarge.copy(fontFamily = FontFamily.Monospace),
            label = { Text("Code") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        )
    step?.asks?.let { asks ->
        Line(
            asks,
            Modifier.padding(top = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
        )
        key(step) { AddressField(desk, form, live) }
        Action(
            if (step == PhonePairing.PAIRED) "Connect" else "Pair",
            "phone-send",
            Modifier.align(Alignment.End).padding(top = 4.dp),
            enabled = live && form.canSend,
            look = Look.FILLED,
        ) {
            desk.send(form)
        }
    }
    val problem = form.problem
    if (form.isBusy || problem != null)
        Line(
            problem?.marked() ?: "Looking for the phone…",
            Modifier.padding(top = 4.dp).testTag("phone-status").semantics {
                liveRegion = LiveRegionMode.Polite
            },
            if (problem != null) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurfaceVariant,
        )
}

@Composable
private fun AddressField(desk: PhoneDesk, form: PhoneForm, live: Boolean) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(focus) { focus.requestFocus() }
    OutlinedTextField(
        form.address,
        { desk.typeAddress(form, it) },
        Modifier.fillMaxWidth().focusRequester(focus).testTag("phone-address"),
        enabled = live,
        readOnly = form.isBusy,
        textStyle = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
        label = { Text("Address") },
        placeholder = { Text("192.168.0.7:37123", fontFamily = FontFamily.Monospace) },
        singleLine = true,
        keyboardOptions =
            KeyboardOptions(
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Uri,
                imeAction = ImeAction.Go,
            ),
        keyboardActions = KeyboardActions(onGo = { desk.send(form) }),
    )
}
