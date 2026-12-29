# TDM Registration Bot (BGMI)

Discord bot for 1v1, 2v2 and 4v4 TDM registration. discord.js 14 + SQLite.

## Setup
1. Install **Node.js 22.13 or newer**. (An "SQLite is an experimental feature" warning on Node 22 is expected.)
2. At https://discord.com/developers/applications create an application, open **Bot**, and copy the token. No privileged intents are needed.
3. Under **OAuth2 > URL Generator** pick scopes `bot` and `applications.commands`, and permissions View Channels, Send Messages, Embed Links, Read Message History. Open the URL to invite the bot.
4. Copy `.env.example` to `.env`; fill in `DISCORD_TOKEN` and `GUILD_ID` (right-click your server > Copy Server ID, with Developer Mode on).
5. Run `npm install`, then `npm start`.

Keep the token private. The bot is online only while this process runs, so host it on an always-on machine with persistent disk.

## First-time configuration (in Discord)
1. `/set-admin-role` (needs Manage Server). Make the role mentionable if you want it pinged.
2. Create channels. Review channels must be **private** (they show player IDs) and the bot needs access to them.
3. `/set-channels` for each category: `review`, `list`, `announcements`. FREE and PAID cannot share a review or list channel.
4. `/set-entry-fee` for `1v1 PAID` and `2v2 PAID` (and 4v4 if it should cost money).
5. There is **no slot limit** by default. Use `/set-slot-limit` only if you want one (0 removes it again).
6. Registration is **open 24/7 by default**. PAID categories stay blocked until you set a fee. `/close-tdm` and `/open-tdm` are optional.
7. `/create-tdm-panel` in your registration channel.

## Commands
| Command | What it does |
|---|---|
| `/create-tdm-panel` | Posts the panel (slots update automatically) |
| `/open-tdm`, `/close-tdm` | Open or close one or all categories. `new_round:True` empties the slots for the next tournament; old records stay in the database |
| `/set-entry-fee` | Fee and payment instructions |
| `/set-slot-limit` | Players (1v1) or teams |
| `/set-channels` | Review, list and announcement channels |
| `/set-approval` | Manual (default) or automatic approval |
| `/set-admin-role` | TDM admin role |
| `/view-registrations` | Paged list with a select menu to open and review entries |
| `/approve-registration`, `/reject-registration`, `/remove-registration` | Manage by Registration ID (autocompletes) |
| `/create-tdm-match` | Date `YYYY-MM-DD`, time `HH:MM` (IST unless `UTC_OFFSET` is changed) |
| `/announce-tdm-match` | Posts the match; room ID and password are DMed to approved entries only |

Admins are members with Manage Server or the TDM admin role. Discord shows the commands to everyone, but the bot refuses non-admins. You can hide them under Server Settings > Integrations.

## Behaviour
- **Categories:** 1v1, 2v2 and 4v4, each with FREE and PAID. Each has its own settings, list, limit, matches and approval mode.
- **Forms:** Discord allows 5 boxes per form, so a player is typed as `Name, BGMI ID`, and 4v4 has two steps. The IGL is Player 1.
- **Slots:** unlimited unless you set a limit. With a limit, pending and approved entries hold a slot; rejected and removed entries free it.
- **Duplicates:** within a category and round, a Discord account, BGMI ID or team name can appear once.
- **Payments:** the bot does **not** collect or verify money. Check payment yourself before approving.
- **Discord ID:** prefilled with the user's own ID. It can be edited and is not checked against a real account.
- **Match reminders:** the match time is displayed; nothing is posted automatically at that time.

## Matchmaking queue
Approved entries wait in a queue, separately for each category. When two are waiting, the bot matches them (oldest registration first), DMs both, and posts the pairing in the announcements channel. The public list and "My Registration Status" show who is waiting and who plays whom.

- With manual approval, an entry joins the queue only after an admin approves it. Use `/set-approval auto_approve:True` for instant matching (sensible for FREE only).
- If a matched entry is removed, the opponent returns to the queue.
- An odd entry waits until another joins.
- `new_round:True` starts a fresh queue.
- The bot does not track winners or build knockout brackets.

## Match role and IDP channel
Each matched pair gets a role (`TDM 1v1-free-r1-m1`) and a private channel (`idp-1v1-free-r1-m1`) visible to that role, the TDM admin role and server administrators.

- **The bot also needs Manage Roles and Manage Channels** (Server Settings > Roles > the bot's role). Without Administrator, it may also need those permissions on the chosen category.
- Set `/set-admin-role` first, so your staff can see the channels.
- Optional: `/set-channels idp_category:` puts the channels in a folder (Discord allows 50 per category).
- Players can **read** the channel but not write in it, react or start threads. Only admins and the bot can post.
- `/send-idp` (inside the channel) posts the room ID and password. `/close-idp` deletes the channel and role.
- Rooms are also deleted when a player is removed or a new round starts. Deleting removes the chat history.
- The role goes to the person who registered and the Discord ID entered (the team leader or IGL). Other teammates have no Discord ID on the form.

## History channel
`/set-channels category:... history:#channel` makes the bot log every match: when it starts, finishes (`/close-idp`) or is cancelled. Each entry names both sides, shows how many players are in the match, and the footer carries the category's running totals (matches and players). Like the review and list channels, FREE and PAID need separate history channels.

## Backup and tests
Stop the bot, then copy the `data/` folder. `npm test` runs the flows against simulated Discord interactions.
