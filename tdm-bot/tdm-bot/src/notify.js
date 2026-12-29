// Side effects on Discord: panels, lists, admin notifications, DMs.
// A failure here never undoes a saved registration.
const ui = require('./ui');
const { QUEUES } = require('./queues');
const rooms = require('./rooms');

const chains = new Map(); // serialise edits so two clicks cannot create two list messages
function serial(key, task) {
  const next = (chains.get(key) || Promise.resolve()).then(task).catch((err) => console.error(`[${key}]`, err.message));
  chains.set(key, next);
  return next;
}

const quiet = { allowedMentions: { parse: [] } };

async function refreshPanels(client, store, g) {
  await serial(`panel:${g}`, async () => {
    for (const p of store.panels(g)) {
      try {
        const channel = await client.channels.fetch(p.channel_id);
        await channel.messages.edit(p.message_id, ui.panel(store, g));
      } catch (err) {
        if (err.code === 10008 || err.code === 10003) store.deletePanel(p.message_id); // deleted by someone
        else console.error('Panel refresh failed:', err.message);
      }
    }
  });
}

async function refreshList(client, store, g, q) {
  await serial(`list:${g}:${q}`, async () => {
    const cfg = store.queue(g, q);
    if (!cfg.list_channel_id) return;
    const channel = await client.channels.fetch(cfg.list_channel_id);
    const payload = ui.publicList(store, g, q);
    if (cfg.list_message_id) {
      try {
        await channel.messages.edit(cfg.list_message_id, payload);
        return;
      } catch (err) {
        if (err.code !== 10008) throw err;
      }
    }
    const message = await channel.send({ ...payload, ...quiet });
    store.updateQueue(g, q, { list_message_id: message.id });
  });
}

const refresh = (client, store, g, q) => Promise.all([refreshPanels(client, store, g), refreshList(client, store, g, q)]);

/** Post or update the admin review card. */
async function reviewMessage(client, store, reg) {
  await serial(`review:${reg.reg_id}`, async () => {
    const fresh = store.registration(reg.guild_id, reg.reg_id);
    if (fresh.review_message_id) {
      const channel = await client.channels.fetch(fresh.review_channel_id);
      await channel.messages.edit(fresh.review_message_id, ui.reviewCard(fresh));
      return;
    }
    const cfg = store.queue(fresh.guild_id, fresh.queue);
    if (!cfg.review_channel_id) return;
    const channel = await client.channels.fetch(cfg.review_channel_id);
    const role = store.adminRole(fresh.guild_id);
    const message = await channel.send({
      content: `${role ? `<@&${role}> ` : ''}New registration`,
      ...ui.reviewCard(fresh),
      allowedMentions: { parse: [], roles: role ? [role] : [] },
    });
    store.setReviewMessage(fresh.id, channel.id, message.id);
  });
}

async function dm(client, userId, payload) {
  try {
    await client.users.send(userId, { ...payload, ...quiet });
    return true;
  } catch {
    return false; // DMs closed
  }
}

async function logHistory(client, store, pair, event) {
  const { history_channel_id: id } = store.queue(pair.a.guild_id, pair.queue);
  if (!id) return;
  await serial(`history:${pair.a.guild_id}:${pair.queue}`, async () => {
    const channel = await client.channels.fetch(id);
    await channel.send({ ...ui.historyEntry(store, pair, event), ...quiet });
  });
}

const closeRoom = (client, store, pairing) => serial(`idp:${pairing.guild_id}`, () => rooms.closeRoom(client, store, pairing));

/** Match whoever is waiting, create the private role and channel, then tell both sides. */
async function matchmake(client, store, g, q) {
  const fresh = store.makePairs(g, q); // synchronous, so two clicks cannot pair the same entry
  await serial(`idp:${g}`, async () => {
    // Includes older matches whose room failed earlier (e.g. a missing permission).
    for (const pair of store.pairsWithoutRoom(g, q)) {
      if (store.pairing(pair.id).cancelled) continue;
      try {
        await rooms.createRoom(client, store, g, pair);
      } catch (err) {
        console.error('IDP room failed:', err.message);
        const { review_channel_id: id } = store.queue(g, q);
        if (id) {
          const review = await client.channels.fetch(id);
          await review.send({ content: `⚠️ Could not set up the IDP room for ${QUEUES[q].label} match #${pair.number}. Give me Manage Roles and Manage Channels; I retry on the next approval or registration.`, ...quiet });
        }
      }
    }
  });
  for (const pair of fresh) {
    const channelId = store.pairingOf(pair.a) && store.pairing(store.pairingOf(pair.a).id).channel_id;
    const where = channelId ? `Room ID and password will be posted in <#${channelId}>.` : 'Wait for an admin to share the room.';
    await logHistory(client, store, pair, 'started');
    for (const [me, other] of [[pair.a, pair.b], [pair.b, pair.a]]) {
      await dm(client, me.user_id, {
        content: `⚔️ Opponent found! ${QUEUES[q].label} Match #${pair.number}: you play **${ui.safe(other.team_name || other.players[0].name)}**. ${where}`,
      });
    }
    await serial(`pair:${g}:${q}`, async () => {
      const { announce_channel_id: id } = store.queue(g, q);
      if (!id) return;
      const channel = await client.channels.fetch(id);
      await channel.send({ embeds: [ui.pairingEmbed(pair)], ...quiet });
    });
  }
}

async function statusChanged(client, store, reg) {
  const { guild_id: g, queue: q } = reg;
  if (reg.status === 'removed') {
    const broken = store.cancelPairing(reg);
    if (broken) {
      await closeRoom(client, store, store.pairing(broken.id));
      const sides = [reg, broken.opponent].sort((x, y) => x.id - y.id);
      await logHistory(client, store, { queue: reg.queue, number: broken.number, a: sides[0], b: sides[1] }, 'cancelled');
      await dm(client, broken.opponent.user_id, { content: `Match #${broken.number} is cancelled because your opponent was removed. You are back in the queue.` });
    }
  }
  const extra = reg.reason ? `\nReason: ${ui.safe(reg.reason)}` : '';
  await dm(client, reg.user_id, { content: `Your registration \`${reg.reg_id}\` is now ${ui.STATUS[reg.status]}.${extra}` });
  await matchmake(client, store, g, q);
  await Promise.all([
    refresh(client, store, g, q),
    reviewMessage(client, store, reg),
  ]);
}

module.exports = { refresh, refreshPanels, refreshList, reviewMessage, statusChanged, matchmake, closeRoom, logHistory, dm, quiet };
