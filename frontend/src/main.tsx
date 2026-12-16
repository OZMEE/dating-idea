import '@fontsource-variable/manrope/index.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ScreenErrorBoundary } from './ScreenErrorBoundary';

createRoot(document.getElementById('root')!).render(
  <ScreenErrorBoundary>
    <App />
  </ScreenErrorBoundary>,
);
