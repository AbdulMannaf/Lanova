import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initServices } from './services';
import './styles/index.css';

// Services are chosen (and the mock backend dynamically loaded in mock mode) before any
// component can call them.
void initServices().then(async () => {
  const { default: App } = await import('./app/App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
