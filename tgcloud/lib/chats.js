import { db } from 'sdk';
import { sql } from 'sdk/db';

export function isGroup(chat) {
  return chat.type === 'group' || chat.type === 'supergroup';
}

export function chatTitle(chat) {
  return chat.title || String(chat.id);
}

export function settings() {
  return db.get(sql`SELECT admin_id, target_channel, enabled FROM bot_settings WHERE id = 1`);
}

export function trackChat(chat) {
  return db.run(sql`
    INSERT INTO tracked_chats (chat_id, chat_title, updated_at)
    VALUES (${chat.id}, ${chatTitle(chat)}, ${new Date().toISOString()})
    ON CONFLICT(chat_id) DO UPDATE SET
      chat_title = excluded.chat_title, updated_at = excluded.updated_at
  `);
}

export function removeChat(chatId) {
  return db.run(sql`DELETE FROM tracked_chats WHERE chat_id = ${chatId}`);
}

export async function isAllowed(chatId) {
  const chat = await db.get(sql`SELECT is_whitelisted FROM tracked_chats WHERE chat_id = ${chatId}`);
  return chat?.is_whitelisted === 1;
}
