import { useCallback, useEffect, useRef, useState, type FormEvent, type ClipboardEvent, type DragEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { api, streamJob, type JobEvent, type UploadResult } from '../../api';
import { useConversations } from '../../hooks/useConversations';
import { appendDelta, appendReasoningDelta, patchMessage, setReasoning, setText } from '../../store/slices/conversationsSlice';
import type { AppDispatch } from '../../store';
import { Button } from '../../components/Button/Button';
import { Icon } from '../../components/Icon/Icon';
import { PageHeader } from '../../components/PageHeader/PageHeader';
import { Spinner } from '../../components/Spinner/Spinner';
import { TextArea } from '../../components/TextField/TextField';
import { ChatMessage } from '../../components/ChatMessage/ChatMessage';
import type { ChatMessageData } from '../../types/conversation';
import './ChatViewPage.scss';

const SUGGESTIONS = [
  'A neon-lit rainstorm over a tokyo alley, cinematic',
  'Summarize what a local LLM orchestrator does',
  'Write a haiku about idle GPU fans',
];

const NEAR_BOTTOM_PX = 96;
const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

interface PendingAttachment {
  localId: string;
  file: File;
  blobUrl: string;
  uploading: boolean;
  upload?: UploadResult;
  error?: string;
}

interface StreamingJob {
  conversationId: string;
  jobId: string;
  messageId: string;
}

export function ChatViewPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const dispatch = useDispatch<AppDispatch>();
  const { conversations, loadList, open, createNow, rename, remove } = useConversations();

  const conversation = conversations.items.find((c) => c.id === id) ?? null;
  const isDraft = id === 'new';
  const messages = conversations.messagesFor === id && !isDraft ? conversations.messages : [];

  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [streaming, setStreaming] = useState<StreamingJob | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [limits, setLimits] = useState<{ vision: boolean; maxAttachments: number; maxUploadBytes: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [atBottom, setAtBottom] = useState(true);

  const scrollRef = useRef<HTMLElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamController = useRef<AbortController | null>(null);
  const rafRef = useRef<number | null>(null);

  const streamingHere = streaming !== null && streaming.conversationId === (id ?? '');
  const attachmentsBlocked = attachments.some((a) => a.uploading || a.error !== undefined || a.upload === undefined);
  const attachmentsReady = attachments.length > 0 && !attachmentsBlocked;
  const busy = submitting || streamingHere || attachmentsBlocked;

  // Capability probe: hides the paperclip when the configured model cannot see images.
  useEffect(() => {
    void api
      .state()
      .then((s) => setLimits({ vision: s.vision, maxAttachments: s.max_attachments, maxUploadBytes: s.max_upload_bytes }))
      .catch(() => {});
  }, []);

  useEffect(() => {
    setRenaming(false);
    setConfirmingDelete(false);
    setSendError(null);
    setLoadError(null);
  }, [id]);

  // ---- streaming engine ---------------------------------------------------------------

  const runStream = useCallback(
    async (conversationId: string, jobId: string, messageId: string) => {
      setStreaming({ conversationId, jobId, messageId });
      const controller = new AbortController();
      streamController.current = controller;
      let buffer = '';
      let reasoningBuffer = '';
      let rafPending = false;
      let finished = false;
      // Rolling window of sampling-progress samples for the ETA estimate: the first
      // steps run slower while models warm up, so the rate comes from recent samples.
      const progressSamples: Array<{ t: number; value: number }> = [];

      const flush = (): void => {
        rafPending = false;
        if (buffer.length > 0) {
          const chunk = buffer;
          buffer = '';
          dispatch(appendDelta({ messageId, text: chunk }));
        }
        if (reasoningBuffer.length > 0) {
          const chunk = reasoningBuffer;
          reasoningBuffer = '';
          dispatch(appendReasoningDelta({ messageId, text: chunk }));
        }
      };
      const scheduleFlush = (): void => {
        if (rafPending) return;
        rafPending = true;
        rafRef.current = requestAnimationFrame(flush);
      };
      const patch = (updates: Partial<ChatMessageData>): void => {
        dispatch(patchMessage({ messageId, updates }));
      };
      const finalize = (apply: () => void): void => {
        if (finished) return;
        finished = true;
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        flush();
        apply();
        setStreaming(null);
        streamController.current = null;
        // The server may have retitled the conversation on the first message.
        void loadList().catch(() => {});
      };
      const donePatch = (job: { resultText?: string; resultImages?: ChatMessageData['images'] }): Partial<ChatMessageData> => ({
        streaming: false,
        phase: undefined,
        progress: null,
        state: 'done',
        text: job.resultText ?? '',
        ...(job.resultImages !== undefined ? { images: job.resultImages } : {}),
      });

      const onEvent = (event: JobEvent): void => {
        switch (event.type) {
          case 'state':
            patch({ phase: event.job.phase });
            break;
          case 'snapshot':
            dispatch(setText({ messageId, text: event.text }));
            break;
          case 'delta':
            buffer += event.text;
            scheduleFlush();
            break;
          case 'reasoning_snapshot':
            dispatch(setReasoning({ messageId, text: event.text }));
            break;
          case 'reasoning_delta':
            reasoningBuffer += event.text;
            scheduleFlush();
            break;
          case 'reset':
            buffer = '';
            reasoningBuffer = '';
            dispatch(setText({ messageId, text: '' }));
            dispatch(setReasoning({ messageId, text: '' }));
            break;
          case 'progress': {
            const now = Date.now();
            progressSamples.push({ t: now, value: event.value });
            if (progressSamples.length > 8) progressSamples.shift();
            const first = progressSamples[0];
            const latest = progressSamples[progressSamples.length - 1];
            let etaSeconds: number | undefined;
            if (first !== undefined && latest !== undefined && latest.value > first.value && latest.t - first.t >= 1000) {
              const stepsPerSecond = (latest.value - first.value) / ((latest.t - first.t) / 1000);
              const remaining = (event.max - event.value) / stepsPerSecond;
              if (Number.isFinite(remaining) && remaining > 0) etaSeconds = Math.round(remaining);
            }
            patch({ progress: { value: event.value, max: event.max, node: event.node, ...(etaSeconds === undefined ? {} : { etaSeconds }) } });
            break;
          }
          case 'done':
            finalize(() => patch(donePatch(event.job)));
            break;
          case 'cancelled':
            finalize(() => patch({ streaming: false, phase: undefined, progress: null, state: 'cancelled' }));
            break;
          case 'error':
            finalize(() => patch({ streaming: false, phase: undefined, progress: null, state: 'failed', error: event.message }));
            break;
        }
      };

      // Stream with retries; a reconnect receives a snapshot, so text stays consistent.
      for (let attempt = 0; attempt < 3 && !finished && !controller.signal.aborted; attempt++) {
        try {
          await streamJob(jobId, onEvent, controller.signal);
        } catch {
          // Network drop or abort - both are handled below.
        }
        if (finished || controller.signal.aborted) return;
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
      }
      if (finished || controller.signal.aborted) return;

      // Polling fallback: the stream endpoint is unreachable but the job still runs.
      for (;;) {
        if (finished || controller.signal.aborted) return;
        try {
          const job = await api.getJob(jobId);
          if (controller.signal.aborted || finished) return;
          patch({ phase: job.phase });
          if (job.state === 'done') {
            finalize(() => patch(donePatch(job)));
            return;
          }
          if (job.state === 'failed') {
            finalize(() => patch({ streaming: false, phase: undefined, progress: null, state: 'failed', error: job.error ?? 'job failed' }));
            return;
          }
          if (job.state === 'cancelled') {
            finalize(() => patch({ streaming: false, phase: undefined, progress: null, state: 'cancelled' }));
            return;
          }
        } catch {
          // Keep polling through transient errors.
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    },
    [dispatch, loadList],
  );

  // ---- conversation loading & stream re-attachment --------------------------------------

  useEffect(() => {
    if (isDraft || id === undefined) return;
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await open(id);
        if (cancelled) return;
        setLoadError(null);
        // A pending assistant message means a job is (or was) running - re-attach to it.
        const pending = loaded.find((m) => m.state === 'pending' && m.jobId !== undefined);
        if (pending !== undefined && pending.jobId !== undefined) {
          dispatch(patchMessage({ messageId: pending.id, updates: { streaming: true } }));
          void runStream(id, pending.jobId, pending.id);
        }
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Failed to load conversation');
      }
    })();
    return () => {
      cancelled = true;
      streamController.current?.abort();
      streamController.current = null;
      setStreaming(null);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [id, isDraft, open, runStream, dispatch]);

  // ---- attachments ----------------------------------------------------------------------

  const startUpload = useCallback(
    (localId: string, file: File) => {
      void api
        .uploadImage(file, file.name)
        .then((upload) => {
          setAttachments((current) => current.map((a) => (a.localId === localId ? { ...a, uploading: false, upload, error: undefined } : a)));
        })
        .catch((error: unknown) => {
          setAttachments((current) =>
            current.map((a) => (a.localId === localId ? { ...a, uploading: false, error: error instanceof Error ? error.message : 'upload failed' } : a)),
          );
        });
    },
    [],
  );

  const addFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      setSendError(null);
      const maxAttachments = limits?.maxAttachments ?? 4;
      const maxBytes = limits?.maxUploadBytes ?? 10 * 1024 * 1024;
      setAttachments((current) => {
        let room = maxAttachments - current.length;
        const accepted: PendingAttachment[] = [];
        for (const file of files) {
          if (room <= 0) {
            setSendError(`At most ${maxAttachments} attachments per message.`);
            break;
          }
          if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
            setSendError(`"${file.name || 'file'}" is not a supported image (png, jpeg, webp, gif).`);
            continue;
          }
          if (file.size > maxBytes) {
            setSendError(`"${file.name || 'file'}" is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`);
            continue;
          }
          room -= 1;
          const localId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          accepted.push({ localId, file, blobUrl: URL.createObjectURL(file), uploading: true });
        }
        for (const attachment of accepted) startUpload(attachment.localId, attachment.file);
        return [...current, ...accepted];
      });
    },
    [limits, startUpload],
  );

  const removeAttachment = useCallback((localId: string) => {
    setAttachments((current) => {
      const target = current.find((a) => a.localId === localId);
      if (target !== undefined) {
        URL.revokeObjectURL(target.blobUrl);
        // Clean up an upload the server already stored - nobody will reference it.
        if (target.upload !== undefined) void api.deleteUpload(target.upload.id).catch(() => {});
      }
      return current.filter((a) => a.localId !== localId);
    });
  }, []);

  const retryUpload = useCallback(
    (localId: string) => {
      setAttachments((current) => {
        const target = current.find((a) => a.localId === localId);
        if (target !== undefined) startUpload(localId, target.file);
        return current.map((a) => (a.localId === localId ? { ...a, uploading: true, error: undefined } : a));
      });
    },
    [startUpload],
  );

  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const images = Array.from(event.clipboardData.items)
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (images.length > 0) {
        event.preventDefault();
        addFiles(images);
      }
    },
    [addFiles],
  );

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragOver(false);
      addFiles(Array.from(event.dataTransfer.files));
    },
    [addFiles],
  );

  // ---- send / stop ------------------------------------------------------------------------

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const prompt = draft.trim();
    const ready = attachments.filter((a) => a.upload !== undefined);
    if (busy || (prompt.length === 0 && ready.length === 0) || attachments.length !== ready.length) return;

    setSubmitting(true);
    setSendError(null);
    let conversationId: string = id as string;
    let createdConversation = false;
    try {
      if (isDraft) {
        conversationId = await createNow();
        createdConversation = true;
        navigate(`/chats/${conversationId}`, { replace: true });
      }
      const job = await api.submitJob({
        prompt,
        conversationId,
        ...(ready.length > 0 ? { attachments: ready.map((a) => a.upload?.id ?? '').filter((uploadId) => uploadId.length > 0) } : {}),
      });
      // The composer resets only once the server accepted the message.
      setDraft('');
      for (const attachment of attachments) URL.revokeObjectURL(attachment.blobUrl);
      setAttachments([]);
      const loaded = await open(conversationId);
      const assistant = loaded.find((m) => m.jobId === job.id && m.role === 'assistant');
      if (assistant !== undefined) {
        dispatch(patchMessage({ messageId: assistant.id, updates: { streaming: true } }));
        void runStream(conversationId, job.id, assistant.id);
      }
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error));
      // A draft that failed to submit leaves an empty conversation behind - tidy it up.
      if (createdConversation) {
        void remove(conversationId).catch(() => {});
        navigate('/chats/new', { replace: true });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const stop = async () => {
    if (streaming === null) return;
    const { jobId, messageId } = streaming;
    streamController.current?.abort();
    streamController.current = null;
    setStreaming(null);
    dispatch(patchMessage({ messageId, updates: { streaming: false, phase: undefined, progress: null, state: 'cancelled' } }));
    try {
      await api.cancelJob(jobId);
    } catch {
      // The job may have finished in the meantime - the server state wins on reload.
    }
  };

  // ---- scroll / composer ergonomics ---------------------------------------------------------

  useEffect(() => {
    if (!atBottom) return;
    const el = scrollRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [messages, atBottom]);

  useEffect(() => {
    const el = areaRef.current;
    if (el === null) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  // Returning to the tab after a background drop: re-attach if a job is still pending.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || streaming !== null || isDraft || id === undefined) return;
      const pending = conversations.messages.find((m) => m.state === 'pending' && m.jobId !== undefined);
      if (pending === undefined || pending.jobId === undefined) return;
      dispatch(patchMessage({ messageId: pending.id, updates: { streaming: true } }));
      void runStream(id, pending.jobId, pending.id);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [streaming, isDraft, id, conversations.messages, runStream, dispatch]);

  const startRename = () => {
    if (conversation === null) return;
    setRenameValue(conversation.title);
    setRenaming(true);
  };

  const commitRename = () => {
    const next = renameValue.trim();
    if (conversation !== null && next.length > 0 && next !== conversation.title) void rename(conversation.id, next).catch(() => {});
    setRenaming(false);
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (el === null) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX);
  };

  const canSend = !busy && (draft.trim().length > 0 || attachmentsReady);
  const loadedForThis = conversations.messagesFor === id;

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
          onClick={() => {
            const target = conversation.id;
            void remove(target).catch(() => {});
            navigate('/chats/new', { replace: true });
          }}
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
        <Button variant="icon" className="lo-chatview__delete" onClick={() => setConfirmingDelete(true)} aria-label="Delete chat">
          <Icon name="trash" size={16} />
        </Button>
      </>
    );
  }

  return (
    <div className="lo-chatview">
      <PageHeader title={conversation?.title ?? 'New chat'} actions={headerActions} />

      <div
        className="lo-chatview__body"
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDragOver(false);
        }}
        onDrop={onDrop}
      >
        <main className="lo-chatview__messages" ref={scrollRef} onScroll={handleScroll}>
          <div className="lo-chatview__thread">
            {!isDraft && !loadedForThis && loadError === null ? (
              <div className="lo-chatview__loading" role="status" aria-label="Loading conversation">
                <Spinner />
              </div>
            ) : loadError !== null ? (
              <div className="lo-chatview__load-error" role="alert">
                <Icon name="alert" size={16} />
                <span>{loadError}</span>
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (id === undefined) return;
                    setLoadError(null);
                    void open(id).catch((error: unknown) => setLoadError(error instanceof Error ? error.message : 'Failed to load conversation'));
                  }}
                >
                  Retry
                </Button>
              </div>
            ) : messages.length === 0 ? (
              <div className="lo-chatview__empty">
                <span className="lo-chatview__empty-badge">
                  <Icon name="sparkle" size={22} />
                </span>
                <h2>What shall we run?</h2>
                <p>Ask the local model anything, describe an image to generate, or attach a photo.</p>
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
              messages.map((message) => <ChatMessage key={message.id} message={message} />)
            )}
          </div>
        </main>

        {dragOver && (
          <div className="lo-chatview__drop" aria-hidden="true">
            <Icon name="paperclip" size={22} />
            <span>Drop images to attach</span>
          </div>
        )}

        {!atBottom && messages.length > 0 && (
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
        {sendError !== null && (
          <p className="lo-chatview__send-error" role="alert">
            <Icon name="alert" size={14} />
            <span>{sendError}</span>
            <button type="button" onClick={() => setSendError(null)} aria-label="Dismiss error">
              <Icon name="close" size={12} />
            </button>
          </p>
        )}

        {attachments.length > 0 && (
          <div className="lo-chatview__chips">
            {attachments.map((attachment) => (
              <div
                key={attachment.localId}
                className={attachment.error !== undefined ? 'lo-chatview__chip lo-chatview__chip--error' : 'lo-chatview__chip'}
                title={attachment.error ?? attachment.file.name}
              >
                <img src={attachment.blobUrl} alt={attachment.file.name} />
                {attachment.uploading && (
                  <span className="lo-chatview__chip-status" aria-label="Uploading">
                    <Spinner />
                  </span>
                )}
                {attachment.error !== undefined && (
                  <button
                    type="button"
                    className="lo-chatview__chip-retry"
                    onClick={() => retryUpload(attachment.localId)}
                    aria-label={`Retry upload of ${attachment.file.name}`}
                  >
                    <Icon name="refresh" size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="lo-chatview__chip-remove"
                  onClick={() => removeAttachment(attachment.localId)}
                  aria-label={`Remove ${attachment.file.name}`}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={send}>
          {limits?.vision !== false && (
            <>
              <button
                type="button"
                className="lo-chatview__attach"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy || attachments.length >= (limits?.maxAttachments ?? 4)}
                aria-label="Attach image"
                title="Attach image"
              >
                <Icon name="paperclip" size={17} />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_IMAGE_TYPES.join(',')}
                multiple
                hidden
                onChange={(event) => {
                  if (event.target.files !== null) addFiles(Array.from(event.target.files));
                  event.target.value = '';
                }}
              />
            </>
          )}
          <TextArea
            name="prompt"
            ref={areaRef}
            rows={1}
            placeholder="Ask anything, describe an image, or paste one…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onPaste={onPaste}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(event);
              }
            }}
            aria-label="Message"
          />
          {streamingHere ? (
            <button
              type="button"
              className="lo-chatview__send lo-chatview__send--stop"
              onClick={() => void stop()}
              aria-label="Stop generating"
              title="Stop"
            >
              <Icon name="stop" size={15} />
            </button>
          ) : (
            <button type="submit" className="lo-chatview__send" disabled={!canSend} aria-label="Send" title="Send">
              <Icon name="send" size={17} />
            </button>
          )}
        </form>
        <p className="lo-chatview__hint">
          <span>Enter</span> to send · <span>Shift+Enter</span> for a new line · paste or drop images to attach
        </p>
      </footer>
    </div>
  );
}