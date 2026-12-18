'use client';

import { useCallback, useEffect, useRef } from 'react';

const HISTORY_KEY = '__mailEmailDetail';

export function useEmailDetailHistory(onBack: () => void) {
  const onBackRef = useRef(onBack);

  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (event.state?.[HISTORY_KEY]) return;
      onBackRef.current();
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const openDetail = useCallback(() => {
    if (window.history.state?.[HISTORY_KEY]) return;

    window.history.pushState(
      { ...window.history.state, [HISTORY_KEY]: true },
      '',
      window.location.href
    );
  }, []);

  const closeDetail = useCallback(() => {
    if (window.history.state?.[HISTORY_KEY]) {
      window.history.back();
    } else {
      onBackRef.current();
    }
  }, []);

  return { openDetail, closeDetail };
}
