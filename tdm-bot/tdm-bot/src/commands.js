// Slash command definitions and handlers.
const { ChannelType, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const ui = require('./ui');
const notify = require('./notify');
const { QUEUES, QUEUE_KEYS, MAX_SLOTS } = require('./queues');
const { UserError } = require('./db');
const { isAdmin, canManageServer } = require('./permissions');
const { ephemeral } = require('./components');

const choices = QUEUE_KEYS.map((q) => ({ name: QUEUES[q].label, value: q }));
const queueOption = (cmd, list = choices) => cmd.addStringOption((o) =>
  o.setName('category').setDescription('TDM category').setRequired(true).addChoices(...list));
const regOption = (cmd) => cmd.addStringOption((o) =>
  o.setName('registration_id').setDescription('e.g. TDM-1F-A1B2C3').setRequired(true).setAutocomplete(true));
const command = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description).setContexts(0);

const definitions = [
  command('create-tdm-panel', 'Post the TDM registration panel here'),
  queueOption(command('open-tdm', 'Open registration'), [...choices, { name: 'All categories', value: 'all' }])
    .addBooleanOption((o) => o.setName('new_round').setDescription('Archive current registrations and start with empty slots')),
  queueOption(command('close-tdm', 'Close registration'), [...choices, { name: 'All categories', value: 'all' }]),
  queueOption(command('set-entry-fee', 'Set the entry fee (PAID categories)'), choices.filter((c) => QUEUES[c.value].type === 'paid'))
    .addIntegerOption((o) => o.setName('amount').setDescription('Rupees').setRequired(true).setMinValue(0).setMaxValue(100000))
    .addStringOption((o) => o.setName('payment_info').setDescription('How to pay, shown after registering').setMaxLength(300)),
  queueOption(command('set-slot-limit', 'Set a slot limit (default: no limit)'))
    .addIntegerOption((o) => o.setName('slots').setDescription('Players (1v1) or teams. 0 = no limit').setRequired(true).setMinValue(0).setMaxValue(MAX_SLOTS)),
  queueOption(command('set-channels', 'Set where this category posts'))
    .addChannelOption((o) => o.setName('review').setDescription('PRIVATE admin channel for new registrations').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('list').setDescription('Public registration list').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('announcements').setDescription('Match announcements').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addChannelOption((o) => o.setName('history').setDescription('Match history log (who played, how many players)').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('idp_category').setDescription('Folder for private match channels').addChannelTypes(ChannelType.GuildCategory)),
  queueOption(command('set-approval', 'Choose manual or automatic approval'))
    .addBooleanOption((o) => o.setName('auto_approve').setDescription('True = approve instantly').setRequired(true)),
  command('set-admin-role', 'Choose the TDM admin role (needs Manage Server)')
    .addRoleOption((o) => o.setName('role').setDescription('Admin role').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  queueOption(command('view-registrations', 'View registrations for a category')),
  regOption(command('remove-registration', 'Remove a registration'))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(200)),
  regOption(command('approve-registration', 'Approve a pending registration')),
  regOption(command('reject-registration', 'Reject a pending registration'))
    .addStringOption((o) => o.setName('reason').setDescription('Reason').setMaxLength(200)),
  queueOption(command('create-tdm-match', 'Schedule a match'))
    .addStringOption((o) => o.setName('title').setDescription('Match title').setRequired(true).setMaxLength(100))
    .addStringOption((o) => o.setName('date').setDescription('YYYY-MM-DD').setRequired(true))
    .addStringOption((o) => o.setName('time').setDescription('24-hour HH:MM, e.g. 18:30').setRequired(true))
    .addStringOption((o) => o.setName('map').setDescription('Map').setMaxLength(50))
    .addStringOption((o) => o.setName('notes').setDescription('Rules or notes').setMaxLength(500)),
  command('announce-tdm-match', 'Announce a match; room details go by DM only')
    .addIntegerOption((o) => o.setName('match_id').setDescription('Match number').setRequired(true).setAutocomplete(true))
    .addStringOption((o) => o.setName('room_id').setDescription('Sent privately to approved entries').setMaxLength(50))
    .addStringOption((o) => o.setName('room_password').setDescription('Sent privately to approved entries').setMaxLength(50)),
  command('send-idp', 'Post room ID and password (use inside a match channel)')
    .addStringOption((o) => o.setName('room_id').setDescription('Room ID').setRequired(true).setMaxLength(50))
    .addStringOption((o) => o.setName('password').setDescription('Room password').setRequired(true).setMaxLength(50)),
  command('close-idp', 'Delete this match channel and its role (use inside it)'),
];

function parseStart(date, time, offset = process.env.UTC_OFFSET || '+05:30') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new UserError('Use date `YYYY-MM-DD` and 24-hour time `HH:MM`.');
  }
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) throw new UserError('That date does not exist.');
  const ms = Date.parse(`${date}T${time}:00${offset}`);
  if (Number.isNaN(ms)) throw new UserError('UTC_OFFSET in .env is invalid.');
  if (ms <= Date.now()) throw new UserError('The match time must be in the future.');
  return ms;
}

