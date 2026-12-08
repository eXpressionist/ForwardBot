import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, test } from 'node:test';

// Run the real handlers and SQL locally; record calls that would reach Telegram.
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'sdk' || specifier === 'sdk/db') {
    return { url: import.meta.url, shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });

let sqlite;
let scheduled;
let calls;
let floodOnce;
export const sql = (parts, ...values) => ({ query: parts.join('?'), values });
export const db = {
  get: ({ query, values }) => sqlite.prepare(query).get(...values),
  all: ({ query, values }) => sqlite.prepare(query).all(...values),
  run({ query, values }) {
    const statement = sqlite.prepare(query);
    if (/\bRETURNING\b/i.test(query)) {
      const rows = statement.all(...values);
      return { rows, rowsAffected: rows.length };
    }
    return { rows: [], rowsAffected: statement.run(...values).changes };
  },
};
export const tasks = { enqueue(name, args, { delay }) { scheduled.push({ name, args, delay }); } };
export const api = new Proxy({}, { get(_target, method) {
  return async (params) => {
    calls.push({ method, params });
    if (method === 'getMe') return { id: 1234, username: 'test_bot' };
    if (method === 'getChat') return { id: -1005678, type: 'channel' };
    if (method === 'getChatMember') return { status: 'administrator', can_post_messages: true };
    if (method === 'copyMessage' && floodOnce) {
      floodOnce = false;
      throw Object.assign(new Error('Flood control'), { code: 429, parameters: { retry_after: 4 } });
    }
  };
} });

// Compile the subset of the schema DSL ForwardBot uses into local SQLite.
function column(name, type) {
  let ddl = `${name} ${type}`;
  return {
    name,
    toString: () => ddl,
    notNull() { ddl += ' NOT NULL'; return this; },
    primaryKey() { ddl += ' PRIMARY KEY'; return this; },
    default(value) { ddl += ` DEFAULT ${JSON.stringify(value)}`; return this; },
  };
}
export const integer = (name) => column(name, 'INTEGER');
export const text = (name) => column(name, 'TEXT');
export const index = (name) => ({ on: (...fields) => ({ name, fields }) });
export const table = (name, columns, extras) => ({ name, columns, indexes: extras?.(columns) ?? {} });

// Import after the SDK hook and local SDK bindings are ready.
let schema;
let onMessage;
let onMembership;
let onCallback;
let publishMedia;
let migrateState;
let sourceCaption;
beforeEach(async () => {
  schema ??= await import('../tgcloud/schema.js');
  onMessage ??= (await import('../tgcloud/handlers/message.js')).default;
  onMembership ??= (await import('../tgcloud/handlers/my_chat_member.js')).default;
  onCallback ??= (await import('../tgcloud/handlers/callback_query.js')).default;
  publishMedia ??= (await import('../tgcloud/tasks/publishMedia.js')).default;
  migrateState ??= (await import('../tgcloud/tasks/migrateState.js')).default;
  sourceCaption ??= (await import('../tgcloud/lib/media.js')).sourceCaption;
  sqlite?.close();
  sqlite = new DatabaseSync(':memory:');
  for (const { name, columns, indexes } of Object.values(schema)) {
    sqlite.exec(`CREATE TABLE ${name} (${Object.values(columns).join(', ')})`);
    for (const entry of Object.values(indexes)) {
      sqlite.exec(`CREATE INDEX ${entry.name} ON ${name} (${entry.fields.map((field) => field.name).join(', ')})`);
    }
  }
  calls = [];
  scheduled = [];
  floodOnce = false;
});

const chat = { id: -1001234567890, type: 'supergroup', title: 'Source chat' };
const legacy = { chat_id: chat.id, chat_title: chat.title, is_whitelisted: 1, updated_at: '2026-12-08' };
const configure = () => migrateState({ action: 'configure', adminId: 701, targetChannel: '@target' });
async function setupAllowedChat() {
  await configure();
  await migrateState({ action: 'import', rows: [legacy] });
  await migrateState({ action: 'enable' });
  calls = [];
}

function photo(id, extra = {}) {
  return { chat, message_id: id, photo: [{ file_id: `photo-${id}` }], ...extra };
}

