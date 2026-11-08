import { StrictMode } from 'react';

import { createRoot } from 'react-dom/client';

import { BrowserRouter } from 'react-router-dom';

import { App } from './App.tsx';

import { ThemeProvider } from './components/theme.tsx';

import './styles.css';

const root = document.getElementById('root');

if (!root) throw new Error('Application root is missing');

createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ThemeProvider>
  </StrictMode>,
);
