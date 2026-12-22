import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { seed } from './kernel.ts';
import { applyTheme, initialTheme } from './theme.tsx';
import '@fontsource/geist/latin-400';
import '@fontsource/geist/latin-500';
import '@fontsource/geist/latin-600';
import '@fontsource/geist-mono/latin-500';
import '@fontsource/geist-mono/latin-600';
import '@fontsource/big-shoulders-display/latin-800';
import '@fontsource/big-shoulders-display/latin-900';
import './styles.css';

applyTheme(initialTheme());

void seed().then(() =>
  createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
