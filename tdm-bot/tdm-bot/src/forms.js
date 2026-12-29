// Form definitions and validation. Discord allows at most 5 inputs per modal,
// so name + BGMI ID share one box and 4v4 uses two short steps.
const player = (key, label, optional = false) => ({ key, label, kind: 'player', optional });
const text = (key, label) => ({ key, label, kind: 'name' });
const discordId = (key, label) => ({ key, label, kind: 'discord' });

const FORMS = {
  '1v1': [[
    text('player', 'Player Name'),
    { key: 'bgmi', label: 'BGMI ID', kind: 'bgmi' },
    discordId('discord', 'Discord ID'),
  ]],
  '2v2': [[
    text('team', 'Team Name'),
    player('p1', 'Player 1: Name, BGMI ID'),
    player('p2', 'Player 2: Name, BGMI ID'),
    discordId('discord', 'Team Leader Discord ID'),
  ]],
  '4v4': [
    [
      text('team', 'Team Name'),
      discordId('discord', 'IGL Discord ID'),
      player('p1', 'IGL (Player 1): Name, BGMI ID'),
      player('p2', 'Player 2: Name, BGMI ID'),
      player('p3', 'Player 3: Name, BGMI ID'),
    ],
    [
      player('p4', 'Player 4: Name, BGMI ID'),
      player('sub', 'Substitute: Name, BGMI ID (optional)', true),
    ],
  ],
};

const BGMI = /^\d{8,12}$/;
const SNOWFLAKE = /^\d{17,20}$/;

function parsePlayer(value) {
  const m = /^(.+?)[\s,|:;/-]+(\d{8,12})$/.exec(value.trim());
  if (!m) return null;
  const name = m[1].replace(/[\s,|:;/-]+$/, '').trim();
  return name && name.length <= 32 ? { name, bgmi: m[2] } : null;
}

/** Validate every step of a form. Returns a list of readable errors. */
function validate(format, data) {
  const errors = [];
  const seen = new Set();
  const useBgmi = (id, label) => {
    if (seen.has(id)) errors.push(`${label}: BGMI ID ${id} is entered twice.`);
    seen.add(id);
  };
  for (const field of FORMS[format].flat()) {
    const value = (data[field.key] || '').trim();
    if (!value) {
      if (!field.optional) errors.push(`${field.label} is required.`);
    } else if (field.kind === 'name') {
      if (value.length < 2 || value.length > 32) errors.push(`${field.label} must be 2-32 characters.`);
    } else if (field.kind === 'bgmi') {
      if (!BGMI.test(value)) errors.push('BGMI ID must be 8-12 digits.');
    } else if (field.kind === 'discord') {
      if (!SNOWFLAKE.test(value)) errors.push(`${field.label} must be the 17-20 digit number, not a username.`);
    } else {
      const p = parsePlayer(value);
      if (!p) errors.push(`${field.label}: write it like \`Ravi, 5123456789\`.`);
      else useBgmi(p.bgmi, field.label);
    }
  }
  return errors;
}

/** Turn validated raw input into the stored shape. */
function normalise(format, data) {
  if (format === '1v1') {
    return {
      teamName: null,
      discordId: data.discord.trim(),
      players: [{ role: 'Player', name: data.player.trim(), bgmi: data.bgmi.trim() }],
    };
  }
  const players = FORMS[format].flat()
    .filter((f) => f.kind === 'player' && (data[f.key] || '').trim())
    .map((f) => ({
      role: f.key === 'sub' ? 'Substitute' : format === '4v4' && f.key === 'p1' ? 'IGL' : `Player ${f.key.slice(1)}`,
      ...parsePlayer(data[f.key]),
    }));
  return { teamName: data.team.trim(), discordId: data.discord.trim(), players };
}

module.exports = { FORMS, validate, normalise, parsePlayer };