test('migration preserves allowlist, validates target, and leaves forwarding off until enabled', async () => {
  assert.equal((await configure()).targetChannel, -1005678);
  const blocked = { ...legacy, chat_id: -567, is_whitelisted: 0, chat_title: 'Caf\u00e9 \u{1F4F7}' };
  await migrateState({ action: 'import', rows: [legacy, blocked] });
  await migrateState({ action: 'import', rows: [legacy, blocked] });
  const result = await migrateState({ action: 'inspect' });
  assert.equal(result.settings.enabled, 0);
  assert.equal(result.chats.total, 2);
  assert.equal(result.chats.allowed, 1);
  assert.equal(sqlite.prepare('SELECT chat_title FROM tracked_chats WHERE chat_id = -567').get().chat_title,
    blocked.chat_title);
  await onMessage(photo(1));
  assert.equal(scheduled.length, 0);
  await migrateState({ action: 'enable' });
  await assert.rejects(migrateState({ action: 'import', rows: [legacy] }), /disabled/);
});

test('original chat and channel authors pass, forwards and protected media are ignored', async () => {
  await setupAllowedChat();
  await onMessage(photo(10, { sender_chat: chat }));
  await onMessage(photo(11, { sender_chat: { id: -100888, type: 'channel' } }));
  await onMessage(photo(12, { forward_origin: { type: 'channel' } }));
  await onMessage(photo(13, { is_automatic_forward: true }));
  await onMessage(photo(14, { has_protected_content: true }));
  await onMessage(photo(15, { forward_date: 42 }));
  await onMessage(photo(10, { sender_chat: chat }));
  assert.equal(scheduled.length, 2);
  for (const job of scheduled) await publishMedia(job.args);
  assert.deepEqual(calls.map(({ params }) => params.message_id), [10, 11]);
  assert.match(calls[0].params.caption, /Source: Source chat\nhttps:\/\/t.me\/c\/1234567890\/10$/);
});

test('album waits for the last item and only one publisher sends the ordered album', async () => {
  await setupAllowedChat();
  await onMessage(photo(22, { media_group_id: 'abc', caption: 'Original caption' }));
  await onMessage({ chat, message_id: 21, media_group_id: 'abc', video: { file_id: 'video-21' } });
  await publishMedia(scheduled[0].args);
  assert.equal(calls.length, 0);
  sqlite.exec('UPDATE media_jobs SET due_at = 0');
  await Promise.all(scheduled.map((job) => publishMedia(job.args)));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'sendMediaGroup');
  const media = calls[0].params.media;
  assert.deepEqual(media.map((item) => item.media), ['video-21', 'photo-22']);
  assert.match(media[0].caption, /^Original caption\n\n.*\/21$/s);
  assert.equal(media[1].caption, undefined);
  await onMessage(photo(22, { media_group_id: 'abc' }));
  assert.equal(scheduled.length, 2);
});

test('a one-item document album uses copyMessage and retries explicit flood control', async () => {
  await setupAllowedChat();
  await onMessage({ chat, message_id: 1, media_group_id: 'docs',
    document: { mime_type: 'image/png', file_id: 'document' } });
  sqlite.exec('UPDATE media_jobs SET due_at = 0');
  floodOnce = true;
  await publishMedia(scheduled[0].args);
  assert.equal(scheduled[1].delay, 4);
  assert.equal(calls[0].method, 'copyMessage');
  sqlite.exec('UPDATE media_jobs SET due_at = 0');
  await publishMedia();
  assert.equal(calls.length, 2);
  assert.equal(sqlite.prepare('SELECT status FROM media_jobs').get().status, 'done');
});

test('membership and owner-only callback enforce the whitelist when a job runs', async () => {
  await setupAllowedChat();
  await onMessage(photo(1));
  const data = `toggle_chat:${chat.id}`;
  await onCallback({ id: 'other', from: { id: 702 }, data });
  assert.equal(calls.at(-1).params.show_alert, true);
  await onCallback({ id: 'owner', from: { id: 701 }, data });
  await publishMedia(scheduled[0].args);
  assert.equal(calls.some((call) => call.method === 'copyMessage'), false);
  await onMembership({ chat, new_chat_member: { status: 'left' } });
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM tracked_chats').get().count, 0);
  await onMembership({ chat, new_chat_member: { status: 'administrator' } });
  assert.equal(sqlite.prepare('SELECT is_whitelisted FROM tracked_chats').get().is_whitelisted, 0);
});

test('long emoji captions leave space for an intact source link', () => {
  const link = 'https://t.me/source/15';
  const caption = sourceCaption('\u{1F4F7}'.repeat(600), { title: 'Photo chat', link });
  assert.ok(caption.length <= 1024);
  assert.equal(caption.isWellFormed(), true);
  assert.ok(caption.endsWith(`Source: Photo chat\n${link}`));
});
