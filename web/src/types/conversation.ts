import type { AttachmentRef, JobImage } from '../api';

/** Conversation summary as stored server-side (the sidebar list). */
export interface ConversationSummary {
  id: string;
  ownerId?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

/** A chat message. Server fields first; `streaming`/`phase`/`progress`/`reasoning` are client-only
 *  live-state used while a job's SSE stream is attached (never persisted). */
export interface ChatMessageData {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  text: string;
  attachments: AttachmentRef[];
  images?: JobImage[];
  jobId?: string;
  state: 'pending' | 'done' | 'failed' | 'cancelled';
  error?: string;
  createdAt: number;
  // client-only stream state
  streaming?: boolean;
  phase?: string;
  progress?: { value: number; max: number; node?: string; etaSeconds?: number } | null;
  /** The model's reasoning/thinking stream (thinking-capable models only). */
  reasoning?: string;
}