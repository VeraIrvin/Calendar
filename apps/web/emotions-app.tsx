import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { day, today } from '../../packages/domain/calendar.js';
import { authorizeApi } from './api.js';
import { EmotionsBlock } from './emotions.js';
import './style.css';

type WebApp = {
  ready: () => void; expand: () => void; disableVerticalSwipes?: () => void;
  setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void;
  HapticFeedback?: { notificationOccurred: (type: 'success') => void };
};
const webApp = () => (window as { Telegram?: { WebApp?: WebApp } }).Telegram?.WebApp;

// Telegram passes the signed launch data in the URL fragment, so the page does not have to wait for its script.
const launchData = new URLSearchParams(window.location.hash.slice(1)).get('tgWebAppData') ?? '';
if (launchData) authorizeApi('tma ' + launchData);

const script = document.createElement('script');
script.src = 'https://telegram.org/js/telegram-web-app.js';
script.onload = () => {
  const app = webApp();
  app?.ready();
  app?.expand();
  app?.disableVerticalSwipes?.();
  app?.setHeaderColor?.('#ffffff');
  app?.setBackgroundColor?.('#ffffff');
};
document.head.append(script);

const current = today();
const requested = day.safeParse(new URLSearchParams(window.location.search).get('date'));
const date = requested.success && requested.data <= current.toString() ? requested.data : current.toString();

function EmotionsApp() {
  const [denied, setDenied] = useState(!launchData);
  const [deny] = useState(() => () => setDenied(true));
  useEffect(() => {
    if (!denied) document.querySelector('.emotion-cell[aria-current=date]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [denied]);
  if (denied) return <main className="emotions-app-denied">
    <h1>Эмоции</h1><p>Закрой это окно и открой его заново кнопкой «Эмоции» в чате с ботом.</p>
  </main>;
  return <main className="tracker-workspace emotions-app">
    <EmotionsBlock initialYear={Number(date.slice(0, 4))} current={current} unauthorized={deny} openDate={date}
      onSaved={() => webApp()?.HapticFeedback?.notificationOccurred('success')} />
  </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><EmotionsApp /></StrictMode>);
