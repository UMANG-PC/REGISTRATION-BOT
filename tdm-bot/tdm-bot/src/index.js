require('dotenv').config({ quiet: true });
const { Client, Events, GatewayIntentBits } = require('discord.js');
const { createStore } = require('./db');
const { route } = require('./router');
const { definitions } = require('./commands');
const { refreshPanels } = require('./notify');

const { DISCORD_TOKEN, GUILD_ID, DATABASE_PATH = './data/tdm.db' } = process.env;
if (!DISCORD_TOKEN || !GUILD_ID) {
  console.error('Set DISCORD_TOKEN and GUILD_ID in .env (see .env.example).');
  process.exit(1);
}

const store = createStore(DATABASE_PATH);
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async (c) => {
  try {
    // Registering on one server makes commands appear immediately.
    await c.application.commands.set(definitions.map((d) => d.toJSON()), GUILD_ID);
    await refreshPanels(c, store, GUILD_ID);
    console.log(`TDM bot online as ${c.user.tag}`);
  } catch (err) {
    console.error('Startup failed:', err.message);
  }
});
client.on(Events.InteractionCreate, (i) => route(i, store));
client.on(Events.Error, (err) => console.error(err));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await client.destroy();
    store.close();
    process.exit(0);
  });
}

client.login(DISCORD_TOKEN).catch((err) => {
  console.error('Login failed:', err.message);
  process.exit(1);
});
