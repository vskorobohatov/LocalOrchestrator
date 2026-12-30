import { useMemo, useState } from 'react';
import type { ChatMessageData } from '../../types/conversation';
import { useBlobUrls } from '../../hooks/useBlobUrls';
import { MarkdownMessage } from '../MarkdownMessage/MarkdownMessage';
import { Spinner } from '../Spinner/Spinner';
import { Icon } from '../Icon/Icon';
import './ChatMessage.scss';

export interface ChatMessageProps {
  message: ChatMessageData;
}

function formatEta(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

export function ChatMessage({ message }: ChatMessageProps) {
  const classes = ['lo-message', `lo-message--${message.role}`];
  if (message.state === 'failed') classes.push('lo-message--error');
  if (message.state === 'cancelled') classes.push('lo-message--cancelled');

  // Server refs -> auth-protected object URLs (revoked automatically on change/unmount).
  const attachmentRefs = useMemo(
    () => message.attachments.map((attachment) => ({ key: attachment.id, url: `api/uploads/${attachment.id}` })),
    [message.attachments],
  );
  const imageRefs = useMemo(
    () => (message.images ?? []).map((image) => ({ key: image.url, url: image.url })),
    [message.images],
  );
  const attachmentUrls = useBlobUrls(attachmentRefs);
  const imageUrls = useBlobUrls(imageRefs);

  const progress = message.progress ?? null;
  const progressPercent = progress !== null && progress.max > 0 ? Math.min(100, Math.round((progress.value / progress.max) * 100)) : null;

  // The model's reasoning stream: expanded while it is still arriving (so the user
  // watches the thinking live), collapsed by default once the answer starts or ends.
  const reasoning = message.reasoning ?? '';
  const [reasoningOpen, setReasoningOpen] = useState<boolean | null>(null);
  const thinkingNow = message.streaming === true && message.text.length === 0 && reasoning.length > 0;
  const reasoningExpanded = reasoningOpen ?? thinkingNow;

  return (
    <div className={classes.join(' ')}>
      <span className="lo-message__role">{message.role === 'user' ? 'You' : 'Orchestrator'}</span>

      {reasoning.length > 0 && (
        <div className="lo-message__reasoning">
          <button
            type="button"
            className="lo-message__reasoning-toggle"
            onClick={() => setReasoningOpen(!reasoningExpanded)}
            aria-expanded={reasoningExpanded}
          >
            {thinkingNow ? (
              <>
                <Spinner />
                <span>Thinking…</span>
              </>
            ) : (
              <>
                <Icon name="sparkle" size={13} />
                <span>Reasoning</span>
                <span className="lo-message__reasoning-chevron" aria-hidden="true">
                  {reasoningExpanded ? '▾' : '▸'}
                </span>
              </>
            )}
          </button>
          {reasoningExpanded && (
            <div className="lo-message__reasoning-body">
              {reasoning}
              {thinkingNow && <span className="lo-message__caret" aria-hidden="true" />}
            </div>
          )}
        </div>
      )}

      {attachmentRefs.length > 0 && (
        <div className="lo-message__attachments">
          {attachmentRefs.map((ref, index) => {
            const url = attachmentUrls[index];
            if (url === undefined || url.length === 0) return null;
            return (
              <a key={ref.key} href={url} target="_blank" rel="noreferrer" className="lo-message__attachment">
                <img src={url} alt={message.attachments[index]?.name ?? 'attachment'} loading="lazy" />
              </a>
            );
          })}
        </div>
      )}

      {message.state === 'pending' && (
        <div className="lo-message__phase">
          <Spinner />
          <span>{message.phase ?? 'working'}</span>
        </div>
      )}

      {progress !== null && progressPercent !== null && (
        <div
          className="lo-message__progress"
          role="progressbar"
          aria-valuenow={progress.value}
          aria-valuemin={0}
          aria-valuemax={progress.max}
          aria-label="Image generation progress"
        >
          <div className="lo-message__progress-bar" style={{ width: `${progressPercent}%` }} />
          <span className="lo-message__progress-label">
            step {progress.value}/{progress.max}
            {progress.etaSeconds !== undefined && progress.etaSeconds > 0 && <> · ≈{formatEta(progress.etaSeconds)} left</>}
          </span>
        </div>
      )}

      {message.role === 'assistant' && message.text.length > 0 ? (
        <MarkdownMessage text={message.streaming ? `${message.text}\u258D` : message.text} />
      ) : (
        message.text.length > 0 && (
          <div className="lo-message__text">
            {message.text}
            {message.streaming && <span className="lo-message__caret" aria-hidden="true" />}
          </div>
        )
      )}

      {message.state === 'failed' && message.error !== undefined && (
        <p className="lo-message__error">
          <Icon name="alert" size={14} />
          {message.error}
        </p>
      )}

      {message.state === 'cancelled' && (
        <p className="lo-message__cancelled-note">
          <Icon name="close" size={13} />
          Cancelled
        </p>
      )}

      {imageRefs.length > 0 && (
        <div className="lo-message__images">
          {imageRefs.map((ref, index) => {
            const url = imageUrls[index];
            if (url === undefined || url.length === 0) return null;
            return (
              <a key={ref.key} href={url} target="_blank" rel="noreferrer">
                <img className="lo-message__image" src={url} alt="generated" loading="lazy" />
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}