import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './styles/ui2.css';
import './styles/home.css';

const DEFAULT_UI_VERSION: '1' | '2' = '2';

function applyUiVersionFlag(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const queryUi = new URLSearchParams(window.location.search).get('ui');
  let storedUi: string | null = null;
  try {
    storedUi = window.localStorage.getItem('skalee_ui_version');
  } catch {
    storedUi = null;
  }
  const resolved =
    queryUi === '1' || queryUi === '2'
      ? queryUi
      : storedUi === '1' || storedUi === '2'
        ? storedUi
        : DEFAULT_UI_VERSION;

  if (resolved === '2') {
    document.documentElement.setAttribute('data-ui', '2');
    try {
      if (window.localStorage.getItem('skalee_sidebar_collapsed') === null) {
        window.localStorage.setItem('skalee_sidebar_collapsed', 'true');
      }
    } catch {
      // ignore storage errors
    }
  } else {
    document.documentElement.removeAttribute('data-ui');
  }
}

applyUiVersionFlag();

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
