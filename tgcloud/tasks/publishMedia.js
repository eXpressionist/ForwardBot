import { db } from 'sdk';
import { sql } from 'sdk/db';
import { isAllowed, settings } from '../lib/chats.js';
import { publish, wakePublisher } from '../lib/media.js';

const MAX_ATTEMPTS = 5;
const DAY_MS = 86_400_000;

async function publishOne(key, target) {
  const { rows: [job] } = await db.run(sql`
    UPDATE media_jobs SET status = 'sending', attempts = attempts + 1, due_at = ${Date.now()}
    WHERE job_key = ${key} AND status = 'pending' AND due_at <= ${Date.now()}
    RETURNING chat_id, is_album, items, attempts
  `);
  if (!job) return;

  let status = 'skipped';
  try {
    if (await isAllowed(job.chat_id)) {
      await publish(job, target);
      status = 'done';
    }
  } catch (error) {
    const delay = Math.ceil(error.parameters?.retry_after);
    if (error.code === 429 && delay > 0 && delay <= 86400 && job.attempts < MAX_ATTEMPTS) {
      await db.run(sql`
        UPDATE media_jobs SET status = 'pending', due_at = ${Date.now() + delay * 1000}
        WHERE job_key = ${key} AND status = 'sending'
      `);
      await wakePublisher(key, delay);
      return;
    }
    // An unknown transport failure may mean Telegram already accepted the message.
    console.error('Media job failed', key, error.code ?? error.name);
    status = 'failed';
  }
  await db.run(sql`
    UPDATE media_jobs SET status = ${status}, items = '{}', due_at = ${Date.now()}
    WHERE job_key = ${key} AND status = 'sending'
  `);
}

export default async function publishMedia(input = {}) {
  if (input.prune) {
    await db.run(sql`
      UPDATE media_jobs SET status = 'failed', items = '{}', due_at = ${Date.now()}
      WHERE status = 'sending' AND due_at < ${Date.now() - DAY_MS}
    `);
    await db.run(sql`
      DELETE FROM media_jobs WHERE status IN ('done', 'skipped', 'failed')
      AND due_at < ${Date.now() - 3 * DAY_MS}
    `);
    return;
  }
  const config = await settings();
  if (!config?.enabled) return;
  const target = Number(config.target_channel);
  if (input.key) {
    await publishOne(input.key, target);
    return;
  }
  const due = await db.all(sql`
    SELECT job_key FROM media_jobs WHERE status = 'pending' AND due_at <= ${Date.now()}
    ORDER BY due_at LIMIT 5
  `);
  for (const row of due) await publishOne(row.job_key, target);
}
