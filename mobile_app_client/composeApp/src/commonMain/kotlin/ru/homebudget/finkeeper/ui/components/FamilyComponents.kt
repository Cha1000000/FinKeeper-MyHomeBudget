package ru.homebudget.finkeeper.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ru.homebudget.finkeeper.data.model.Entitlements
import ru.homebudget.finkeeper.data.model.FamilyMember
import ru.homebudget.finkeeper.data.model.FamilyStatusResponse
import ru.homebudget.finkeeper.data.model.PersonalSharingEntry
import ru.homebudget.finkeeper.data.model.PersonalSharingSettings
import ru.homebudget.finkeeper.data.model.RolePermissionSet
import ru.homebudget.finkeeper.ui.Strings

fun familyRoleLabel(role: String?): String = when (role) {
    "owner" -> Strings.FAMILY_ROLE_OWNER
    "partner" -> Strings.FAMILY_ROLE_PARTNER
    "member" -> Strings.FAMILY_ROLE_MEMBER
    else -> role ?: ""
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VisibilityPickerRow(
    value: String,
    onChange: (String) -> Unit,
    inFamily: Boolean,
    allowFamily: Boolean = true,
    modifier: Modifier = Modifier,
) {
    if (!inFamily) return
    val options = listOf(
        Triple("family", Strings.FAMILY_VIS_FAMILY, allowFamily),
        Triple("personal", Strings.FAMILY_VIS_PERSONAL, true),
        Triple("private", Strings.FAMILY_VIS_PRIVATE, true),
    )

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = Strings.FAMILY_VISIBILITY_LABEL,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
        )
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            options.forEach { (key, label, enabled) ->
                val selected = value == key
                val accent = when (key) {
                    "family" -> Color(0xFF10B981)
                    "personal" -> Color(0xFF6366F1)
                    else -> Color(0xFFF59E0B)
                }
                val bg = if (selected) accent.copy(alpha = 0.18f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)
                val border = if (selected) accent else MaterialTheme.colorScheme.outline.copy(alpha = 0.35f)
                val content = when {
                    !enabled -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
                    selected -> accent
                    else -> MaterialTheme.colorScheme.onSurface
                }
                Surface(
                    onClick = { if (enabled) onChange(key) },
                    enabled = enabled,
                    shape = RoundedCornerShape(percent = 50),
                    color = bg,
                    border = BorderStroke(1.dp, border),
                ) {
                    Text(
                        text = label,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                        color = content,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
        }
    }
}

@Composable
fun VisibilityBadgePill(
    visibility: String?,
    inFamily: Boolean,
    modifier: Modifier = Modifier,
) {
    if (!inFamily) return
    if (visibility == null || visibility == "family") return
    val isPrivate = visibility == "private"
    val color = if (isPrivate) Color(0xFFF59E0B) else Color(0xFF6366F1)
    val label = if (isPrivate) Strings.FAMILY_VIS_PRIVATE else Strings.FAMILY_VIS_PERSONAL
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(percent = 50))
            .background(color.copy(alpha = 0.15f))
            .border(1.dp, color.copy(alpha = 0.35f), RoundedCornerShape(percent = 50))
            .padding(horizontal = 7.dp, vertical = 2.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = color,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
fun AuthorBadgePill(
    authorName: String?,
    inFamily: Boolean,
    modifier: Modifier = Modifier,
) {
    if (!inFamily || authorName.isNullOrBlank()) return
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(percent = 50))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f))
            .padding(horizontal = 7.dp, vertical = 2.dp),
    ) {
        Text(
            text = authorName,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FamilySettingsSection(
    family: FamilyStatusResponse,
    entitlements: Entitlements,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    isBusy: Boolean,
    onOpenPaywall: (String) -> Unit,
    onCreateGroup: (String) -> Unit,
    onJoinByCode: (String) -> Unit,
    onUpdateGroupSettings: (name: String?, hiddenTotalsMode: String?) -> Unit,
    onUpdateRolePermissions: (role: String, perms: RolePermissionSet) -> Unit,
    onUpdateMemberRole: (memberUserId: Int, role: String) -> Unit,
    onRemoveMember: (memberUserId: Int) -> Unit,
    onUpdatePersonalSharing: (PersonalSharingSettings) -> Unit,
    onCreateInvite: (role: String) -> Unit,
    onRevokeInvite: (inviteId: Int) -> Unit,
    onLeaveGroup: () -> Unit,
    onDissolveGroup: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    val emerald = Color(0xFF10B981)
    val indigo = Color(0xFF6366F1)

    val summary = if (family.inFamily && family.group != null) {
        Strings.FAMILY_SUMMARY_GROUP_FORMAT
            .replace("%1\$s", family.group.name)
            .replace("%2\$d", family.members.size.toString())
            .replace("%3\$d", family.group.maxMembers.toString())
            .replace("%4\$s", familyRoleLabel(family.role))
    } else {
        Strings.FAMILY_SUMMARY_SOLO
    }

    var newGroupName by remember { mutableStateOf(Strings.FAMILY_GROUP_NAME_DEFAULT) }
    var joinCode by remember { mutableStateOf("") }
    var copiedCode by remember { mutableStateOf<String?>(null) }
    var removeCandidate by remember { mutableStateOf<FamilyMember?>(null) }
    var showLeaveConfirm by remember { mutableStateOf(false) }
    var showDissolveConfirm by remember { mutableStateOf(false) }

    CollapsibleGlassyCard(
        title = Strings.FAMILY_SECTION_TITLE,
        expanded = expanded,
        onExpandedChange = onExpandedChange,
        summary = summary,
        highlightColor = emerald,
    ) {
        if (!family.inFamily || family.group == null) {
            // Соло-состояние: создание группы (PRO) или вступление по коду (доступно всем)
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    IconFamilyGroupGlass(color = emerald, size = 20.dp)
                    Text(
                        text = Strings.FAMILY_CREATE_TITLE,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f),
                    )
                    if (!entitlements.features.familyAccess) {
                        ProPillBadge(text = "PRO")
                    }
                }
                Text(
                    text = Strings.FAMILY_CREATE_DESC,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                AppTextField(
                    value = newGroupName,
                    onValueChange = { newGroupName = it },
                    label = Strings.FAMILY_GROUP_NAME_LABEL,
                )
                AppButton(
                    text = Strings.FAMILY_CREATE_BUTTON,
                    onClick = {
                        if (entitlements.features.familyAccess) {
                            onCreateGroup(newGroupName)
                        } else {
                            onOpenPaywall("familyAccess")
                        }
                    },
                    enabled = !isBusy && newGroupName.isNotBlank(),
                    isLoading = isBusy,
                    containerColor = emerald,
                    contentColor = Color.White,
                    style = GlassyButtonStyle.Glassy,
                )

                HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.25f))

                Text(
                    text = Strings.FAMILY_JOIN_TITLE,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = Strings.FAMILY_JOIN_DESC,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                AppTextField(
                    value = joinCode,
                    onValueChange = { joinCode = it.uppercase() },
                    label = Strings.FAMILY_INVITE_CODE_LABEL,
                )
                AppButton(
                    text = Strings.FAMILY_JOIN_BUTTON,
                    onClick = {
                        val c = joinCode.trim()
                        if (c.isNotBlank()) {
                            onJoinByCode(c)
                            joinCode = ""
                        }
                    },
                    enabled = !isBusy && joinCode.trim().length >= 6,
                    isLoading = isBusy,
                    containerColor = indigo,
                    contentColor = Color.White,
                    style = GlassyButtonStyle.Glassy,
                )
            }
        } else {
            val group = family.group
            val otherMembers = remember(family.members) { family.members.filter { !it.isCurrentUser } }
            var editGroupName by remember(group.name) { mutableStateOf(group.name) }
            var editHiddenMode by remember(group.hiddenTotalsMode) { mutableStateOf(group.hiddenTotalsMode) }
            var inviteRole by remember { mutableStateOf("partner") }
            var permTabRole by remember { mutableStateOf("partner") }
            var draftPartnerPerms by remember(group.rolePermissions.partner) { mutableStateOf(group.rolePermissions.partner) }
            var draftMemberPerms by remember(group.rolePermissions.member) { mutableStateOf(group.rolePermissions.member) }
            var draftSharing by remember(family.personalSharing) { mutableStateOf(family.personalSharing) }

            LaunchedEffect(family.personalSharing) {
                draftSharing = family.personalSharing
            }

            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                // Шапка группы
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    IconFamilyGroupGlass(color = emerald, size = 22.dp)
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = group.name,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        if (entitlements.inheritedFromFamily && !entitlements.familyOwnerName.isNullOrBlank()) {
                            Text(
                                text = Strings.PRO_INHERITED_FAMILY_FORMAT.replace("%1\$s", entitlements.familyOwnerName),
                                style = MaterialTheme.typography.labelSmall,
                                color = emerald,
                            )
                        }
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(percent = 50))
                            .background(emerald.copy(alpha = 0.16f))
                            .padding(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text(
                            text = familyRoleLabel(family.role),
                            style = MaterialTheme.typography.labelSmall,
                            color = emerald,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }

                // Список участников
                Text(
                    text = "${Strings.FAMILY_MEMBERS_TITLE} (${family.members.size}/${group.maxMembers})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    family.members.forEach { member ->
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.2f)),
                        ) {
                            Column(
                                modifier = Modifier.padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        text = member.username,
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        modifier = Modifier.weight(1f),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (member.isCurrentUser) {
                                        Text(
                                            text = Strings.FAMILY_YOU_BADGE,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = emerald,
                                            maxLines = 1,
                                            softWrap = false,
                                        )
                                    }
                                    Text(
                                        text = familyRoleLabel(member.role),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        softWrap = false,
                                    )
                                }
                                if (family.isOwner && !member.isCurrentUser) {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        listOf("partner" to Strings.FAMILY_ROLE_PARTNER, "member" to Strings.FAMILY_ROLE_MEMBER).forEach { (rKey, rLabel) ->
                                            val active = member.role == rKey
                                            CompactPillOption(
                                                label = rLabel,
                                                selected = active,
                                                accent = emerald,
                                                enabled = !isBusy && !active,
                                                onClick = { onUpdateMemberRole(member.userId, rKey) },
                                            )
                                        }
                                        TextButton(
                                            onClick = { removeCandidate = member },
                                            enabled = !isBusy,
                                        ) {
                                            Text(
                                                text = Strings.FAMILY_REMOVE_MEMBER,
                                                color = MaterialTheme.colorScheme.error,
                                                style = MaterialTheme.typography.labelMedium,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Блоки владельца: коды, настройки итогов, матрица прав ролей
                if (family.isOwner) {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.25f))

                    // Инвайты
                    Text(
                        text = Strings.FAMILY_INVITES_TITLE,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        CompactPillOption(
                            label = Strings.FAMILY_ROLE_PARTNER,
                            selected = inviteRole == "partner",
                            accent = emerald,
                            onClick = { inviteRole = "partner" },
                        )
                        CompactPillOption(
                            label = Strings.FAMILY_ROLE_MEMBER,
                            selected = inviteRole == "member",
                            accent = emerald,
                            onClick = { inviteRole = "member" },
                        )
                    }
                    AppButton(
                        text = Strings.FAMILY_INVITE_CREATE_BUTTON,
                        onClick = { onCreateInvite(inviteRole) },
                        enabled = !isBusy && family.members.size < group.maxMembers,
                        isLoading = isBusy,
                        containerColor = emerald,
                        contentColor = Color.White,
                        style = GlassyButtonStyle.Glassy,
                    )
                    if (family.invites.isEmpty()) {
                        Text(
                            text = Strings.FAMILY_INVITE_EMPTY,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            family.invites.forEach { inv ->
                                Surface(
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(10.dp),
                                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = inv.code,
                                                style = MaterialTheme.typography.bodyMedium,
                                                fontWeight = FontWeight.Bold,
                                                color = MaterialTheme.colorScheme.onSurface,
                                            )
                                            Text(
                                                text = familyRoleLabel(inv.role),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        TextButton(onClick = {
                                            clipboard.setText(AnnotatedString(inv.code))
                                            copiedCode = inv.code
                                        }) {
                                            Text(
                                                text = if (copiedCode == inv.code) Strings.FAMILY_INVITE_COPIED else Strings.FAMILY_INVITE_COPY,
                                                style = MaterialTheme.typography.labelMedium,
                                            )
                                        }
                                        TextButton(
                                            onClick = { onRevokeInvite(inv.id) },
                                            enabled = !isBusy,
                                        ) {
                                            Text(
                                                text = Strings.FAMILY_INVITE_REVOKE,
                                                color = MaterialTheme.colorScheme.error,
                                                style = MaterialTheme.typography.labelMedium,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.25f))

                    // Настройки группы + режим подсчёта скрытых записей
                    Text(
                        text = Strings.FAMILY_GROUP_SETTINGS_TITLE,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    AppTextField(
                        value = editGroupName,
                        onValueChange = { editGroupName = it },
                        label = Strings.FAMILY_GROUP_NAME_LABEL,
                    )
                    Text(
                        text = Strings.FAMILY_HIDDEN_TOTALS_TITLE,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        HiddenModeOption(
                            title = Strings.FAMILY_HIDDEN_MODE_EXCLUDE,
                            subtitle = Strings.FAMILY_HIDDEN_MODE_EXCLUDE_HINT,
                            selected = editHiddenMode == "exclude",
                            accent = emerald,
                            onClick = { editHiddenMode = "exclude" },
                        )
                        HiddenModeOption(
                            title = Strings.FAMILY_HIDDEN_MODE_MASKED,
                            subtitle = Strings.FAMILY_HIDDEN_MODE_MASKED_HINT,
                            selected = editHiddenMode == "masked_row",
                            accent = emerald,
                            onClick = { editHiddenMode = "masked_row" },
                        )
                    }
                    AppButton(
                        text = Strings.FAMILY_SAVE_GROUP_SETTINGS,
                        onClick = { onUpdateGroupSettings(editGroupName.trim(), editHiddenMode) },
                        enabled = !isBusy && editGroupName.isNotBlank(),
                        isLoading = isBusy,
                        containerColor = emerald,
                        contentColor = Color.White,
                        style = GlassyButtonStyle.Glassy,
                    )

                    HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.25f))

                    // Матрица прав ролей
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        IconRoleShieldGlass(color = emerald, size = 18.dp)
                        Text(
                            text = Strings.FAMILY_ROLE_PERMS_TITLE,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        CompactPillOption(
                            label = Strings.FAMILY_ROLE_PARTNER,
                            selected = permTabRole == "partner",
                            accent = emerald,
                            onClick = { permTabRole = "partner" },
                        )
                        CompactPillOption(
                            label = Strings.FAMILY_ROLE_MEMBER,
                            selected = permTabRole == "member",
                            accent = emerald,
                            onClick = { permTabRole = "member" },
                        )
                    }
                    val currentDraft = if (permTabRole == "partner") draftPartnerPerms else draftMemberPerms
                    val updateDraft: (RolePermissionSet) -> Unit = { updated ->
                        if (permTabRole == "partner") draftPartnerPerms = updated else draftMemberPerms = updated
                    }
                    RoleScopeSelector(
                        label = Strings.FAMILY_PERM_EXPENSES_VIEW,
                        value = currentDraft.expensesView,
                        onChange = { updateDraft(currentDraft.copy(expensesView = it)) },
                        accent = emerald,
                    )
                    RoleScopeSelector(
                        label = Strings.FAMILY_PERM_INCOMES_VIEW,
                        value = currentDraft.incomesView,
                        onChange = { updateDraft(currentDraft.copy(incomesView = it)) },
                        accent = emerald,
                    )
                    RoleScopeSelector(
                        label = Strings.FAMILY_PERM_EDIT_SCOPE,
                        value = currentDraft.editDeleteScope,
                        onChange = { updateDraft(currentDraft.copy(editDeleteScope = it)) },
                        accent = emerald,
                    )
                    RoleBooleanToggle(
                        label = Strings.FAMILY_PERM_SAVINGS_VIEW,
                        checked = currentDraft.savingsView,
                        onCheckedChange = { updateDraft(currentDraft.copy(savingsView = it)) },
                    )
                    RoleBooleanToggle(
                        label = Strings.FAMILY_PERM_CAN_ADD_EXPENSES,
                        checked = currentDraft.canAddExpenses,
                        onCheckedChange = { updateDraft(currentDraft.copy(canAddExpenses = it)) },
                    )
                    RoleBooleanToggle(
                        label = Strings.FAMILY_PERM_CAN_ADD_INCOMES,
                        checked = currentDraft.canAddIncomes,
                        onCheckedChange = { updateDraft(currentDraft.copy(canAddIncomes = it)) },
                    )
                    RoleBooleanToggle(
                        label = Strings.FAMILY_PERM_MANAGE_CATEGORIES,
                        checked = currentDraft.canManageCategoriesAndBudgets,
                        onCheckedChange = { updateDraft(currentDraft.copy(canManageCategoriesAndBudgets = it)) },
                    )
                    RoleBooleanToggle(
                        label = Strings.FAMILY_PERM_MANAGE_SAVINGS,
                        checked = currentDraft.canManageSavingsAndPlanned,
                        onCheckedChange = { updateDraft(currentDraft.copy(canManageSavingsAndPlanned = it)) },
                    )
                    AppButton(
                        text = Strings.FAMILY_SAVE_ROLE_PERMS,
                        onClick = { onUpdateRolePermissions(permTabRole, currentDraft) },
                        enabled = !isBusy,
                        isLoading = isBusy,
                        containerColor = emerald,
                        contentColor = Color.White,
                        style = GlassyButtonStyle.Glassy,
                    )
                }

                // Блок Б: Мои личные финансы и видимость для семьи (для ВСЕХ участников)
                HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.25f))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    IconPrivacyEyeGlass(color = indigo, size = 18.dp)
                    Text(
                        text = Strings.FAMILY_PERSONAL_SHARING_TITLE,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f),
                    )
                }
                Text(
                    text = Strings.FAMILY_PERSONAL_SHARING_DESC,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                PersonalSharingRow(
                    label = Strings.FAMILY_SHARING_CATEGORIES,
                    entry = draftSharing.categories,
                    otherMembers = otherMembers,
                    accent = indigo,
                    onChange = { draftSharing = draftSharing.copy(categories = it) },
                )
                PersonalSharingRow(
                    label = Strings.FAMILY_SHARING_INCOMES,
                    entry = draftSharing.incomes,
                    otherMembers = otherMembers,
                    accent = indigo,
                    onChange = { draftSharing = draftSharing.copy(incomes = it) },
                )
                PersonalSharingRow(
                    label = Strings.FAMILY_SHARING_EXPENSES,
                    entry = draftSharing.expenses,
                    otherMembers = otherMembers,
                    accent = indigo,
                    onChange = { draftSharing = draftSharing.copy(expenses = it) },
                )
                PersonalSharingRow(
                    label = Strings.FAMILY_SHARING_SAVINGS,
                    entry = draftSharing.savings,
                    otherMembers = otherMembers,
                    accent = indigo,
                    onChange = { draftSharing = draftSharing.copy(savings = it) },
                )
                AppButton(
                    text = Strings.FAMILY_SAVE_PERSONAL_SHARING,
                    onClick = { onUpdatePersonalSharing(draftSharing) },
                    enabled = !isBusy,
                    isLoading = isBusy,
                    containerColor = indigo,
                    contentColor = Color.White,
                    style = GlassyButtonStyle.Glassy,
                )

                // Выход / Роспуск
                HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.25f))
                AppButton(
                    text = if (family.isOwner) Strings.FAMILY_DISSOLVE_BUTTON else Strings.FAMILY_LEAVE_BUTTON,
                    onClick = {
                        if (family.isOwner) showDissolveConfirm = true else showLeaveConfirm = true
                    },
                    enabled = !isBusy,
                    containerColor = MaterialTheme.colorScheme.error,
                    contentColor = Color.White,
                    style = GlassyButtonStyle.Glassy,
                )
            }
        }
    }

    removeCandidate?.let { member ->
        ConfirmDialog(
            title = Strings.FAMILY_REMOVE_MEMBER,
            message = Strings.FAMILY_REMOVE_MEMBER_CONFIRM.replace("%1\$s", member.username),
            onConfirm = {
                onRemoveMember(member.userId)
                removeCandidate = null
            },
            onDismiss = { removeCandidate = null },
            isDestructive = true,
        )
    }

    if (showLeaveConfirm) {
        ConfirmDialog(
            title = Strings.FAMILY_LEAVE_BUTTON,
            message = Strings.FAMILY_LEAVE_CONFIRM,
            onConfirm = {
                onLeaveGroup()
                showLeaveConfirm = false
            },
            onDismiss = { showLeaveConfirm = false },
            isDestructive = true,
        )
    }

    if (showDissolveConfirm) {
        ConfirmDialog(
            title = Strings.FAMILY_DISSOLVE_BUTTON,
            message = Strings.FAMILY_DISSOLVE_CONFIRM,
            onConfirm = {
                onDissolveGroup()
                showDissolveConfirm = false
            },
            onDismiss = { showDissolveConfirm = false },
            isDestructive = true,
        )
    }
}

