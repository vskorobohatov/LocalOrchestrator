import { useMemo, useRef, type MouseEvent } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import './MarkdownMessage.scss';

marked.use({
  gfm: true,
  breaks: true,
  renderer: {
    // Every code block gets a copy affordance; the renderer owns escaping because
    // marked hands us raw text here.
    code(token) {
      const text = String(token.text ?? '');
      const lang = typeof token.lang === 'string' && token.lang.length > 0 ? token.lang : '';
      const escaped = text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
      const langAttr = lang.length > 0 ? ` data-lang="${lang.replaceAll('"', '&quot;')}"` : '';
      return `<div class="lo-md__code"><button type="button" class="lo-md__copy" aria-label="Copy code">Copy</button><pre${langAttr}><code>${escaped}</code></pre></div>`;
    },
  },
});

export interface MarkdownMessageProps {
  text: string;
}

/**
 * Renders assistant markdown safely: model output is untrusted HTML by definition,
 * so everything passes through DOMPurify (script/handlers/javascript: URLs stripped)
 * before touching the DOM. During streaming the parent throttles updates, so the
 * full re-parse per render stays cheap at chat-answer sizes.
 */
export function MarkdownMessage({ text }: MarkdownMessageProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const html = useMemo(() => {
    try {
      return DOMPurify.sanitize(marked.parse(text, { async: false }) as string);
    } catch {
      // A pathological input must not blank the message: fall back to plain text.
      return DOMPurify.sanitize(`<p>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</p>`);
    }
  }, [text]);

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const button = target.closest<HTMLButtonElement>('button.lo-md__copy');
    if (button === null) return;
    const pre = button.parentElement?.querySelector('pre');
    const code = pre?.textContent ?? '';
    void navigator.clipboard.writeText(code).then(() => {
      button.textContent = 'Copied';
      button.classList.add('lo-md__copy--done');
      window.setTimeout(() => {
        button.textContent = 'Copy';
        button.classList.remove('lo-md__copy--done');
      }, 1500);
    });
  };

  // eslint-disable-next-line react-dom/no-dangerously-set-innerhtml -- sanitized above
  return <div ref={containerRef} className="lo-md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}