import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { loadPreferences } from './prefs';
import './index.css';

// Apply the saved language and theme before the first paint (no flash of English / wrong theme).
void loadPreferences().then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
