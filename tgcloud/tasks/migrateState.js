import { api, db } from 'sdk';
import { sql } from 'sdk/db';
import { settings } from '../lib/chats.js';

// Operator-only via tgcloud run. No handler, endpoint or schedule calls this task.
async function configure({ adminId, targetChannel }) {
  const isChannelId = Number.isSafeInteger(targetChannel) && targetChannel < 0;
  const isUsername = typeof targetChannel === 'string' && /^@[a-z0-9_]+$/i.test(targetChannel);
  if (!Number.isSafeInteger(adminId) || adminId <= 0 || (!isChannelId && !isUsername)) {
    throw new Error('Expected a positive adminId and a channel ID or @username');
  }
  const [bot, channel] = await Promise.all([api.getMe(), api.getChat({ chat_id: targetChannel })]);
  if (channel.type !== 'channel') throw new Error('The target must be a channel');
  const member = await api.getChatMember({ chat_id: channel.id, user_id: bot.id });
  if (member.status !== 'creator' && !(member.status === 'administrator' && member.can_post_messages)) {
    throw new Error('The bot needs permission to post to the target channel');
  }

  const result = await db.run(sql`
    INSERT INTO bot_settings (id, admin_id, target_channel) VALUES (1, ${adminId}, ${String(channel.id)})
    ON CONFLICT(id) DO UPDATE SET admin_id = excluded.admin_id, target_channel = excluded.target_channel
    WHERE bot_settings.enabled = 0
  `);
  if (!result.rowsAffected) throw new Error('Disable the Serverless bot before reconfiguring');
  return { bot: bot.username, adminId, targetChannel: channel.id };
}

async function importChats(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 50 || rows.some((row) =>
    !row || !Number.isSafeInteger(row.chat_id) || row.chat_id >= 0 ||
    typeof row.chat_title !== 'string' || ![0, 1].includes(row.is_whitelisted) ||
    typeof row.updated_at !== 'string')) {
    throw new Error('Expected a batch of 1 to 50 valid tracked_chats rows');
  }
  const config = await settings();
  if (!config || config.enabled) throw new Error('Configure the bot and keep it disabled during import');
  const result = await db.run(sql`
    INSERT INTO tracked_chats (chat_id, chat_title, is_whitelisted, updated_at)
    SELECT json_extract(value, '$.chat_id'), json_extract(value, '$.chat_title'),
      json_extract(value, '$.is_whitelisted'), json_extract(value, '$.updated_at')
    FROM json_each(${JSON.stringify(rows)})
    WHERE EXISTS (SELECT 1 FROM bot_settings WHERE id = 1 AND enabled = 0)
    ON CONFLICT(chat_id) DO UPDATE SET chat_title = excluded.chat_title,
      is_whitelisted = excluded.is_whitelisted, updated_at = excluded.updated_at
  `);
  if (result.rowsAffected !== rows.length) throw new Error('The import batch was not applied');
  return { imported: result.rowsAffected };
}

async function inspect() {
  const chats = await db.get(sql`
    SELECT count(*) AS total, coalesce(sum(is_whitelisted), 0) AS allowed FROM tracked_chats
  `);
  const jobs = await db.all(sql`SELECT status, count(*) AS count FROM media_jobs GROUP BY status`);
  return { settings: await settings(), chats, jobs };
}

async function applyAction(input) {
  switch (input.action ?? 'inspect') {
    case 'configure':
      return configure(input);
    case 'import':
      return importChats(input.rows);
    case 'enable': {
      const result = await db.run(sql`UPDATE bot_settings SET enabled = 1 WHERE id = 1`);
      if (!result.rowsAffected) throw new Error('Configure the bot before enabling it');
      return inspect();
    }
    case 'disable':
      await db.run(sql`UPDATE bot_settings SET enabled = 0 WHERE id = 1`);
      return inspect();
    case 'inspect':
      return inspect();
    default:
      throw new Error('Unknown migration action');
  }
}

export default async function migrateState(input = {}) {
  const result = await applyAction(input);
  console.info(JSON.stringify(result));
  return result;
}
