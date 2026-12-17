import { useEffect, useEffectEvent } from 'react';
import type { Place } from './use-place.js';

/** ⌘, (Ctrl+, elsewhere) opens settings, as in any Mac app. */
export function useShortcuts(place: Place) {
  const open = useEffectEvent(() => {
    place.openSettings('');
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== ',' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);
}
