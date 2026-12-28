import { api } from '../api';

/**
 * One-time import of the pre-server conversations that lived in localStorage.
 * Text only: legacy images were blob: URLs, which are already dead after a reload,
 * so they cannot be resurrected. Best effort per conversation - one bad item never
 * blocks the rest, and the legacy key is removed at the end either way.
 */

const LEGACY_KEY = 'lo_conversations';

interface LegacyMessage {
  role?: string;
  text?: string;
}

interface LegacyConversation {
  id?: string;
  title?: string;
  messages?: LegacyMessage[];
}

export function hasLegacyConversations(): boolean {
  try {
    return localStorage.getItem(LEGACY_KEY) !== null;
  } catch {
    return false;
  }
}

export async function migrateLegacyConversations(): Promise<number> {
  let parsed: { items?: LegacyConversation[] };
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (raw === null) return 0;
    parsed = JSON.parse(raw) as { items?: LegacyConversation[] };
  } catch {
    localStorage.removeItem(LEGACY_KEY);
    return 0;
  }

  const legacy = (parsed.items ?? []).filter(
    (conversation) => Array.isArray(conversation.messages) && conversation.messages.length > 0,
  );
  let imported = 0;
  // Oldest first so server-side timestamps keep a natural ordering.
  for (const conversation of [...legacy].reverse()) {
    try {
      const title = typeof conversation.title === 'string' && conversation.title !== 'New chat' ? conversation.title : undefined;
      const created = await api.createConversation(title);
      for (const message of conversation.messages ?? []) {
        if ((message.role !== 'user' && message.role !== 'assistant') || typeof message.text !== 'string') continue;
        if (message.text.trim().length === 0) continue;
        await api.addMessage(created.id, message.role, message.text.slice(0, 32_000));
      }
      imported += 1;
    } catch {
      // Skip this conversation and continue with the next.
    }
  }
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    // storage unavailable; hasLegacyConversations() will simply retry next launch
  }
  return imported;
}