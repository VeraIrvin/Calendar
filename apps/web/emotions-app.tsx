import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { day, today } from '../../packages/domain/calendar.js';
import { authorizeApi } from './api.js';
import { EmotionsBlock } from './emotions.js';
import { TodoList } from './todo.js';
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

type Tab = 'todo' | 'emotions';
const tabs: [Tab, string][] = [['todo', 'Дела'], ['emotions', 'Эмоции']];

function MiniApp() {
  const [tab, setTab] = useState<Tab>(/\/todo\/?$/.test(window.location.pathname) ? 'todo' : 'emotions');
  const [denied, setDenied] = useState(!launchData);
  const [deny] = useState(() => () => setDenied(true));
  const [succeed] = useState(() => () => webApp()?.HapticFeedback?.notificationOccurred('success'));
  if (denied) return <main className="emotions-app-denied">
    <h1>Planner</h1><p>Закрой это окно и открой его заново кнопкой в чате с ботом.</p>
  </main>;
  return <main className="tracker-workspace emotions-app">
    <div className="mini-tabs" role="group" aria-label="Раздел">{tabs.map(([id, label]) =>
      <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>
    {tab === 'todo' ? <section className="mini-todo"><h1>Список дел</h1><TodoList unauthorized={deny} onDone={succeed} /></section>
      : <EmotionsBlock initialYear={Number(date.slice(0, 4))} current={current} unauthorized={deny} openDate={date} onSaved={succeed} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><MiniApp /></StrictMode>);
