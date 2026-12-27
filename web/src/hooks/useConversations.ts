import { useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../store';
import {
  createConversation,
  setActiveConversation,
  addMessage,
  updateMessage,
  deleteConversation,
  renameConversation,
  clearAllConversations,
} from '../store/slices/conversationsSlice';
import type { ChatMessageData } from '../types/conversation';

export const useConversations = () => {
  const dispatch = useDispatch<AppDispatch>();
  const conversations = useSelector((state: RootState) => state.conversations);

  const create = useCallback((): string => {
    const id = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    dispatch(createConversation(id));
    return id;
  }, [dispatch]);

  return {
    conversations,
    createConversation: create,
    setActiveConversation: (id: string | null) => dispatch(setActiveConversation(id)),
    addMessage: (conversationId: string, message: ChatMessageData) =>
      dispatch(addMessage({ conversationId, message })),
    updateMessage: (conversationId: string, messageId: string, updates: Partial<ChatMessageData>) =>
      dispatch(updateMessage({ conversationId, messageId, updates })),
    deleteConversation: (id: string) => dispatch(deleteConversation(id)),
    renameConversation: (id: string, title: string) => dispatch(renameConversation({ id, title })),
    clearAllConversations: () => dispatch(clearAllConversations()),
  };
};