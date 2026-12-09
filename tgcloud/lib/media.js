import { api, db, tasks } from 'sdk';
import { sql } from 'sdk/db';
import { chatTitle } from './chats.js';

const ALBUM_DELAY_SECONDS = 3;
const CAPTION_LIMIT = 1024;

export function mediaItem(message) {
  if (message.forward_origin != null || message.forward_date != null ||
      message.is_automatic_forward || message.has_protected_content) return null;

  let type;
  let file;
  if (message.photo?.length) {
    type = 'photo';
    file = message.photo[message.photo.length - 1];
  } else if (message.video) {
    type = 'video';
    file = message.video;
  } else if (/^(image|video)\//i.test(message.document?.mime_type ?? '')) {
    type = 'document';
    file = message.document;
  }
  if (!file?.file_id) return null;

  const { chat, message_id: id } = message;
  const privateId = chat.type === 'supergroup' ? String(chat.id).match(/^-100(\d+)$/)?.[1] : null;
  const link = chat.username ? `https://t.me/${chat.username}/${id}`
    : privateId ? `https://t.me/c/${privateId}/${id}` : null;
  return { id, type, media: file.file_id, caption: message.caption ?? '', title: chatTitle(chat), link };
}

function truncate(text, limit) {
  if (text.length <= limit) return text;
  if (limit <= 3) return '';
  // A UTF-16 budget also works for captions containing emoji; never split a surrogate pair.
  return `${text.slice(0, limit - 3).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}...`;
}

export function sourceCaption(caption, { title, link }) {
  const prefix = '\u{1F4E2} Source: ';
  const url = link ? `\n${link}` : '';
  const source = `${prefix}${truncate(title, CAPTION_LIMIT - prefix.length - url.length)}${url}`;
  const base = truncate(caption.trim(), CAPTION_LIMIT - source.length - 2);
  return base ? `${base}\n\n${source}` : source;
}

export async function queueMedia(message, item) {
  const album = message.media_group_id;
  const chatId = message.chat.id;
  const key = album ? `${chatId}:album:${album}` : `${chatId}:message:${item.id}`;
  const delay = album ? ALBUM_DELAY_SECONDS : 0;
  const dueAt = Date.now() + delay * 1000;
  const itemPath = `$."${item.id}"`;

  // A single write deduplicates both concurrent updates and Telegram redeliveries.
  const result = await db.run(sql`
    INSERT INTO media_jobs (job_key, chat_id, is_album, items, due_at)
    VALUES (${key}, ${chatId}, ${album ? 1 : 0}, ${JSON.stringify({ [item.id]: item })}, ${dueAt})
    ON CONFLICT(job_key) DO UPDATE SET
      items = json_insert(media_jobs.items, ${itemPath}, json(${JSON.stringify(item)})),
      due_at = max(media_jobs.due_at, excluded.due_at)
    WHERE media_jobs.status = 'pending' AND json_type(media_jobs.items, ${itemPath}) IS NULL
  `);
  if (result.rowsAffected) await wakePublisher(key, delay);
}

export async function wakePublisher(key, delay) {
  try {
    await tasks.enqueue('publishMedia', { key }, { delay });
  } catch (error) {
    // The periodic recovery task will revisit the committed job.
    console.warn('Could not enqueue media job', key, error.type ?? error.name);
  }
}

export async function publish(job, target) {
  const items = Object.values(JSON.parse(job.items)).sort((a, b) => a.id - b.id);
  const first = items[0];
  const caption = sourceCaption(items.find((item) => item.caption.trim())?.caption ?? '', first);
  if (items.length === 1 || !job.is_album) {
    await api.copyMessage({ chat_id: target, from_chat_id: job.chat_id, message_id: first.id, caption });
    return;
  }
  await api.sendMediaGroup({ chat_id: target, media: items.map(({ type, media }, index) => (
    index === 0 ? { type, media, caption } : { type, media }
  )) });
}
