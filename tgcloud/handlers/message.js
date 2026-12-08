import { api } from 'sdk';
import { chatMenu } from '../lib/admin.js';
import { isAllowed, isGroup, settings, trackChat } from '../lib/chats.js';
import { mediaItem, queueMedia } from '../lib/media.js';

async function commandForBot(text) {
  const match = text?.match(/^\/(start|chats|track)(?:@([a-z0-9_]+))?(?=\s|$)/i);
  if (!match) return null;
  if (match[2]) {
    const bot = await api.getMe();
    const usernames = [bot.username, ...(bot.active_usernames ?? [])];
    if (!usernames.some((name) => name?.toLowerCase() === match[2].toLowerCase())) return null;
  }
  return match[1].toLowerCase();
}

export default async function onMessage(message) {
  const { chat } = message;
  const item = isGroup(chat) ? mediaItem(message) : null;
  const command = await commandForBot(message.text);
  if (!item && !command) return;

  const config = await settings();
  if (!config?.enabled) return;
  const isAdmin = message.from?.id === config.admin_id;
  if (command === 'track' && isGroup(chat)) {
    await trackChat(chat);
    if (isAdmin) {
      await api.sendMessage({ chat_id: chat.id,
        text: 'Chat registered. Open /chats in private chat to allow or block it.',
        reply_parameters: { message_id: message.message_id } });
    }
  } else if (command === 'chats' && isAdmin) {
    await api.sendMessage({ chat_id: chat.id, ...await chatMenu() });
  } else if (command === 'start' && isAdmin) {
    await api.sendMessage({ chat_id: chat.id,
      text: 'Bot is running. Add it to groups, then use /chats here to allow or block media copying.' });
  } else if (item) {
    await trackChat(chat);
    if (await isAllowed(chat.id)) await queueMedia(message, item);
  }
}
