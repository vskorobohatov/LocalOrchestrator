export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessageData[];
  createdAt: number;
  updatedAt: number;
}

export interface ChatMessageData {
  id: string;
  role: "user" | "assistant";
  text?: string;
  pending?: boolean;
  error?: boolean;
  phase?: string;
  images?: string[];
  jobId?: string;
}