import { useLayoutEffect, useRef, useState } from 'react';

export function useResultAnnouncement(
  ready: boolean,
  title: string,
  winnerTitle?: string,
  announce = true,
) {
  const heading = useRef<HTMLHeadingElement>(null);
  const announced = useRef(!announce);
  const [announcement, setAnnouncement] = useState('');

  useLayoutEffect(() => {
    const target = heading.current;
    if (!ready || announced.current || !target) return;
    announced.current = true;
    // После удаления кнопки голосования восстанавливаем фокус. Если он остался на месте, озвучиваем итог.
    const focused = document.activeElement;
    if (focused === document.body || !focused?.isConnected) {
      target.focus();
    } else {
      setAnnouncement([title, winnerTitle].filter(Boolean).join(' '));
    }
  }, [ready, title, winnerTitle]);

  return { heading, announcement };
}
