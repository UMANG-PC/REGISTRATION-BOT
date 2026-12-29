// Drives the real router with fake Discord interactions (no token needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/db');
const { route } = require('../src/router');
const { definitions, parseStart } = require('../src/commands');
const { QUEUE_KEYS } = require('../src/queues');

const G = '900000000000000001';
const uid = (n) => String(100000000000000000n + BigInt(n));
const json = (x) => JSON.parse(JSON.stringify(x));

function world() {
  const sent = []; const dms = []; let next = 1;
  const channels = new Map();
  const channel = (id, everyone = false) => {
    if (!channels.has(id)) {
      channels.set(id, {
        id,
        permissionsFor: (who) => ({ has: () => who === 'everyone' ? everyone : true }),
        send: async (p) => { const m = { id: `m${next++}`, channel: id, payload: json(p) }; sent.push(m); return m; },
        messages: { edit: async (mid, p) => { sent.find((m) => m.id === mid).payload = json(p); } },
      });
    }
    return channels.get(id);
  };
  const roles = new Map(); const created = new Map();
  const guild = {
    roles: {
      create: async ({ name }) => { const r = { id: `role${next++}`, name, members: [] }; roles.set(r.id, r); return r; },
      delete: async (id) => { roles.delete(id); },
    },
    channels: {
      create: async (o) => {
        const c = channel(`idp${next++}`);
        created.set(c.id, json({ name: o.name, parent: o.parent, overwrites: o.permissionOverwrites.map((x) => ({ id: x.id, allow: (x.allow || []).map(String), deny: (x.deny || []).map(String) })) }));
        c.delete = async () => { created.delete(c.id); };
        return c;
      },
    },
    members: { fetch: async (id) => ({ roles: { add: async (role) => roles.get(role).members.push(id) } }) },
  };
  const client = { user: { id: 'bot' }, guilds: { fetch: async () => guild }, channels: { fetch: async (id) => channel(id) }, users: { send: async (u, p) => dms.push({ u, p: json(p) }) } };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tdm-')), 't.db');
  return { sent, dms, roles, created, channel, client, file, store: createStore(file) };
}

async function act(w, { user, admin = false, channelId = 'panel', command, options = {}, button, modal, fields, values }) {
  const out = [];
  const push = (kind) => async (p) => { out.push({ kind, p: p && json(p) }); if (kind === 'reply') i.replied = true; if (kind === 'defer') i.deferred = true; };
  const get = (n) => options[n] ?? null;
  const i = {
    guildId: G, user: { id: user }, client: w.client, commandName: command, customId: button || modal,
    memberPermissions: { has: () => admin }, member: { roles: [] },
    channel: w.channel(channelId), channelId, guild: { members: { me: 'bot' }, roles: { everyone: 'everyone' } },
    options: { getString: get, getInteger: get, getBoolean: get, getRole: get, getChannel: (n) => options[n] ? w.channel(options[n]) : null },
    fields: { getTextInputValue: (k) => { assert.ok(k in fields, `missing field ${k}`); return fields[k]; } },
    values, replied: false, deferred: false,
    isAutocomplete: () => false, isChatInputCommand: () => Boolean(command), isButton: () => Boolean(button) && !values,
    isStringSelectMenu: () => Boolean(values), isModalSubmit: () => Boolean(modal), isRepliable: () => true,
    reply: push('reply'), update: push('update'), showModal: push('modal'), deferReply: push('defer'), editReply: push('edit'), followUp: push('follow'),
  };
  await route(i, w.store);
  return { out, text: JSON.stringify(out) };
}

const admin = uid(999);
const cmd = (w, command, options) => act(w, { user: admin, admin: true, command, options });

async function setup(w) {
  for (const q of QUEUE_KEYS) {
    await cmd(w, 'set-channels', { category: q, review: `rev-${q}`, list: `list-${q}`, announcements: `ann-${q}` });
  }
  await cmd(w, 'set-entry-fee', { category: '1v1_paid', amount: 50, payment_info: 'Ask in #payments' });
  await cmd(w, 'set-entry-fee', { category: '2v2_paid', amount: 100 });
  await cmd(w, 'open-tdm', { category: 'all' });
  await cmd(w, 'create-tdm-panel');
}

async function solo(w, q, n, bgmi = `51000000${String(n).padStart(2, '0')}`) {
  const user = uid(n);
  await act(w, { user, button: `tdm:start:${q}` });
  await act(w, { user, modal: `tdm:m:${q}:0`, fields: { player: `P${n}`, bgmi, discord: user } });
  return act(w, { user, button: `tdm:confirm:${q}` });
}

