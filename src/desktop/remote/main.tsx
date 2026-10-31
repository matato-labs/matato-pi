import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { RemoteSettings } from './remoteSettings.js';

import '../../ui/styles.css';
import './remote.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RemoteSettings />
  </StrictMode>,
);
