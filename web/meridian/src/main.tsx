import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Application code is shared with the Indigo theme; layout components come from src/overrides.
import { initServices } from '@indigo/services';
import './styles/meridian.css';

void initServices().then(async () => {
  const { default: App } = await import('@indigo/app/App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
