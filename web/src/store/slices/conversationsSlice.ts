import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { Conversation, ChatMessageData } from '../../types/conversation';

interface ConversationsState {
  items: Conversation[];
  activeId: string | null;
}

const loadConversations = (): ConversationsState => {
  try {
    const stored = localStorage.getItem('lo_conversations');
    if (stored !== null) {
      const parsed = JSON.parse(stored) as Partial<ConversationsState>;
      return { items: parsed.items ?? [], activeId: parsed.activeId ?? null };
    }
  } catch {
    localStorage.removeItem('lo_conversations');
  }
  return { items: [], activeId: null };
};

const saveConversations = (state: ConversationsState): void => {
  try {
    localStorage.setItem('lo_conversations', JSON.stringify(state));
  } catch {
    // storage unavailable; state stays in memory
  }
};

const initialState: ConversationsState = loadConversations();

const conversationsSlice = createSlice({
  name: 'conversations',
  initialState,
  reducers: {
    createConversation(state, action: PayloadAction<string>) {
      const conversation: Conversation = {
        id: action.payload,
        title: 'New chat',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      state.items.unshift(conversation);
      state.activeId = conversation.id;
      saveConversations(state);
    },
    setActiveConversation(state, action: PayloadAction<string | null>) {
      state.activeId = action.payload;
      saveConversations(state);
    },
    addMessage(state, action: PayloadAction<{ conversationId: string; message: ChatMessageData }>) {
      const conversation = state.items.find((c) => c.id === action.payload.conversationId);
      if (conversation === undefined) return;
      conversation.messages.push(action.payload.message);
      conversation.updatedAt = Date.now();
      if (conversation.title === 'New chat' && action.payload.message.role === 'user') {
        const text = (action.payload.message.text ?? '').trim();
        if (text.length > 0) {
          conversation.title = text.length > 48 ? `${text.slice(0, 48)}…` : text;
        }
      }
      saveConversations(state);
    },
    updateMessage(
      state,
      action: PayloadAction<{ conversationId: string; messageId: string; updates: Partial<ChatMessageData> }>,
    ) {
      const conversation = state.items.find((c) => c.id === action.payload.conversationId);
      if (conversation === undefined) return;
      const message = conversation.messages.find((m) => m.id === action.payload.messageId);
      if (message === undefined) return;
      const updates = action.payload.updates as Record<string, unknown>;
      const current = message as unknown as Record<string, unknown>;
      const changed = Object.keys(updates).some((key) => current[key] !== updates[key]);
      if (!changed) return;
      Object.assign(message, action.payload.updates);
      conversation.updatedAt = Date.now();
      saveConversations(state);
    },
    deleteConversation(state, action: PayloadAction<string>) {
      const index = state.items.findIndex((c) => c.id === action.payload);
      if (index === -1) return;
      state.items.splice(index, 1);
      if (state.activeId === action.payload) {
        state.activeId = state.items.length > 0 ? state.items[0].id : null;
      }
      saveConversations(state);
    },
    renameConversation(state, action: PayloadAction<{ id: string; title: string }>) {
      const conversation = state.items.find((c) => c.id === action.payload.id);
      if (conversation === undefined) return;
      conversation.title = action.payload.title;
      conversation.updatedAt = Date.now();
      saveConversations(state);
    },
    clearAllConversations(state) {
      state.items = [];
      state.activeId = null;
      saveConversations(state);
    },
  },
});

export const {
  createConversation,
  setActiveConversation,
  addMessage,
  updateMessage,
  deleteConversation,
  renameConversation,
  clearAllConversations,
} = conversationsSlice.actions;
export default conversationsSlice.reducer;