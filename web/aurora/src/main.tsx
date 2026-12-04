import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Application code is shared with the Indigo theme; only the styles below differ.
import { initServices } from '../../indigo/src/services';
import './styles/aurora.css';

void initServices().then(async () => {
  const { default: App } = await import('../../indigo/src/app/App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
