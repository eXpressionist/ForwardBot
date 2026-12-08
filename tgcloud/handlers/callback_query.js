import { api } from 'sdk';
import { editMenu, toggleChat } from '../lib/admin.js';
import { settings } from '../lib/chats.js';

export default async function onCallback(query) {
  const toggle = query.data?.match(/^toggle_chat:(-?\d+)(?::(\d+))?$/);
  const navigate = query.data?.match(/^chats_page:(\d+)$/);
  if (!toggle && !navigate) return;
  const answer = (params = {}) => api.answerCallbackQuery({ callback_query_id: query.id, ...params });
  const config = await settings();
  if (!config?.enabled || query.from.id !== config.admin_id) {
    await answer({ text: 'Not allowed.', show_alert: true });
    return;
  }

  const page = Number((toggle ? toggle[2] : navigate[1]) ?? 0);
  if (toggle) {
    const chatId = Number(toggle[1]);
    const changed = Number.isSafeInteger(chatId) ? await toggleChat(chatId) : null;
    if (!changed) await answer({ text: 'Chat is no longer tracked.', show_alert: true });
    else await answer({ text: changed.is_whitelisted ? 'Chat is now allowed.' : 'Chat is now blocked.' });
  } else {
    await answer();
  }
  await editMenu(query, page);
}
