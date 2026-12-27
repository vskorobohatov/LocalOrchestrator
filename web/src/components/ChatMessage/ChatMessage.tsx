import type { ChatMessageData } from '../../types/conversation';
import { Spinner } from '../Spinner/Spinner';
import './ChatMessage.scss';

export interface ChatMessageProps {
  message: ChatMessageData;
}

export function ChatMessage({ message }: ChatMessageProps) {
  const classes = ['lo-message', `lo-message--${message.role}`];
  if (message.error) classes.push('lo-message--error');

  return (
    <div className={classes.join(' ')}>
      <span className="lo-message__role">{message.role === 'user' ? 'You' : 'Orchestrator'}</span>
      {message.pending && (
        <div className="lo-message__phase">
          <Spinner />
          {message.phase ?? 'working'}
        </div>
      )}
      {message.text !== undefined && message.text.length > 0 && (
        <div className="lo-message__text">{message.text}</div>
      )}
      {message.images !== undefined && message.images.length > 0 && (
        <div className="lo-message__images">
          {message.images.map((src) => (
            <img key={src} className="lo-message__image" src={src} alt="generated" loading="lazy" />
          ))}
        </div>
      )}
    </div>
  );
}