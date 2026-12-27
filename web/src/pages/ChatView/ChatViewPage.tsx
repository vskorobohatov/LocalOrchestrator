import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, type Job } from '../../api';
import { useConversations } from '../../hooks/useConversations';
import { Button } from '../../components/Button/Button';
import { Icon } from '../../components/Icon/Icon';
import { PageHeader } from '../../components/PageHeader/PageHeader';
import { TextArea } from '../../components/TextField/TextField';
import { ChatMessage } from '../../components/ChatMessage/ChatMessage';
import './ChatViewPage.scss';

const SUGGESTIONS = [
  'A neon-lit rainstorm over a tokyo alley, cinematic',
  'Summarize what a local LLM orchestrator does',
  'Write a haiku about idle GPU fans',
];

const NEAR_BOTTOM_PX = 96;
const POLL_INTERVAL_MS = 1500;

export function ChatViewPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { conversations, createConversation, addMessage, updateMessage, renameConversation, deleteConversation } =
    useConversations();

  const conversation = conversations.items.find((c) => c.id === id) ?? null;
  const isDraft = id === 'new';

  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [atBottom, setAtBottom] = useState(true);

  const scrollRef = useRef<HTMLElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  const pendingJobs = useMemo(() => {
    if (conversation === null) return [];
    return conversation.messages
      .filter((m) => m.pending === true && m.jobId !== undefined)
      .map((m) => ({ messageId: m.id, jobId: m.jobId as string }));
  }, [conversation]);

  const busy = submitting || pendingJobs.length > 0;

  useEffect(() => {
    setRenaming(false);
    setConfirmingDelete(false);
  }, [id]);

  const resolveImages = useCallback(async (job: Job): Promise<string[]> => {
    if (job.resultImages === undefined) return [];
    const urls = await Promise.all(
      job.resultImages.map((image) => api.fetchArtifactBlobUrl(image.url).catch(() => '')),
    );
    return urls.filter((url) => url.length > 0);
  }, []);

  const pollJob = useCallback(
    async (conversationId: string, messageId: string, jobId: string) => {
      let job: Job;
      try {
        job = await api.getJob(jobId);
      } catch {
        return;
      }
      if (job.state === 'done') {
        const images = await resolveImages(job);
        updateMessage(conversationId, messageId, {
          pending: false,
          phase: undefined,
          jobId: undefined,
          text: job.resultText ?? 'Done.',
          images,
        });
        return;
      }
      if (job.state === 'failed' || job.state === 'cancelled') {
        updateMessage(conversationId, messageId, {
          pending: false,
          phase: undefined,
          jobId: undefined,
          error: true,
          text: job.error ?? `Job ${job.state}.`,
        });
        return;
      }
      updateMessage(conversationId, messageId, { pending: true, phase: job.phase });
    },
    [resolveImages, updateMessage],
  );

  useEffect(() => {
    if (conversation === null || pendingJobs.length === 0) return;
    const conversationId = conversation.id;
    const tick = () => {
      for (const entry of pendingJobs) void pollJob(conversationId, entry.messageId, entry.jobId);
    };
    tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [conversation, pendingJobs, pollJob]);

  const messageCount = conversation?.messages.length ?? 0;

  useEffect(() => {
    if (!atBottom) return;
    const el = scrollRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [messageCount, atBottom]);

  useEffect(() => {
    const el = areaRef.current;
    if (el === null) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  if (!isDraft && conversation === null) {
    return <Navigate to="/chats/new" replace />;
  }

  const handleScroll = () => {
    const el = scrollRef.current;
    if (el === null) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX);
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const prompt = draft.trim();
    if (prompt.length === 0 || busy) return;

    let conversationId: string = id as string;
    if (isDraft) {
      conversationId = createConversation();
      navigate(`/chats/${conversationId}`, { replace: true });
    }

    const userMessageId = `user-${Date.now()}`;
    const assistantMessageId = `msg-${Date.now() + 1}`;

    setDraft('');
    addMessage(conversationId, { id: userMessageId, role: 'user', text: prompt });
    addMessage(conversationId, { id: assistantMessageId, role: 'assistant', pending: true, phase: 'queued' });

    setSubmitting(true);
    try {
      const job = await api.submitJob(prompt);
      updateMessage(conversationId, assistantMessageId, { jobId: job.id });
    } catch (error) {
      updateMessage(conversationId, assistantMessageId, {
        pending: false,
        phase: undefined,
        error: true,
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const startRename = () => {
    if (conversation === null) return;
    setRenameValue(conversation.title);
    setRenaming(true);
  };

  const commitRename = () => {
    const next = renameValue.trim();
    if (conversation !== null && next.length > 0) renameConversation(conversation.id, next);
    setRenaming(false);
  };

  let headerActions;
  if (renaming) {
    headerActions = (
      <form
        className="lo-chatview__rename"
        onSubmit={(event) => {
          event.preventDefault();
          commitRename();
        }}
      >
        <input
          value={renameValue}
          onChange={(event) => setRenameValue(event.target.value)}
          onBlur={commitRename}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setRenaming(false);
          }}
          autoFocus
          placeholder="Chat title"
          aria-label="Chat title"
        />
        <Button type="submit" variant="icon" aria-label="Save title">
          <Icon name="check" size={16} />
        </Button>
      </form>
    );
  } else if (conversation !== null) {
    headerActions = confirmingDelete ? (
      <div className="lo-chatview__confirm">
        <span>Delete this chat?</span>
        <button
          type="button"
          className="lo-chatview__confirm-btn lo-chatview__confirm-btn--yes"
          onClick={() => deleteConversation(conversation.id)}
          aria-label="Confirm delete"
        >
          <Icon name="check" size={15} />
        </button>
        <button
          type="button"
          className="lo-chatview__confirm-btn"
          onClick={() => setConfirmingDelete(false)}
          aria-label="Cancel delete"
        >
          <Icon name="close" size={15} />
        </button>
      </div>
    ) : (
      <>
        <Button variant="icon" onClick={startRename} aria-label="Rename chat">
          <Icon name="pencil" size={16} />
        </Button>
        <Button
          variant="icon"
          className="lo-chatview__delete"
          onClick={() => setConfirmingDelete(true)}
          aria-label="Delete chat"
        >
          <Icon name="trash" size={16} />
        </Button>
      </>
    );
  }
  return (
    <div className="lo-chatview">
      <PageHeader title={conversation?.title ?? 'New chat'} actions={headerActions} />

      <div className="lo-chatview__body">
        <main className="lo-chatview__messages" ref={scrollRef} onScroll={handleScroll}>
          <div className="lo-chatview__thread">
            {messageCount === 0 ? (
              <div className="lo-chatview__empty">
                <span className="lo-chatview__empty-badge">
                  <Icon name="sparkle" size={22} />
                </span>
                <h2>What shall we run?</h2>
                <p>Ask the local model anything, or describe an image to generate.</p>
                <div className="lo-chatview__suggestions">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="lo-chatview__suggestion"
                      onClick={() => {
                        setDraft(suggestion);
                        areaRef.current?.focus();
                      }}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              (conversation?.messages ?? []).map((message) => <ChatMessage key={message.id} message={message} />)
            )}
          </div>
        </main>

        {!atBottom && messageCount > 0 && (
          <button
            type="button"
            className="lo-chatview__scroll-bottom"
            onClick={() => {
              const el = scrollRef.current;
              if (el !== null) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
              setAtBottom(true);
            }}
            aria-label="Scroll to latest"
          >
            <Icon name="arrow-down" size={16} />
          </button>
        )}
      </div>

      <footer className="lo-chatview__composer">
        <form onSubmit={send}>
          <TextArea
            name="prompt"
            ref={areaRef}
            rows={1}
            placeholder="Ask anything, or describe an image…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(event);
              }
            }}
            aria-label="Message"
          />
          <button
            type="submit"
            className="lo-chatview__send"
            disabled={busy || draft.trim().length === 0}
            aria-label="Send"
            title="Send"
          >
            <Icon name="send" size={17} />
          </button>
        </form>
        <p className="lo-chatview__hint">
          <span>Enter</span> to send · <span>Shift+Enter</span> for a new line
        </p>
      </footer>
    </div>
  );
}