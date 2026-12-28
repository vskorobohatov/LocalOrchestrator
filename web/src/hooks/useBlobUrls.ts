import { useEffect, useState } from 'react';
import { api } from '../api';

/**
 * Resolves auth-protected server URLs (artifacts, uploads) into object URLs.
 * Every created URL is revoked when the refs change or the component unmounts -
 * otherwise a long chat session would leak blob memory.
 */
export function useBlobUrls(refs: Array<{ key: string; url: string }>): string[] {
  const signature = refs.map((ref) => ref.key).join('|');
  const [urls, setUrls] = useState<string[]>([]);

  useEffect(() => {
    const current = signature.length === 0 ? [] : signature.split('|');
    if (current.length === 0) {
      setUrls([]);
      return;
    }
    let active = true;
    const created: string[] = [];
    void (async () => {
      const results: string[] = [];
      for (const key of current) {
        const ref = refs.find((candidate) => candidate.key === key);
        if (ref === undefined) {
          results.push('');
          continue;
        }
        try {
          const objectUrl = await api.fetchBlobUrl(ref.url);
          created.push(objectUrl);
          results.push(objectUrl);
        } catch {
          results.push('');
        }
      }
      if (!active) {
        for (const objectUrl of created) URL.revokeObjectURL(objectUrl);
        return;
      }
      setUrls(results);
    })();
    return () => {
      active = false;
      for (const objectUrl of created) URL.revokeObjectURL(objectUrl);
    };
    // `signature` captures the refs; the find below only runs for keys in it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return urls;
}