@Composable
private fun CompactPillOption(
    label: String,
    selected: Boolean,
    accent: Color,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(percent = 50),
        color = if (selected) accent.copy(alpha = 0.18f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f),
        border = BorderStroke(1.dp, if (selected) accent else MaterialTheme.colorScheme.outline.copy(alpha = 0.3f)),
    ) {
        Text(
            text = label,
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
            style = MaterialTheme.typography.labelMedium,
            color = if (selected) accent else MaterialTheme.colorScheme.onSurface,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
private fun HiddenModeOption(
    title: String,
    subtitle: String,
    selected: Boolean,
    accent: Color,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = if (selected) accent.copy(alpha = 0.12f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f),
        border = BorderStroke(1.dp, if (selected) accent else MaterialTheme.colorScheme.outline.copy(alpha = 0.25f)),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (selected) accent else MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RoleScopeSelector(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    accent: Color,
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            listOf(
                "all" to Strings.FAMILY_PERM_SCOPE_ALL,
                "own" to Strings.FAMILY_PERM_SCOPE_OWN,
                "none" to Strings.FAMILY_PERM_SCOPE_NONE,
            ).forEach { (key, title) ->
                CompactPillOption(
                    label = title,
                    selected = value == key,
                    accent = accent,
                    onClick = { onChange(key) },
                )
            }
        }
    }
}

@Composable
private fun RoleBooleanToggle(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onCheckedChange(!checked) }
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f).padding(end = 8.dp),
        )
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PersonalSharingRow(
    label: String,
    entry: PersonalSharingEntry,
    otherMembers: List<FamilyMember>,
    accent: Color,
    onChange: (PersonalSharingEntry) -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                listOf(
                    "none" to Strings.FAMILY_SHARING_NONE,
                    "selected" to Strings.FAMILY_SHARING_SELECTED,
                    "all" to Strings.FAMILY_SHARING_ALL,
                ).forEach { (modeKey, modeTitle) ->
                    CompactPillOption(
                        label = modeTitle,
                        selected = entry.mode == modeKey,
                        accent = accent,
                        onClick = {
                            onChange(
                                entry.copy(
                                    mode = modeKey,
                                    allowedUserIds = if (modeKey == "selected") entry.allowedUserIds else emptyList(),
                                ),
                            )
                        },
                    )
                }
            }
            if (entry.mode == "selected" && otherMembers.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    otherMembers.forEach { member ->
                        val isAllowed = member.userId in entry.allowedUserIds
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable {
                                    val next = if (isAllowed) {
                                        entry.allowedUserIds.filterNot { it == member.userId }
                                    } else {
                                        entry.allowedUserIds + member.userId
                                    }
                                    onChange(entry.copy(allowedUserIds = next))
                                }
                                .padding(end = 6.dp),
                        ) {
                            Checkbox(
                                checked = isAllowed,
                                onCheckedChange = { checked ->
                                    val next = if (checked) {
                                        (entry.allowedUserIds + member.userId).distinct()
                                    } else {
                                        entry.allowedUserIds.filterNot { it == member.userId }
                                    }
                                    onChange(entry.copy(allowedUserIds = next))
                                },
                            )
                            Text(
                                text = member.username,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
            }
        }
    }
}
