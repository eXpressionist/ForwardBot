import { index, integer, table, text } from 'sdk/db';

export const trackedChats = table('tracked_chats', {
  chatId: integer('chat_id').primaryKey(),
  chatTitle: text('chat_title').notNull(),
  isWhitelisted: integer('is_whitelisted').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

export const botSettings = table('bot_settings', {
  id: integer('id').primaryKey(),
  adminId: integer('admin_id').notNull(),
  targetChannel: text('target_channel').notNull(),
  enabled: integer('enabled').notNull().default(0),
});

export const mediaJobs = table('media_jobs', {
  key: text('job_key').notNull().primaryKey(),
  chatId: integer('chat_id').notNull(),
  isAlbum: integer('is_album').notNull(),
  items: text('items').notNull(),
  status: text('status').notNull().default('pending'),
  dueAt: integer('due_at').notNull(),
  attempts: integer('attempts').notNull().default(0),
}, (t) => ({ due: index('media_jobs_status_due').on(t.status, t.dueAt) }));
