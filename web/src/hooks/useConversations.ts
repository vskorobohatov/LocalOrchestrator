import { useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../store';
import {
  setList,
  setMessages,
  upsertConversation,
  removeConversation,
} from '../store/slices/conversationsSlice';
import { api } from '../api';
import type { ChatMessageData } from '../types/conversation';

/** Server-backed conversation access: fetch actions here, cached state via redux. */
export function useConversations() {
  const dispatch = useDispatch<AppDispatch>();
  const conversations = useSelector((state: RootState) => state.conversations);

  const loadList = useCallback(async () => {
    const items = await api.listConversations();
    dispatch(setList(items));
    return items;
  }, [dispatch]);

  const open = useCallback(
    async (conversationId: string): Promise<ChatMessageData[]> => {
      const { conversation, messages } = await api.getConversation(conversationId);
      // Keep the sidebar/header title fresh even when the list cache is stale.
      dispatch(upsertConversation(conversation));
      dispatch(setMessages({ conversationId, messages: messages as ChatMessageData[] }));
      return messages as ChatMessageData[];
    },
    [dispatch],
  );

  const createNow = useCallback(async (): Promise<string> => {
    const conversation = await api.createConversation();
    dispatch(upsertConversation(conversation));
    return conversation.id;
  }, [dispatch]);

  const rename = useCallback(
    async (id: string, title: string) => {
      const { conversation } = await api.renameConversation(id, title);
      dispatch(upsertConversation(conversation));
    },
    [dispatch],
  );

  const remove = useCallback(
    async (id: string) => {
      await api.deleteConversation(id);
      dispatch(removeConversation(id));
    },
    [dispatch],
  );

  return { conversations, loadList, open, createNow, rename, remove };
}