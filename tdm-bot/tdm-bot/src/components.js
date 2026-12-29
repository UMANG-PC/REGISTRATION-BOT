// Buttons, select menus and modals. Everything is routed by customId and state
// lives in the database, so old panels keep working after a restart.
const { MessageFlags } = require('discord.js');
const ui = require('./ui');
const notify = require('./notify');
const { QUEUES } = require('./queues');
const { FORMS, validate, normalise } = require('./forms');
const { UserError } = require('./db');
const { isAdmin } = require('./permissions');

const ephemeral = (payload) => ({ ...payload, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const replace = (payload) => ({ content: '', embeds: [], components: [], ...payload });

function assertAvailable(store, g, q) {
  const cfg = store.queue(g, q);
  if (!cfg.is_open) throw new UserError(`${QUEUES[q].label} registration is closed.`);
  if (store.remaining(g, q) === 0) throw new UserError(`${QUEUES[q].label} slots are full.`);
  return cfg;
}

function openForm(i, store, q, step) {
  assertAvailable(store, i.guildId, q);
  const draft = store.draft(i.guildId, i.user.id, q);
  return i.showModal(ui.formModal(q, step, { discord: i.user.id, ...draft?.values }));
}

async function submitForm(i, store, q, step) {
  const g = i.guildId;
  const cfg = assertAvailable(store, g, q);
  const { format } = QUEUES[q];
  const values = { ...store.draft(g, i.user.id, q)?.values };
  for (const field of FORMS[format][step]) values[field.key] = i.fields.getTextInputValue(field.key).trim();
  store.saveDraft(g, i.user.id, q, { values, fee: cfg.entry_fee });

  if (format === '4v4' && step === 0 && !values.p4) {
    return i.reply(ephemeral({
      content: 'Step 1 saved. Now add Player 4 and the optional substitute.',
      components: [ui.row(ui.button(`tdm:edit:${q}:1`, 'Continue to step 2 ▶'), ui.cancelButton(q))],
    }));
  }
  const errors = validate(format, values);
  if (errors.length) {
    return i.reply(ephemeral({
      content: `Please fix:\n• ${errors.join('\n• ')}`,
      components: [ui.row(...ui.editButtons(q), ui.cancelButton(q))],
    }));
  }
  return i.reply(ephemeral(ui.preview(q, normalise(format, values), cfg)));
}

async function confirm(i, store, q) {
  const g = i.guildId;
  const draft = store.draft(g, i.user.id, q);
  if (!draft) throw new UserError('This form was already submitted or cancelled. Check "My Registration Status".');
  const { format } = QUEUES[q];
  if (validate(format, draft.values).length) throw new UserError('The form is incomplete. Tap Edit to finish it.');
  const entry = normalise(format, draft.values);
  const cfg = store.queue(g, q);
  if (draft.fee !== cfg.entry_fee) {
    store.saveDraft(g, i.user.id, q, { ...draft, fee: cfg.entry_fee });
    return i.update(replace(ui.preview(q, entry, cfg, '⚠️ The entry fee changed. Check it and confirm again.')));
  }
  const reg = store.register(g, q, i.user.id, entry);
  store.deleteDraft(g, i.user.id, q);
  const receipt = ui.receipt(reg, cfg);
  await i.update(replace({ content: '🎉 Registration submitted! Save your Registration ID.', embeds: [receipt] }));
  await notify.dm(i.client, i.user.id, { embeds: [receipt] });
  await notify.matchmake(i.client, store, g, q); // only pairs if already approved
  await Promise.all([
    notify.refresh(i.client, store, g, q),
    notify.reviewMessage(i.client, store, reg),
  ]);
}

function showStatus(i, store) {
  const regs = store.mine(i.guildId, i.user.id);
  const text = regs.map((r) => [
    `**${QUEUES[r.queue].label}** \`${r.reg_id}\``,
    `${ui.STATUS[r.status]}${r.reason ? ` (${ui.safe(r.reason)})` : ''}`,
    ui.queueState(store, r),
  ].filter(Boolean).join('\n')).join('\n\n');
  return i.reply(ephemeral({ content: text || 'You have no registrations in the current round.' }));
}

async function review(i, store, regId, status, reason) {
  const reg = store.setStatus(i.guildId, regId, status, i.user.id, reason);
  await i.reply(ephemeral({ content: `\`${reg.reg_id}\` ${ui.STATUS[reg.status]}.` }));
  await notify.statusChanged(i.client, store, reg);
}

const ADMIN_ACTIONS = new Set(['approve', 'reject', 'rejectm', 'pick', 'page']);

async function handleComponent(i, store) {
  const [prefix, action, arg, extra] = i.customId.split(':');
  if (prefix !== 'tdm' || !i.guildId) return;
  if (ADMIN_ACTIONS.has(action) && !isAdmin(i, store)) throw new UserError('Only TDM admins can do that.');
  const g = i.guildId;

  switch (action) {
    case 'cat':
      return i.reply(ephemeral(ui.typeChooser(store, g, arg)));
    case 'start':
      return openForm(i, store, arg, 0);
    case 'edit':
      return openForm(i, store, arg, Number(extra));
    case 'm':
      return submitForm(i, store, arg, Number(extra));
    case 'confirm':
      return confirm(i, store, arg);
    case 'cancel':
      store.deleteDraft(g, i.user.id, arg);
      return i.update(replace({ content: 'Registration cancelled.' }));
    case 'status':
      return showStatus(i, store);
    case 'approve':
      return review(i, store, arg, 'approved');
    case 'reject':
      return i.showModal(ui.rejectModal(arg));
    case 'rejectm':
      return review(i, store, arg, 'rejected', i.fields.getTextInputValue('reason').trim() || null);
    case 'pick': {
      const reg = store.registration(g, i.values[0]);
      if (!reg) throw new UserError('Registration not found.');
      return i.reply(ephemeral(ui.reviewCard(reg)));
    }
    case 'page':
      return i.update(ui.adminList(store, g, arg, Number(extra)));
    default:
      throw new UserError('That button is no longer supported.');
  }
}

module.exports = { handleComponent, ephemeral };