function assertPostable(i, channel) {
  const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
  if (!channel.permissionsFor(i.guild.members.me)?.has(need)) {
    throw new UserError(`I need View Channel, Send Messages and Embed Links in <#${channel.id}>.`);
  }
}

function setChannels(i, store, q) {
  const g = i.guildId;
  const picked = { review_channel_id: 'review', list_channel_id: 'list', announce_channel_id: 'announcements', history_channel_id: 'history' };
  const changes = {};
  const warnings = [];
  for (const [column, name] of Object.entries(picked)) {
    const channel = i.options.getChannel(name);
    if (!channel) continue;
    assertPostable(i, channel);
    // FREE and PAID may never share a review or list channel.
    if (column !== 'announce_channel_id') {
      for (const other of QUEUE_KEYS) {
        if (QUEUES[other].type === QUEUES[q].type) continue;
        const cfg = store.queue(g, other);
        if ([cfg.review_channel_id, cfg.list_channel_id, cfg.history_channel_id].includes(channel.id)) {
          throw new UserError(`<#${channel.id}> is used by ${QUEUES[other].label}. FREE and PAID need separate channels.`);
        }
      }
    }
    if (column === 'review_channel_id' && channel.permissionsFor(i.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) {
      warnings.push('⚠️ Everyone can see the review channel, which shows player IDs. Make it private.');
    }
    changes[column] = channel.id;
  }
  const folder = i.options.getChannel('idp_category');
  if (folder) changes.idp_category_id = folder.id;
  if (!Object.keys(changes).length) throw new UserError('Pick at least one channel.');
  if (changes.list_channel_id) changes.list_message_id = null;
  store.updateQueue(g, q, changes);
  return [`Channels saved for ${QUEUES[q].label}.`, ...warnings].join('\n');
}

function openClose(store, g, target, open, newRound) {
  return (target === 'all' ? QUEUE_KEYS : [target]).map((q) => {
    const cfg = store.queue(g, q);
    const { label, type } = QUEUES[q];
    if (!open) {
      store.updateQueue(g, q, { is_open: 0 });
      return `🔴 ${label} closed.`;
    }
    if (!cfg.review_channel_id) return `⚠️ ${label} not opened: set a review channel with /set-channels.`;
    if (type === 'paid' && cfg.entry_fee <= 0) return `⚠️ ${label} not opened: set a fee with /set-entry-fee.`;
    const changes = { is_open: 1 };
    if (newRound) Object.assign(changes, { round: cfg.round + 1, list_message_id: null });
    store.updateQueue(g, q, changes);
    return `🟢 ${label} open${newRound ? ` (round ${cfg.round + 1})` : ''}.`;
  }).join('\n');
}

async function announce(i, store) {
  const g = i.guildId;
  const match = store.match(g, i.options.getInteger('match_id'));
  if (!match) throw new UserError('Match not found.');
  const cfg = store.queue(g, match.queue);
  if (!cfg.announce_channel_id) throw new UserError('Set an announcements channel with /set-channels first.');
  const regs = store.list(g, match.queue, { status: 'approved', round: match.round });
  if (!regs.length) throw new UserError('There are no approved entries for this match yet.');

  await i.deferReply(ephemeral({}));
  const channel = await i.client.channels.fetch(cfg.announce_channel_id);
  await channel.send({ embeds: [ui.announcement(match, regs)], ...notify.quiet });
  store.markAnnounced(match.id);

  const roomId = i.options.getString('room_id');
  const password = i.options.getString('room_password');
  const room = [roomId && `**Room ID:** \`${roomId}\``, password && `**Password:** \`${password}\``].filter(Boolean);
  const failed = [];
  for (const reg of regs) {
    const content = [`Your ${QUEUES[match.queue].label} match **${ui.safe(match.title)}** starts <t:${Math.floor(match.starts_at / 1000)}:F>.`, ...room].join('\n');
    if (!(await notify.dm(i.client, reg.user_id, { content }))) failed.push(`<@${reg.user_id}> (${reg.reg_id})`);
  }
  await i.editReply({
    content: `Announced in <#${channel.id}>. DMs sent: ${regs.length - failed.length}/${regs.length}.${failed.length ? `\nCould not DM: ${failed.join(', ').slice(0, 1500)}` : ''}`,
    allowedMentions: { parse: [] },
  });
}

async function handleCommand(i, store) {
  const name = i.commandName;
  const g = i.guildId;
  if (name === 'set-admin-role') {
    if (!canManageServer(i)) throw new UserError('You need Manage Server to do that.');
  } else if (!isAdmin(i, store)) {
    throw new UserError('Only TDM admins can use this command.');
  }
  const q = i.options.getString('category');
  const reply = (content) => i.reply(ephemeral({ content }));
  // Reply first (Discord allows 3 seconds), then update panels and lists.
  const replyThenRefresh = async (content, queues) => {
    await reply(content);
    await notify.refreshPanels(i.client, store, g);
    for (const queue of queues) await notify.refreshList(i.client, store, g, queue);
  };

  switch (name) {
    case 'create-tdm-panel': {
      assertPostable(i, i.channel);
      await i.deferReply(ephemeral({}));
      const message = await i.channel.send(ui.panel(store, g));
      store.addPanel(g, i.channelId, message.id);
      return i.editReply({ content: 'Panel created.' });
    }
    case 'open-tdm':
    case 'close-tdm': {
      const result = openClose(store, g, q, name === 'open-tdm', i.options.getBoolean?.('new_round') ?? false);
      const queues = q === 'all' ? QUEUE_KEYS : [q];
      await replyThenRefresh(result, queues);
      for (const queue of queues) { // rooms from earlier rounds are no longer needed
        for (const pairing of store.oldRooms(g, queue)) await notify.closeRoom(i.client, store, pairing);
      }
      return;
    }
    case 'set-entry-fee': {
      if (QUEUES[q].type === 'free') throw new UserError('FREE categories cannot have a fee.');
      const amount = i.options.getInteger('amount');
      if (QUEUES[q].type === 'paid' && amount <= 0) throw new UserError('A PAID category needs a fee above 0.');
      const changes = { entry_fee: amount };
      const info = i.options.getString('payment_info');
      if (info) changes.payment_info = info;
      store.updateQueue(g, q, changes);
      return replyThenRefresh(`${QUEUES[q].label} entry fee set to ₹${amount}.`, []);
    }
    case 'set-slot-limit': {
      const slots = i.options.getInteger('slots');
      store.updateQueue(g, q, { slot_limit: slots });
      return replyThenRefresh(slots ? `${QUEUES[q].label} limit set to ${slots}. ${store.remaining(g, q)} remaining.` : `${QUEUES[q].label} now has no limit.`, [q]);
    }
    case 'set-channels':
      return replyThenRefresh(setChannels(i, store, q), [q]);
    case 'set-approval': {
      const auto = i.options.getBoolean('auto_approve');
      store.updateQueue(g, q, { auto_approve: auto ? 1 : 0 });
      const warning = auto && store.queue(g, q).entry_fee > 0 ? '\n⚠️ Paid entries will be approved without a payment check.' : '';
      return reply(`${QUEUES[q].label}: ${auto ? 'automatic' : 'manual'} approval.${warning}`);
    }
    case 'set-admin-role': {
      const role = i.options.getRole('role');
      if (role.id === g) throw new UserError('@everyone cannot be the admin role.');
      store.setAdminRole(g, role.id);
      return reply(`TDM admin role set to <@&${role.id}>.`);
    }
    case 'send-idp':
    case 'close-idp': {
      const pairing = store.pairingByChannel(g, i.channelId);
      if (!pairing) throw new UserError('Use this inside an active match IDP channel.');
      if (name === 'close-idp') {
        await reply('Closing this match room…');
        const [a, b] = [pairing.a_id, pairing.b_id].map((id) => store.registrationById(id));
        await notify.logHistory(i.client, store, { queue: pairing.queue, number: pairing.number, a, b }, 'finished');
        return notify.closeRoom(i.client, store, pairing);
      }
      const players = [pairing.a_id, pairing.b_id].map((id) => store.registrationById(id));
      const ids = [...new Set(players.flatMap((r) => [r.user_id, r.discord_id]))];
      await i.deferReply(ephemeral({}));
      await i.channel.send({
        content: `${ids.map((id) => `<@${id}>`).join(' ')}\n🔐 **Room ID:** \`${i.options.getString('room_id')}\`\n**Password:** \`${i.options.getString('password')}\``,
        allowedMentions: { parse: [], users: ids },
      });
      return i.editReply({ content: 'IDP posted.' });
    }
    case 'view-registrations':
      return i.reply(ephemeral(ui.adminList(store, g, q)));
    case 'approve-registration':
    case 'reject-registration':
    case 'remove-registration': {
      const status = { 'approve-registration': 'approved', 'reject-registration': 'rejected', 'remove-registration': 'removed' }[name];
      const reason = status === 'approved' ? null : i.options.getString('reason');
      const reg = store.setStatus(g, i.options.getString('registration_id'), status, i.user.id, reason);
      await reply(`\`${reg.reg_id}\` ${ui.STATUS[reg.status]}.`);
      return notify.statusChanged(i.client, store, reg);
    }
    case 'create-tdm-match': {
      const match = store.createMatch(g, q, {
        title: i.options.getString('title'),
        startsAt: parseStart(i.options.getString('date'), i.options.getString('time')),
        map: i.options.getString('map'),
        notes: i.options.getString('notes'),
      });
      return reply(`Match **#${match.id}** created for ${QUEUES[q].label}: <t:${match.starts_at / 1000}:F>.\nUse /announce-tdm-match when ready.`);
    }
    case 'announce-tdm-match':
      return announce(i, store);
    default:
      throw new UserError('Unknown command.');
  }
}

async function handleAutocomplete(i, store) {
  if (!isAdmin(i, store)) return i.respond([]);
  const typed = String(i.options.getFocused());
  if (i.commandName === 'announce-tdm-match') {
    return i.respond(store.matches(i.guildId)
      .filter((m) => `${m.id} ${m.title}`.toLowerCase().includes(typed.toLowerCase()))
      .map((m) => ({ name: `#${m.id} ${QUEUES[m.queue].label}: ${m.title}`.slice(0, 100), value: m.id })));
  }
  return i.respond(store.search(i.guildId, typed).map((r) => ({
    name: `${r.reg_id} • ${r.team_name || r.players[0].name} • ${r.status}`.slice(0, 100), value: r.reg_id,
  })));
}

module.exports = { definitions, handleCommand, handleAutocomplete, parseStart };