test('commands and every form are valid Discord payloads', () => {
  const names = definitions.map((d) => d.toJSON().name);
  for (const n of ['create-tdm-panel', 'open-tdm', 'close-tdm', 'set-entry-fee', 'set-slot-limit', 'view-registrations',
    'remove-registration', 'approve-registration', 'reject-registration', 'create-tdm-match', 'announce-tdm-match']) assert.ok(names.includes(n), n);
  const ui = require('../src/ui');
  for (const q of QUEUE_KEYS) {
    const steps = q.startsWith('4v4') ? 2 : 1;
    for (let s = 0; s < steps; s++) assert.ok(ui.formModal(q, s, { discord: uid(1) }).toJSON().components.length <= 5);
  }
  ui.rejectModal('TDM-1F-AAAAAA').toJSON();
});

test('1v1: panel, confirm, notify, duplicates, slots, approve, free/paid separation', async () => {
  const w = world();
  await setup(w);
  assert.match((await act(w, { user: uid(1), button: 'tdm:cat:1v1' })).text, /no limit/);
  await cmd(w, 'set-slot-limit', { category: '1v1_free', slots: 2 });

  assert.match((await act(w, { user: uid(1), button: 'tdm:cat:1v1' })).text, /FREE.*PAID/);
  assert.equal((await act(w, { user: uid(1), button: 'tdm:start:1v1_free' })).out[0].kind, 'modal');

  const done = await solo(w, '1v1_free', 1);
  assert.match(done.text, /TDM-1F-[0-9A-F]{6}/);
  assert.equal(w.sent.filter((m) => m.channel === 'rev-1v1_free').length, 1);
  assert.equal(w.sent.filter((m) => m.channel === 'rev-1v1_paid').length, 0);
  assert.equal(w.dms.length, 1);
  assert.match((await act(w, { user: uid(1), button: 'tdm:cat:1v1' })).text, /1\/2 slots left/);
  assert.doesNotMatch(JSON.stringify(w.sent.find((m) => m.channel === 'panel')), /slots left/);

  // double-click on confirm does nothing
  assert.match((await act(w, { user: uid(1), button: 'tdm:confirm:1v1_free' })).text, /already submitted/);
  // same user, and same BGMI ID from another user
  assert.match((await solo(w, '1v1_free', 1)).text, /already registered/);
  assert.match((await solo(w, '1v1_free', 2, '5100000001')).text, /BGMI ID 5100000001 is already/);
  // the paid queue is independent
  assert.match((await solo(w, '1v1_paid', 1)).text, /TDM-1P-.*₹50/);

  await solo(w, '1v1_free', 3);
  assert.equal(w.store.remaining(G, '1v1_free'), 0);
  assert.match((await act(w, { user: uid(4), button: 'tdm:start:1v1_free' })).text, /full/);

  const [first, second] = w.store.list(G, '1v1_free');
  assert.match((await act(w, { user: uid(5), button: `tdm:approve:${first.reg_id}` })).text, /Only TDM admins/);
  assert.match((await act(w, { user: uid(5), command: 'remove-registration', options: { registration_id: first.reg_id } })).text, /Only TDM admins/);
  await act(w, { user: admin, admin: true, button: `tdm:approve:${first.reg_id}` });
  assert.equal(w.store.registration(G, first.reg_id).status, 'approved');
  assert.match((await act(w, { user: admin, admin: true, button: `tdm:approve:${first.reg_id}` })).text, /already approved/);

  await act(w, { user: admin, admin: true, modal: `tdm:rejectm:${second.reg_id}`, fields: { reason: 'wrong ID' } });
  assert.equal(w.store.remaining(G, '1v1_free'), 1);
  assert.match((await act(w, { user: uid(3), button: 'tdm:status' })).text, /Rejected.*wrong ID/);
  assert.match((await solo(w, '1v1_free', 3)).text, /submitted/); // may retry after rejection

  assert.match((await cmd(w, 'view-registrations', { category: '1v1_free' })).text, /tdm:pick/);
  assert.match((await act(w, { user: admin, admin: true, button: 'tdm:pick', values: [first.reg_id] })).text, new RegExp(first.reg_id));

  await cmd(w, 'remove-registration', { registration_id: first.reg_id });
  assert.equal(w.store.registration(G, first.reg_id).status, 'removed');
});

