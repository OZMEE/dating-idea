import '@fontsource-variable/manrope/index.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { authMode } from './auth';
import { ScreenErrorBoundary } from './ScreenErrorBoundary';
import { initVk, insideVk } from './vk';

// При входе по почте Bridge нужен для приглашений, а профиль всегда приходит из /auth/me.
if (insideVk && authMode === 'email') void initVk().catch(() => undefined);

createRoot(document.getElementById('root')!).render(
  <ScreenErrorBoundary>
    <App />
  </ScreenErrorBoundary>,
);
