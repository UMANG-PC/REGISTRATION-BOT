const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { QUEUES } = require('./queues');

const ACTIVE = "('pending','approved')";

class UserError extends Error {}

function createStore(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const transaction = (fn) => (...args) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(...args);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  db.exec(`
    CREATE TABLE IF NOT EXISTS guilds (guild_id TEXT PRIMARY KEY, admin_role_id TEXT);
    CREATE TABLE IF NOT EXISTS queues (
      guild_id TEXT NOT NULL, queue TEXT NOT NULL,
      is_open INTEGER NOT NULL DEFAULT 1,
      entry_fee INTEGER NOT NULL DEFAULT 0,
      payment_info TEXT,
      slot_limit INTEGER NOT NULL DEFAULT 0, -- 0 = unlimited
      auto_approve INTEGER NOT NULL DEFAULT 0,
      review_channel_id TEXT, list_channel_id TEXT, announce_channel_id TEXT,
      list_message_id TEXT,
      round INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (guild_id, queue));
    CREATE TABLE IF NOT EXISTS panels (message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS drafts (
      guild_id TEXT, user_id TEXT, queue TEXT, data TEXT NOT NULL,
      PRIMARY KEY (guild_id, user_id, queue));
    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reg_id TEXT NOT NULL UNIQUE,
      guild_id TEXT NOT NULL, queue TEXT NOT NULL, round INTEGER NOT NULL,
      user_id TEXT NOT NULL, team_name TEXT, discord_id TEXT NOT NULL, players TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','removed')),
      fee INTEGER NOT NULL, reason TEXT, reviewed_by TEXT,
      review_channel_id TEXT, review_message_id TEXT,
      created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS registrations_lookup ON registrations (guild_id, queue, round, status);
    -- one row per player/team in a live registration: the database itself blocks duplicates
    CREATE TABLE IF NOT EXISTS reg_keys (
      guild_id TEXT, queue TEXT, round INTEGER, key TEXT,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      UNIQUE (guild_id, queue, round, key));
    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL, queue TEXT NOT NULL, round INTEGER NOT NULL,
      title TEXT NOT NULL, starts_at INTEGER NOT NULL, map TEXT, notes TEXT, announced_at INTEGER);
    -- automatic 1-vs-1 / team-vs-team pairings made from approved entries
    CREATE TABLE IF NOT EXISTS pairings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL, queue TEXT NOT NULL, round INTEGER NOT NULL, number INTEGER NOT NULL,
      a_id INTEGER NOT NULL, b_id INTEGER NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0);
  `);

  // Upgrade databases created by earlier versions without losing data.
  const addColumn = (table, column, type) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  };
  addColumn('queues', 'idp_category_id', 'TEXT');
  addColumn('queues', 'history_channel_id', 'TEXT');
  addColumn('pairings', 'role_id', 'TEXT');
  addColumn('pairings', 'channel_id', 'TEXT');
  addColumn('pairings', 'room_closed', 'INTEGER NOT NULL DEFAULT 0');

  // v2: 4v4 gained FREE/PAID, and registration is open 24/7 by default.
  if (db.prepare('PRAGMA user_version').get().user_version < 2) {
    db.exec('BEGIN');
    for (const t of ['queues', 'registrations', 'reg_keys', 'matches', 'drafts', 'pairings']) {
      db.exec(`UPDATE ${t} SET queue='4v4_free' WHERE queue='4v4'`);
    }
    db.exec('UPDATE queues SET is_open=1; PRAGMA user_version = 2');
    db.exec('COMMIT');
  }

  // v3: no slot limit by default (0 = unlimited).
  if (db.prepare('PRAGMA user_version').get().user_version < 3) {
    db.exec('UPDATE queues SET slot_limit=0; PRAGMA user_version = 3');
  }

  const hydrate = (row) => row && { ...row, players: JSON.parse(row.players) };

  const store = {
    close: () => db.close(),

    adminRole: (g) => db.prepare('SELECT admin_role_id FROM guilds WHERE guild_id=?').get(g)?.admin_role_id,
    setAdminRole(g, role) {
      db.prepare(`INSERT INTO guilds VALUES (?,?) ON CONFLICT(guild_id) DO UPDATE SET admin_role_id=excluded.admin_role_id`).run(g, role);
    },

    queue(g, q) {
      if (!QUEUES[q]) throw new UserError('Unknown TDM category.');
      db.prepare('INSERT OR IGNORE INTO queues (guild_id, queue) VALUES (?,?)').run(g, q);
      return db.prepare('SELECT * FROM queues WHERE guild_id=? AND queue=?').get(g, q);
    },
    updateQueue(g, q, changes) {
      store.queue(g, q);
      const cols = Object.keys(changes); // column names come from our code only
      db.prepare(`UPDATE queues SET ${cols.map((c) => `${c}=?`).join(',')} WHERE guild_id=? AND queue=?`)
        .run(...cols.map((c) => changes[c]), g, q);
    },
    used(g, q) {
      const { round } = store.queue(g, q);
      return db.prepare(`SELECT COUNT(*) n FROM registrations WHERE guild_id=? AND queue=? AND round=? AND status IN ${ACTIVE}`).get(g, q, round).n;
    },
    remaining: (g, q) => store.queue(g, q).slot_limit === 0 ? Infinity : Math.max(0, store.queue(g, q).slot_limit - store.used(g, q)),

    addPanel: (g, channel, message) => db.prepare('INSERT OR REPLACE INTO panels VALUES (?,?,?)').run(message, g, channel),
    panels: (g) => db.prepare('SELECT * FROM panels WHERE guild_id=?').all(g),
    deletePanel: (message) => db.prepare('DELETE FROM panels WHERE message_id=?').run(message),

    draft(g, u, q) {
      const row = db.prepare('SELECT data FROM drafts WHERE guild_id=? AND user_id=? AND queue=?').get(g, u, q);
      return row ? JSON.parse(row.data) : null;
    },
    saveDraft: (g, u, q, data) => db.prepare('INSERT OR REPLACE INTO drafts VALUES (?,?,?,?)').run(g, u, q, JSON.stringify(data)),
    deleteDraft: (g, u, q) => db.prepare('DELETE FROM drafts WHERE guild_id=? AND user_id=? AND queue=?').run(g, u, q),

    /** Slot check, duplicate check and insert happen in one transaction. */
    register: transaction((g, q, userId, entry) => {
      const cfg = store.queue(g, q);
      if (!cfg.is_open) throw new UserError('Registration is closed for this category.');
      if (QUEUES[q].type === 'paid' && cfg.entry_fee <= 0) throw new UserError('The entry fee for this category is not set yet.');
      if (cfg.slot_limit > 0 && store.used(g, q) >= cfg.slot_limit) throw new UserError('All slots are full.');

      const keys = new Set([`discord:${userId}`, `discord:${entry.discordId}`]);
      entry.players.forEach((p) => keys.add(`bgmi:${p.bgmi}`));
      if (entry.teamName) keys.add(`team:${entry.teamName.toLowerCase().replace(/\s+/g, ' ')}`);
      const clash = db.prepare('SELECT 1 FROM reg_keys WHERE guild_id=? AND queue=? AND round=? AND key=?');
      for (const key of keys) {
        if (clash.get(g, q, cfg.round, key)) {
          const [kind, value] = key.split(/:(.*)/s);
          const what = kind === 'bgmi' ? `BGMI ID ${value}` : kind === 'team' ? 'This team name' : 'This Discord account';
          throw new UserError(`${what} is already registered in ${QUEUES[q].label}.`);
        }
      }

      let regId;
      do regId = `TDM-${QUEUES[q].code}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      while (db.prepare('SELECT 1 FROM registrations WHERE reg_id=?').get(regId));

      const { lastInsertRowid } = db.prepare(`INSERT INTO registrations
        (reg_id,guild_id,queue,round,user_id,team_name,discord_id,players,status,fee,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(regId, g, q, cfg.round, userId, entry.teamName, entry.discordId, JSON.stringify(entry.players),
          cfg.auto_approve ? 'approved' : 'pending', cfg.entry_fee, Date.now());
      const addKey = db.prepare('INSERT INTO reg_keys VALUES (?,?,?,?,?)');
      keys.forEach((key) => addKey.run(g, q, cfg.round, key, lastInsertRowid));
      return store.registration(g, regId);
    }),

    registration: (g, regId) => hydrate(db.prepare('SELECT * FROM registrations WHERE guild_id=? AND reg_id=?')
      .get(g, String(regId).trim().toUpperCase())),

    /** pending -> approved/rejected, anything live or rejected -> removed. */
    setStatus: transaction((g, regId, status, adminId, reason = null) => {
      const reg = store.registration(g, regId);
      if (!reg) throw new UserError('Registration ID not found.');
      const allowed = status === 'removed' ? ['pending', 'approved', 'rejected'] : ['pending'];
      if (!allowed.includes(reg.status)) throw new UserError(`${reg.reg_id} is already ${reg.status}.`);
      if (status !== 'removed' && reg.round !== store.queue(g, reg.queue).round) {
        throw new UserError(`${reg.reg_id} belongs to an earlier round.`);
      }
      db.prepare('UPDATE registrations SET status=?, reviewed_by=?, reason=? WHERE id=?').run(status, adminId, reason, reg.id);
      if (status !== 'approved') db.prepare('DELETE FROM reg_keys WHERE registration_id=?').run(reg.id);
      return store.registration(g, regId);
    }),

    setReviewMessage: (id, channel, message) => db.prepare('UPDATE registrations SET review_channel_id=?, review_message_id=? WHERE id=?').run(channel, message, id),

    list(g, q, { status = null, round = store.queue(g, q).round } = {}) {
      const filter = status ? 'status=?' : "status != 'removed'";
      return db.prepare(`SELECT * FROM registrations WHERE guild_id=? AND queue=? AND round=? AND ${filter} ORDER BY id`)
        .all(...[g, q, round, ...(status ? [status] : [])]).map(hydrate);
    },
    /** Current-round registrations the user submitted or is named as leader on. */
    mine: (g, userId) => db.prepare(`SELECT r.* FROM registrations r
        JOIN queues c ON c.guild_id=r.guild_id AND c.queue=r.queue AND c.round=r.round
        WHERE r.guild_id=? AND (r.user_id=? OR r.discord_id=?) ORDER BY r.id DESC LIMIT 10`)
      .all(g, userId, userId).map(hydrate),
    search: (g, text) => db.prepare(`SELECT reg_id, queue, status, team_name, players FROM registrations
        WHERE guild_id=? AND status!='removed' AND (reg_id LIKE ? OR team_name LIKE ? OR players LIKE ?)
        ORDER BY id DESC LIMIT 25`)
      .all(g, ...Array(3).fill(`%${text}%`)).map(hydrate),

    /** Pair waiting approved entries, oldest registration first. Returns the new pairings. */
    makePairs: transaction((g, q) => {
      const { round } = store.queue(g, q);
      const waiting = store.list(g, q, { status: 'approved' }).filter((r) => !store.pairingOf(r));
      let { n } = db.prepare('SELECT COUNT(*) n FROM pairings WHERE guild_id=? AND queue=? AND round=?').get(g, q, round);
      const made = [];
      for (let i = 0; i + 1 < waiting.length; i += 2) {
        const [a, b] = [waiting[i], waiting[i + 1]];
        n += 1;
        db.prepare('INSERT INTO pairings (guild_id,queue,round,number,a_id,b_id) VALUES (?,?,?,?,?,?)').run(g, q, round, n, a.id, b.id);
        made.push({ queue: q, number: n, a, b });
      }
      return made;
    }),
    pairingOf: (reg) => db.prepare('SELECT * FROM pairings WHERE cancelled=0 AND (a_id=? OR b_id=?)').get(reg.id, reg.id),
    opponentOf(reg) {
      const pair = store.pairingOf(reg);
      if (!pair) return null;
      const other = pair.a_id === reg.id ? pair.b_id : pair.a_id;
      return { number: pair.number, opponent: hydrate(db.prepare('SELECT * FROM registrations WHERE id=?').get(other)) };
    },
    /** Break a pairing when one side is removed. Returns who is left without an opponent. */
    cancelPairing(reg) {
      const found = store.opponentOf(reg);
      if (!found) return null;
      const { id } = store.pairingOf(reg);
      db.prepare('UPDATE pairings SET cancelled=1 WHERE id=?').run(id);
      return { ...found, id };
    },

    registrationById: (id) => hydrate(db.prepare('SELECT * FROM registrations WHERE id=?').get(id)),
    /** Live matches in this round that still need their role and channel. */
    pairsWithoutRoom(g, q) {
      return db.prepare('SELECT * FROM pairings WHERE guild_id=? AND queue=? AND round=? AND cancelled=0 AND room_closed=0 AND channel_id IS NULL ORDER BY number')
        .all(g, q, store.queue(g, q).round)
        .map((p) => ({ ...p, a: store.registrationById(p.a_id), b: store.registrationById(p.b_id) }));
    },
    /** Totals for the history channel: live matches and how many players took part. */
    stats(g, q) {
      const rows = db.prepare('SELECT a_id, b_id FROM pairings WHERE guild_id=? AND queue=? AND cancelled=0').all(g, q);
      const count = (id) => store.registrationById(id).players.filter((p) => p.role !== 'Substitute').length;
      return { matches: rows.length, players: rows.reduce((n, r) => n + count(r.a_id) + count(r.b_id), 0) };
    },
    pairing: (id) => db.prepare('SELECT * FROM pairings WHERE id=?').get(id),
    pairingByChannel: (g, channel) => db.prepare('SELECT * FROM pairings WHERE guild_id=? AND channel_id=? AND cancelled=0 AND room_closed=0').get(g, channel),
    oldRooms: (g, q) => db.prepare('SELECT * FROM pairings WHERE guild_id=? AND queue=? AND round<? AND room_closed=0 AND channel_id IS NOT NULL')
      .all(g, q, store.queue(g, q).round),
    setRoom: (id, role, channel) => db.prepare('UPDATE pairings SET role_id=?, channel_id=? WHERE id=?').run(role, channel, id),
    markRoomClosed: (id) => db.prepare('UPDATE pairings SET room_closed=1 WHERE id=?').run(id),

    createMatch(g, q, { title, startsAt, map, notes }) {
      const { round } = store.queue(g, q);
      const { lastInsertRowid } = db.prepare('INSERT INTO matches (guild_id,queue,round,title,starts_at,map,notes) VALUES (?,?,?,?,?,?,?)')
        .run(g, q, round, title, startsAt, map, notes);
      return store.match(g, Number(lastInsertRowid));
    },
    match: (g, id) => db.prepare('SELECT * FROM matches WHERE guild_id=? AND id=?').get(g, id),
    matches: (g) => db.prepare('SELECT * FROM matches WHERE guild_id=? ORDER BY id DESC LIMIT 25').all(g),
    markAnnounced: (id) => db.prepare('UPDATE matches SET announced_at=? WHERE id=?').run(Date.now(), id),
  };
  return store;
}

module.exports = { createStore, UserError };
