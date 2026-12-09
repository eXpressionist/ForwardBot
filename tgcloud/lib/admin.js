import { api, db } from 'sdk';
import { sql } from 'sdk/db';

const PAGE_SIZE = 25;

export async function chatMenu(page = 0) {
  const { count } = await db.get(sql`SELECT count(*) AS count FROM tracked_chats`);
  page = Math.min(page, Math.max(0, Math.ceil(count / PAGE_SIZE) - 1));
  const chats = await db.all(sql`
    SELECT chat_id, chat_title, is_whitelisted FROM tracked_chats
    ORDER BY chat_title COLLATE NOCASE, chat_id LIMIT ${PAGE_SIZE} OFFSET ${PAGE_SIZE * page}
  `);
  const keyboard = chats.map((chat) => {
    const title = Array.from(chat.chat_title.trim() || 'Untitled chat');
    const label = title.length > 42 ? `${title.slice(0, 41).join('')}\u2026` : title.join('');
    return [{
      text: `${chat.is_whitelisted ? '\u2705 Allowed' : '\u274c Blocked'} \u00b7 ${label}`,
      callback_data: `toggle_chat:${chat.chat_id}:${page}`,
    }];
  });
  const navigation = [];
  if (page > 0) navigation.push({ text: '\u2190', callback_data: `chats_page:${page - 1}` });
  if ((page + 1) * PAGE_SIZE < count) {
    navigation.push({ text: '\u2192', callback_data: `chats_page:${page + 1}` });
  }
  if (navigation.length) keyboard.push(navigation);
  const description = count
    ? 'Tap a chat to toggle whether media from it is copied to the target channel.'
    : 'No groups are tracked yet. Use /track in an existing group or add the bot to a group.';
  return { text: `<b>Tracked chats</b>\n\n${description}`, parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard } };
}

export async function toggleChat(chatId) {
  const { rows } = await db.run(sql`
    UPDATE tracked_chats SET is_whitelisted = 1 - is_whitelisted,
      updated_at = ${new Date().toISOString()}
    WHERE chat_id = ${chatId}
    RETURNING is_whitelisted
  `);
  return rows[0];
}

export async function editMenu(query, page) {
  let destination;
  if (query.message?.date) {
    destination = { chat_id: query.message.chat.id, message_id: query.message.message_id };
  } else if (query.inline_message_id) {
    destination = { inline_message_id: query.inline_message_id };
  } else {
    return;
  }
  try {
    await api.editMessageText({ ...destination, ...await chatMenu(page) });
  } catch (error) {
    if (error.code !== 400 || !error.description?.includes('message is not modified')) throw error;
  }
}
