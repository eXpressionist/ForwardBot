import { isGroup, removeChat, settings, trackChat } from '../lib/chats.js';

export default async function onMembership({ chat, new_chat_member: member }) {
  if (!isGroup(chat) || !(await settings())?.enabled) return;
  if (member.status === 'administrator' || member.status === 'member' ||
      (member.status === 'restricted' && member.is_member)) {
    await trackChat(chat);
  } else if (['left', 'kicked', 'restricted'].includes(member.status)) {
    await removeChat(chat.id);
  }
}
