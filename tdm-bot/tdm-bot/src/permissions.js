const { PermissionFlagsBits } = require('discord.js');

const canManageServer = (i) => Boolean(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild));

/** Manage Server permission, or the role chosen with /set-admin-role. */
function isAdmin(i, store) {
  if (!i.guildId) return false;
  if (canManageServer(i)) return true;
  const role = store.adminRole(i.guildId);
  if (!role) return false;
  const roles = i.member?.roles;
  return Array.isArray(roles) ? roles.includes(role) : Boolean(roles?.cache?.has(role));
}

module.exports = { isAdmin, canManageServer };
