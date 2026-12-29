const { UserError } = require('./db');
const { handleComponent, ephemeral } = require('./components');
const { handleCommand, handleAutocomplete } = require('./commands');

async function route(i, store) {
  try {
    if (i.isAutocomplete()) return await handleAutocomplete(i, store);
    if (i.isChatInputCommand()) return await handleCommand(i, store);
    if (i.isButton() || i.isStringSelectMenu() || i.isModalSubmit()) return await handleComponent(i, store);
  } catch (err) {
    if (!(err instanceof UserError)) console.error(err);
    if (!i.isRepliable?.()) return;
    const content = err instanceof UserError ? `❌ ${err.message}` : '❌ Something went wrong. Please try again.';
    const send = i.deferred || i.replied ? i.followUp.bind(i) : i.reply.bind(i);
    await send(ephemeral({ content })).catch(() => {});
  }
}

module.exports = { route };
