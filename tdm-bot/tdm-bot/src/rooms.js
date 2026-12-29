// Private role + IDP (room ID and password) channel for each matched pair.
const { ChannelType, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { QUEUES } = require('./queues');

const membersOf = (pair) => [...new Set([pair.a, pair.b].flatMap((r) => [r.user_id, r.discord_id]))];

async function createRoom(client, store, g, pair) {
  const guild = await client.guilds.fetch(g);
  const slug = `${pair.queue.replace('_', '-')}-r${pair.round}-m${pair.number}`;
  const reason = `${QUEUES[pair.queue].label} match #${pair.number}`;
  const role = await guild.roles.create({ name: `TDM ${slug}`, mentionable: false, reason });
  let channel;
  try {
    const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory];
    // Players can only read: no messages, reactions or threads.
    const readOnly = [P.ViewChannel, P.ReadMessageHistory];
    const mute = [P.SendMessages, P.AddReactions, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
    const adminRole = store.adminRole(g);
    channel = await guild.channels.create({
      name: `idp-${slug}`,
      type: ChannelType.GuildText,
      parent: store.queue(g, pair.queue).idp_category_id || undefined,
      permissionOverwrites: [
        { id: g, type: OverwriteType.Role, deny: [P.ViewChannel] }, // @everyone
        { id: client.user.id, type: OverwriteType.Member, allow: [...allow, P.EmbedLinks] },
        { id: role.id, type: OverwriteType.Role, allow: readOnly, deny: mute },
        ...(adminRole ? [{ id: adminRole, type: OverwriteType.Role, allow }] : []),
      ],
      reason,
    });
  } catch (err) {
    await guild.roles.delete(role.id).catch(() => {});
    throw err;
  }
  store.setRoom(pair.id, role.id, channel.id);

  const added = [];
  const missing = [];
  for (const userId of membersOf(pair)) {
    try {
      const member = await guild.members.fetch(userId);
      await member.roles.add(role.id, reason);
      added.push(userId);
    } catch {
      missing.push(userId);
    }
  }
  const team = (r) => r.team_name || r.players[0].name;
  await channel.send({
    content: [
      `⚔️ **${reason}**: ${team(pair.a)} vs ${team(pair.b)}`,
      added.map((id) => `<@${id}>`).join(' '),
      'The room ID and password (IDP) will be posted here by an admin. This channel is read-only. Do not share them.',
      missing.length ? `⚠️ Admins: could not give the role to ${missing.map((id) => `\`${id}\``).join(', ')}.` : null,
    ].filter(Boolean).join('\n'),
    allowedMentions: { parse: [], users: added },
  });
  return channel.id;
}

/** Delete the channel and role. Safe to call if they are already gone. */
async function closeRoom(client, store, pairing) {
  const gone = (err) => { if (![10003, 10011].includes(err.code)) throw err; };
  if (pairing.channel_id) await client.channels.fetch(pairing.channel_id).then((c) => c.delete()).catch(gone);
  if (pairing.role_id) {
    const guild = await client.guilds.fetch(pairing.guild_id);
    await guild.roles.delete(pairing.role_id).catch(gone);
  }
  store.markRoomClosed(pairing.id);
}

module.exports = { createRoom, closeRoom };
