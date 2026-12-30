import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { ChatMessageData, ConversationSummary } from '../../types/conversation';

/**
 * Conversations live on the server now; this slice is a read-through cache plus the
 * live streaming state of the open conversation's messages (streaming/phase/progress
 * fields are client-only and never persisted).
 */
interface ConversationsState {
  items: ConversationSummary[];
  loaded: boolean;
  messages: ChatMessageData[];
  /** Which conversation the cached messages belong to (null while loading/none). */
  messagesFor: string | null;
}

const initialState: ConversationsState = { items: [], loaded: false, messages: [], messagesFor: null };

const conversationsSlice = createSlice({
  name: 'conversations',
  initialState,
  reducers: {
    setList(state, action: PayloadAction<ConversationSummary[]>) {
      state.items = action.payload;
      state.loaded = true;
    },
    upsertConversation(state, action: PayloadAction<ConversationSummary>) {
      const index = state.items.findIndex((c) => c.id === action.payload.id);
      if (index === -1) state.items.unshift(action.payload);
      else state.items[index] = action.payload;
    },
    patchConversationTitle(state, action: PayloadAction<{ id: string; title: string }>) {
      const conversation = state.items.find((c) => c.id === action.payload.id);
      if (conversation !== undefined) conversation.title = action.payload.title;
    },
    removeConversation(state, action: PayloadAction<string>) {
      state.items = state.items.filter((c) => c.id !== action.payload);
      if (state.messagesFor === action.payload) {
        state.messages = [];
        state.messagesFor = null;
      }
    },
    setMessages(state, action: PayloadAction<{ conversationId: string; messages: ChatMessageData[] }>) {
      state.messages = action.payload.messages;
      state.messagesFor = action.payload.conversationId;
    },
    clearMessages(state) {
      state.messages = [];
      state.messagesFor = null;
    },
    appendMessage(state, action: PayloadAction<ChatMessageData>) {
      state.messages.push(action.payload);
    },
    patchMessage(state, action: PayloadAction<{ messageId: string; updates: Partial<ChatMessageData> }>) {
      const message = state.messages.find((m) => m.id === action.payload.messageId);
      if (message === undefined) return;
      Object.assign(message, action.payload.updates);
    },
    appendDelta(state, action: PayloadAction<{ messageId: string; text: string }>) {
      const message = state.messages.find((m) => m.id === action.payload.messageId);
      if (message !== undefined) message.text += action.payload.text;
    },
    setText(state, action: PayloadAction<{ messageId: string; text: string }>) {
      const message = state.messages.find((m) => m.id === action.payload.messageId);
      if (message !== undefined) message.text = action.payload.text;
    },
    appendReasoningDelta(state, action: PayloadAction<{ messageId: string; text: string }>) {
      const message = state.messages.find((m) => m.id === action.payload.messageId);
      if (message !== undefined) message.reasoning = (message.reasoning ?? '') + action.payload.text;
    },
    setReasoning(state, action: PayloadAction<{ messageId: string; text: string }>) {
      const message = state.messages.find((m) => m.id === action.payload.messageId);
      if (message !== undefined) message.reasoning = action.payload.text;
    },
    clearAll(state) {
      state.items = [];
      state.loaded = false;
      state.messages = [];
      state.messagesFor = null;
    },
  },
});

export const {
  setList,
  upsertConversation,
  patchConversationTitle,
  removeConversation,
  setMessages,
  clearMessages,
  appendMessage,
  patchMessage,
  appendDelta,
  setText,
  appendReasoningDelta,
  setReasoning,
  clearAll,
} = conversationsSlice.actions;
export default conversationsSlice.reducer;