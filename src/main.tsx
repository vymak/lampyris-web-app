import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme/theme.css';
import './theme/components.css';
import { App } from './app/App';
import { initI18n } from './i18n/i18n';
import { initPwa } from './pwa/initPwa';

await initI18n();
initPwa();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