test('2v2 and 4v4 flows, validation, matches, restart and new rounds', async () => {
  const w = world();
  await setup(w);

  const u = uid(10);
  const bad = await act(w, { user: u, modal: 'tdm:m:2v2_free:0', fields: { team: 'Wolves', p1: 'Ravi 5123456789', p2: 'Aman', discord: u } });
  assert.match(bad.text, /Please fix.*tdm:edit:2v2_free:0/);
  await act(w, { user: u, modal: 'tdm:m:2v2_free:0', fields: { team: 'Wolves', p1: 'Ravi, 5123456789', p2: 'Aman | 5123456780', discord: u } });
  assert.match((await act(w, { user: u, button: 'tdm:confirm:2v2_free' })).text, /TDM-2F-/);

  assert.match((await act(w, { user: u, button: 'tdm:cat:4v4' })).text, /FREE.*PAID/);
  const step1 = await act(w, { user: u, modal: 'tdm:m:4v4_free:0', fields: { team: 'Alpha', discord: u, p1: 'A 5200000001', p2: 'B 5200000002', p3: 'C 5200000003' } });
  assert.match(step1.text, /step 2/);
  const dup = await act(w, { user: u, modal: 'tdm:m:4v4_free:1', fields: { p4: 'D 5200000001', sub: '' } });
  assert.match(dup.text, /entered twice/);
  await act(w, { user: u, modal: 'tdm:m:4v4_free:1', fields: { p4: 'D 5200000004', sub: '' } });

  // restart: draft survives, confirm still works on the old buttons
  w.store.close();
  w.store = createStore(w.file);
  assert.match((await act(w, { user: u, button: 'tdm:confirm:4v4_free' })).text, /TDM-4F-/);
  const reg = w.store.list(G, '4v4_free')[0];
  assert.equal(reg.players.length, 4);

  await cmd(w, 'create-tdm-match', { category: '4v4_free', title: 'Sunday Cup', date: '2099-01-04', time: '18:30', map: 'Warehouse' });
  const id = w.store.matches(G)[0].id;
  assert.match((await cmd(w, 'announce-tdm-match', { match_id: id })).text, /no approved/);
  await cmd(w, 'approve-registration', { registration_id: reg.reg_id.toLowerCase() });
  w.dms.length = 0;
  assert.match((await cmd(w, 'announce-tdm-match', { match_id: id, room_id: '777', room_password: 'secret' })).text, /DMs sent: 1\/1/);
  const post = w.sent.find((m) => m.channel === 'ann-4v4_free');
  assert.ok(post && !JSON.stringify(post).includes('secret'));
  assert.match(JSON.stringify(w.dms), /secret/);

  await cmd(w, 'open-tdm', { category: '4v4_free', new_round: true });
  assert.equal(w.store.remaining(G, '4v4_free'), Infinity);
  for (let n = 40; n < 60; n++) await solo(w, '1v1_paid', n); // no limit by default
  assert.equal(w.store.used(G, '1v1_paid'), 20);
  await cmd(w, 'set-slot-limit', { category: '1v1_paid', slots: 0 });
  await cmd(w, 'close-tdm', { category: 'all' });
  assert.match((await act(w, { user: uid(20), button: 'tdm:cat:4v4' })).text, /Closed/);
});

test('configuration guards and auto approval', async () => {
  const w = world();
  await setup(w);
  assert.match((await cmd(w, 'set-channels', { category: '2v2_paid', list: 'list-1v1_free' })).text, /separate channels/);
  assert.match((await cmd(w, 'set-entry-fee', { category: '1v1_free', amount: 10 })).text, /cannot have a fee/);
  await cmd(w, 'set-approval', { category: '1v1_free', auto_approve: true });
  assert.match((await solo(w, '1v1_free', 1)).text, /Approved/);

  // fee changed between preview and confirm
  const u = uid(2);
  await act(w, { user: u, modal: 'tdm:m:1v1_paid:0', fields: { player: 'Zed', bgmi: '5300000000', discord: u } });
  await cmd(w, 'set-entry-fee', { category: '1v1_paid', amount: 80 });
  assert.match((await act(w, { user: u, button: 'tdm:confirm:1v1_paid' })).text, /fee changed/);
  assert.match((await act(w, { user: u, button: 'tdm:confirm:1v1_paid' })).text, /₹80/);

  assert.throws(() => parseStart('2099-02-30', '10:00'), /does not exist/);
  assert.equal(new Date(parseStart('2099-01-04', '18:30', '+05:30')).toISOString(), '2099-01-04T13:00:00.000Z');
});

