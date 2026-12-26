package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import io.github.wilsonwan.whaleshark.computers.AccessCard
import io.github.wilsonwan.whaleshark.computers.Answering
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Asks the person about the device that has waited longest to be let in. */
@Composable
internal fun AccessDialog(answering: Answering) {
    val card = answering.cards.collectAsState().value.firstOrNull() ?: return
    CoverConversation()
    key(card.id) { CardDialog(card, answering) }
}

@Composable
private fun CardDialog(card: AccessCard, answering: Answering) {
    val guard = rememberAnswerGuard(card.id)
    val there = namesText(card.computers)
    val owner = LocalHub.current
    val desk = owner?.devices
    val status = desk?.status
    var approving by remember { mutableStateOf(false) }
    val failed = card.step == AccessCard.Step.FAILED
    val enabled = card.step == AccessCard.Step.ASKED
    if (enabled && owner != null && desk != null && status != null && desk.hub in card.targets) {
        val picture by owner.computers.picture.collectAsState()
        val names = status.reached(owner.nameOf(desk.hub) ?: desk.hub, picture)
        if (approving) {
            Confirm(
                approvalWords(card.name, names) +
                    "\n\nCheck that it shows ${grouped(card.number)}.",
                "Let in",
                { approving = false },
            ) {
                approving = false
                val members = status.computers.filter { it.on == true }.map { it.computer }
                answering.approveAt(card.id, desk.hub, members) {
                    desk.approve(HubDevice(it.key, it.name, "phone"))
                }
            }
            return
        }
    }
    AlertDialog(
        onDismissRequest = {},
        modifier = Modifier.testTag("access-card"),
        properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false),
        icon = { Icon(LineIcons.monitorSmartphone, contentDescription = null) },
        title = { Text("${card.name} wants to use $there") },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                Arrangement.spacedBy(12.dp),
            ) {
                if (failed)
                    for (one in card.problems) MessageLine(
                        "${card.name} was not let in at ${one.computer}. ${one.message}"
                    )
                else {
                    Box(Modifier.fillMaxWidth(), Alignment.Center) { PairNumber(card.number) }
                    Text(
                        "Let it in only if you asked for this and ${card.name} shows the same number. It can then do everything on $there that you can."
                    )
                    if (enabled && desk != null && status != null && desk.hub in card.targets)
                        Box(Modifier.guarded(guard)) {
                            Action(LET_ALL, "access-hub") { approving = true }
                        }
                    if (guard.covered) MessageLine(COVERED)
                }
            }
        },
        confirmButton = {
            if (failed) Action("Close", "access-close") { answering.dismiss(card.id) }
            else
                Box(Modifier.guarded(guard)) {
                    Action("Let in", "access-let-in", enabled = enabled, look = Look.FILLED) {
                        answering.answer(card.id, true)
                    }
                }
        },
        dismissButton = {
            if (!failed)
                Box(Modifier.guarded(guard)) {
                    Action("Don’t let in", "access-refuse", enabled = enabled) {
                        answering.answer(card.id, false)
                    }
                }
        },
    )
}
