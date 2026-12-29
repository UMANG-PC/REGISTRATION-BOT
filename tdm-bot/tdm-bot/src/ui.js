// All embeds, buttons, menus and modals.
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, LabelBuilder, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, escapeMarkdown,
} = require('discord.js');
const { QUEUES } = require('./queues');
const { FORMS } = require('./forms');

const COLORS = { main: 0xf2a900, pending: 0xfee75c, approved: 0x57f287, rejected: 0xed4245, removed: 0x747f8d };
const STATUS = { pending: '🟡 Pending', approved: '✅ Approved', rejected: '❌ Rejected', removed: '🗑️ Removed' };

const button = (id, label, style = ButtonStyle.Primary, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
const row = (...parts) => new ActionRowBuilder().addComponents(...parts);
const safe = (value) => escapeMarkdown(String(value));
const displayName = (reg) => safe(reg.team_name || reg.players[0].name);
const feeText = (fee) => (fee > 0 ? `₹${fee}` : 'Free');

function fit(lines, max = 3900) {
  const out = [];
  let size = 0;
  for (let i = 0; i < lines.length; i++) {
    size += lines[i].length + 1;
    if (size > max) { out.push(`…and ${lines.length - i} more`); break; }
    out.push(lines[i]);
  }
  return out.join('\n');
}

function slotLine(store, g, q) {
  const cfg = store.queue(g, q);
  const left = store.remaining(g, q);
  const state = !cfg.is_open ? '🔴 Closed' : left === 0 ? '⛔ Full' : '🟢 Open';
  const fee = QUEUES[q].type === 'free' ? 'Free' : QUEUES[q].type === 'paid' && !cfg.entry_fee ? 'Fee not set' : feeText(cfg.entry_fee);
  return `**${QUEUES[q].label}** ${state}\n${cfg.slot_limit ? `${left}/${cfg.slot_limit} slots left` : `${store.used(g, q)} registered • no limit`} • ${fee}`;
}

function panel(store, g) {
  const embed = new EmbedBuilder()
    .setColor(COLORS.main)
    .setTitle('🎮 TDM Registration')
    .setDescription('Choose a match type below. Registration is open 24/7.')
    .setFooter({ text: 'Tap a category to register' });
  return {
    embeds: [embed],
    components: [
      row(button('tdm:cat:1v1', '1v1 TDM'), button('tdm:cat:2v2', '2v2 TDM'), button('tdm:cat:4v4', '4v4 TDM', ButtonStyle.Success)),
      row(button('tdm:status', '📋 My Registration Status', ButtonStyle.Secondary)),
    ],
  };
}

function typeChooser(store, g, format) {
  const queues = [`${format}_free`, `${format}_paid`];
  const buttons = queues.map((q) => {
    const available = store.queue(g, q).is_open && store.remaining(g, q) > 0;
    return button(`tdm:start:${q}`, QUEUES[q].type.toUpperCase(),
      QUEUES[q].type === 'free' ? ButtonStyle.Success : ButtonStyle.Primary, !available);
  });
  return { content: `**${format} TDM**: choose an entry type\n\n${queues.map((q) => slotLine(store, g, q)).join('\n\n')}`, components: [row(...buttons)] };
}

function formModal(q, step, values = {}) {
  const fields = FORMS[QUEUES[q].format][step];
  const modal = new ModalBuilder()
    .setCustomId(`tdm:m:${q}:${step}`)
    .setTitle(`${QUEUES[q].label} Registration${FORMS[QUEUES[q].format].length > 1 ? ` (${step + 1}/2)` : ''}`);
  modal.addLabelComponents(...fields.map((f) => {
    const input = new TextInputBuilder()
      .setCustomId(f.key)
      .setStyle(TextInputStyle.Short)
      .setRequired(!f.optional)
      .setMaxLength(f.kind === 'name' ? 32 : 60);
    if (f.kind === 'player') input.setPlaceholder('Ravi, 5123456789');
    if (f.kind === 'bgmi') input.setPlaceholder('5123456789');
    if (values[f.key]) input.setValue(values[f.key]);
    return new LabelBuilder().setLabel(f.label).setTextInputComponent(input);
  }));
  return modal;
}

const playerLines = (players) => players.map((p) => `**${p.role}:** ${safe(p.name)} • \`${p.bgmi}\``).join('\n');

function details(entry) {
  return [entry.teamName ? `**Team:** ${safe(entry.teamName)}` : null, playerLines(entry.players), `**Discord ID:** \`${entry.discordId}\``]
    .filter(Boolean).join('\n');
}

const editButtons = (q) => FORMS[QUEUES[q].format].map((_, step, all) =>
  button(`tdm:edit:${q}:${step}`, all.length > 1 ? `Edit step ${step + 1}` : 'Edit', ButtonStyle.Secondary));
const cancelButton = (q) => button(`tdm:cancel:${q}`, 'Cancel', ButtonStyle.Danger);

function preview(q, entry, cfg, note) {
  const fee = cfg.entry_fee > 0 ? `\n**Entry fee:** ₹${cfg.entry_fee}` : '';
  return {
    content: note || 'Check your details, then confirm.',
    embeds: [new EmbedBuilder().setColor(COLORS.main).setTitle(`${QUEUES[q].label}: Preview`).setDescription(details(entry) + fee)],
    components: [row(button(`tdm:confirm:${q}`, '✅ Confirm Registration', ButtonStyle.Success), ...editButtons(q), cancelButton(q))],
  };
}

function receipt(reg, cfg) {
  const lines = [`**Registration ID:** \`${reg.reg_id}\``, `**Status:** ${STATUS[reg.status]}`, '', details({ teamName: reg.team_name, players: reg.players, discordId: reg.discord_id })];
  if (reg.fee > 0) {
    lines.push('', `**Entry fee:** ₹${reg.fee}`, cfg.payment_info ? `**Payment:** ${safe(cfg.payment_info)}` : 'An admin will tell you how to pay.', 'Quote your Registration ID. Never share an OTP or PIN.');
  }
  return new EmbedBuilder().setColor(COLORS[reg.status]).setTitle(`${QUEUES[reg.queue].label} Registration`).setDescription(lines.join('\n'));
}

function reviewCard(reg) {
  const embed = new EmbedBuilder()
    .setColor(COLORS[reg.status])
    .setTitle(`${QUEUES[reg.queue].label} • ${reg.reg_id}`)
    .setDescription([
      `**Status:** ${STATUS[reg.status]}`, `**Submitted by:** <@${reg.user_id}>`,
      reg.fee > 0 ? `**Entry fee:** ₹${reg.fee} (verify payment before approving)` : null, '',
      details({ teamName: reg.team_name, players: reg.players, discordId: reg.discord_id }),
      reg.reviewed_by ? `\n**Reviewed by:** <@${reg.reviewed_by}>` : null,
      reg.reason ? `**Reason:** ${safe(reg.reason)}` : null,
    ].filter((x) => x !== null).join('\n'))
    .setTimestamp(reg.created_at);
  const components = reg.status === 'pending'
    ? [row(button(`tdm:approve:${reg.reg_id}`, 'Approve', ButtonStyle.Success), button(`tdm:reject:${reg.reg_id}`, 'Reject', ButtonStyle.Danger))]
    : [];
  return { embeds: [embed], components };
}

function rejectModal(regId) {
  return new ModalBuilder().setCustomId(`tdm:rejectm:${regId}`).setTitle(`Reject ${regId}`)
    .addLabelComponents(new LabelBuilder().setLabel('Reason (optional)').setTextInputComponent(
      new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(200)));
}

/** Where an approved entry stands in matchmaking. */
function queueState(store, reg) {
  if (reg.status !== 'approved') return '';
  const found = store.opponentOf(reg);
  return found ? `⚔️ Match #${found.number} vs ${displayName(found.opponent)}` : '⏳ Waiting in queue for an opponent';
}

function pairingEmbed(pair) {
  return new EmbedBuilder().setColor(COLORS.main).setTitle(`⚔️ ${QUEUES[pair.queue].label}: Match #${pair.number}`)
    .setDescription(`**${displayName(pair.a)}**\nvs\n**${displayName(pair.b)}**`);
}

const HISTORY = { started: ['🟢 Started', COLORS.approved], finished: ['✅ Finished', COLORS.main], cancelled: ['❌ Cancelled', COLORS.rejected] };

/** One history record per match, with running totals for the category. */
function historyEntry(store, pair, event) {
  const g = pair.a.guild_id;
  const count = (r) => r.players.filter((p) => p.role !== 'Substitute').length;
  const stats = store.stats(g, pair.queue);
  const [label, color] = HISTORY[event];
  return {
    embeds: [new EmbedBuilder().setColor(color).setTitle(`${label}: ${QUEUES[pair.queue].label} Match #${pair.number}`)
      .setDescription([
        `**${displayName(pair.a)}** (${count(pair.a)}) vs **${displayName(pair.b)}** (${count(pair.b)})`,
        `**Players in this match:** ${count(pair.a) + count(pair.b)}`,
        `**Entries:** \`${pair.a.reg_id}\`, \`${pair.b.reg_id}\``,
      ].join('\n'))
      .setFooter({ text: `${QUEUES[pair.queue].label} total: ${stats.matches} matches • ${stats.players} players` })
      .setTimestamp()],
  };
}

/** Public list: names and status only, no BGMI or Discord IDs. */
function publicList(store, g, q) {
  const cfg = store.queue(g, q);
  const regs = store.list(g, q).filter((r) => r.status !== 'rejected');
  return {
    embeds: [new EmbedBuilder().setColor(COLORS.main).setTitle(`${QUEUES[q].label} Registrations (Round ${cfg.round})`)
      .setDescription(fit(regs.map((r, i) => `${i + 1}. **${displayName(r)}** ${queueState(store, r) || STATUS[r.status]}`)) || 'No registrations yet.')
      .setFooter({ text: cfg.slot_limit ? `${store.remaining(g, q)}/${cfg.slot_limit} slots left` : `${regs.length} registered • no limit` })],
  };
}

function adminList(store, g, q, page = 0) {
  const regs = store.list(g, q);
  const pages = Math.max(1, Math.ceil(regs.length / 10));
  const current = Math.min(Math.max(page, 0), pages - 1);
  const slice = regs.slice(current * 10, current * 10 + 10);
  const embed = new EmbedBuilder().setColor(COLORS.main).setTitle(`${QUEUES[q].label}: ${regs.length} registration(s)`)
    .setDescription(slice.map((r) => `\`${r.reg_id}\` ${displayName(r)} ${STATUS[r.status]}`).join('\n') || 'No registrations in this round.')
    .setFooter({ text: `Page ${current + 1}/${pages} • Round ${store.queue(g, q).round}` });
  const components = [];
  if (slice.length) {
    components.push(row(new StringSelectMenuBuilder().setCustomId('tdm:pick').setPlaceholder('Open a registration')
      .addOptions(slice.map((r) => ({ label: (r.team_name || r.players[0].name).slice(0, 100), description: `${r.reg_id} • ${r.status}`, value: r.reg_id })))));
  }
  if (pages > 1) {
    components.push(row(
      button(`tdm:page:${q}:${current - 1}`, '◀ Previous', ButtonStyle.Secondary, current === 0),
      button(`tdm:page:${q}:${current + 1}`, 'Next ▶', ButtonStyle.Secondary, current === pages - 1)));
  }
  return { embeds: [embed], components };
}

function announcement(match, regs) {
  const unix = Math.floor(match.starts_at / 1000);
  return new EmbedBuilder().setColor(COLORS.main).setTitle(`📢 ${QUEUES[match.queue].label}: ${safe(match.title)}`)
    .setDescription([
      `**Time:** <t:${unix}:F> (<t:${unix}:R>)`,
      match.map ? `**Map:** ${safe(match.map)}` : null,
      match.notes ? `**Notes:** ${safe(match.notes)}` : null,
      '', `**Approved entries (${regs.length}):**`,
      fit(regs.map((r, i) => `${i + 1}. ${displayName(r)}`), 3000),
    ].filter((x) => x !== null).join('\n'))
    .setFooter({ text: `Match #${match.id}` });
}

module.exports = {
  STATUS, button, row, safe, panel, typeChooser, formModal, preview, receipt, reviewCard, rejectModal,
  publicList, adminList, announcement, queueState, pairingEmbed, historyEntry, editButtons, cancelButton, slotLine,
};