test('matchmaking queue: wait, pair, keep categories apart, requeue on removal', async () => {
  const w = world();
  await setup(w);
  await cmd(w, 'set-approval', { category: '1v1_free', auto_approve: true });
  const status = async (n) => (await act(w, { user: uid(n), button: 'tdm:status' })).text;
  const posts = () => w.sent.filter((m) => m.channel === 'ann-1v1_free');

  await solo(w, '1v1_free', 1);
  assert.match(await status(1), /Waiting in queue/);
  await solo(w, '1v1_paid', 5); // pending paid entry never meets a free one
  assert.equal(posts().length, 0);

  await solo(w, '1v1_free', 2);
  assert.match(await status(1), /Match #1 vs P2/);
  assert.match(await status(2), /Match #1 vs P1/);
  assert.equal(posts().length, 1);
  assert.equal(w.dms.filter((d) => /Opponent found/.test(d.p.content)).length, 2);

  await solo(w, '1v1_free', 3);
  assert.match(await status(3), /Waiting/);
  const first = w.store.list(G, '1v1_free')[0];
  await cmd(w, 'remove-registration', { registration_id: first.reg_id });
  assert.match(await status(2), /Match #2 vs P3/);

  // manual approval: matched only once both are approved
  await solo(w, '1v1_paid', 6);
  const [a, b] = w.store.list(G, '1v1_paid');
  await cmd(w, 'approve-registration', { registration_id: a.reg_id });
  assert.match(await status(5), /Waiting/);
  await cmd(w, 'approve-registration', { registration_id: b.reg_id });
  assert.match(await status(5), /Match #1 vs P6/);
});

test('matched pair gets a private role and IDP channel, cleaned up afterwards', async () => {
  const w = world();
  await setup(w);
  await cmd(w, 'set-approval', { category: '1v1_free', auto_approve: true });
  await solo(w, '1v1_free', 1);
  assert.equal(w.created.size, 0);
  await solo(w, '1v1_free', 2);
  assert.equal(w.created.size, 1);
  const [[channelId, room]] = w.created;
  const [role] = w.roles.values();
  assert.deepEqual(role.members, [uid(1), uid(2)]);
  const { PermissionFlagsBits: PF } = require('discord.js');
  assert.deepEqual(room.overwrites.find((o) => o.id === G).deny, [String(PF.ViewChannel)]);
  const mine = room.overwrites.find((o) => o.id === role.id);
  assert.ok(mine.allow.includes(String(PF.ViewChannel)) && !mine.allow.includes(String(PF.SendMessages)));
  assert.ok(mine.deny.includes(String(PF.SendMessages)));

  await cmd(w, 'set-channels', { category: '1v1_free', history: 'hist-1v1_free' });
  const idp = { room_id: '4455', password: 'pw1' };
  assert.match((await act(w, { user: uid(1), channelId, command: 'send-idp', options: idp })).text, /Only TDM admins/);
  assert.match((await cmd(w, 'send-idp', idp)).text, /inside an active match/);
  await act(w, { user: admin, admin: true, channelId, command: 'send-idp', options: idp });
  assert.deepEqual(w.sent.filter((m) => JSON.stringify(m).includes('pw1')).map((m) => m.channel), [channelId]);

  // removing a player deletes the room; the opponent gets a new one with the next player
  await cmd(w, 'remove-registration', { registration_id: w.store.list(G, '1v1_free')[0].reg_id });
  assert.equal(w.created.size + w.roles.size, 0);
  await solo(w, '1v1_free', 3);
  assert.equal(w.created.size, 1);

  const [newChannel] = w.created.keys();
  await act(w, { user: admin, admin: true, channelId: newChannel, command: 'close-idp' });
  const history = w.sent.filter((m) => m.channel === 'hist-1v1_free').map((m) => JSON.stringify(m.payload));
  assert.ok(history.some((h) => /Cancelled.*Match #1/.test(h)));
  assert.ok(history.some((h) => /Finished.*Match #2.*2 players/.test(h)));
  assert.match(history.at(-1), /1 matches • 2 players/);
  assert.equal(w.created.size + w.roles.size, 0);

  // a new round also clears rooms
  await solo(w, '1v1_free', 4);
  await solo(w, '1v1_free', 5);
  assert.equal(w.created.size, 1);
  await cmd(w, 'open-tdm', { category: '1v1_free', new_round: true });
  assert.equal(w.created.size + w.roles.size, 0);
});
