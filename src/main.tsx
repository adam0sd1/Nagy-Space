import 'katex/dist/katex.min.css';
import './styles/nagy-theme.css';

import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initTooltipsAndModalChrome } from './core/dom';
import { applyFonts } from './core/fonts';
import { ensureBoardHooksRegistered } from './core/board-engine';

ensureBoardHooksRegistered();
initTooltipsAndModalChrome();
applyFonts(false);

const container = document.getElementById('app');
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
