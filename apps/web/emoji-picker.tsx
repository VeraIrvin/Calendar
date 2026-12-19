/// <reference types="vite/client" />
import { useEffect, useState } from 'react';
import catalogUrl from 'emojibase-data/ru/compact.json?url';
import messagesUrl from 'emojibase-data/ru/messages.json?url';
import { emojiInput } from '../../packages/domain/calendar.js';

type Emoji = { unicode: string; label: string; group: number; order: number; tags?: string[] };
type Group = { order: number; message: string };
const recentKey = 'planner.recentEmojis';
const searchAliases: Record<string, string> = {
  '🏋️': 'тренировка тренировки тренажерный зал фитнес спорт',
  '🏃': 'тренировка тренировки спорт кардио пробежка',
  '🧘': 'тренировка тренировки медитация йога практика',
  '💬': 'психотерапия психотерапию терапия терапию психолог разговор',
  '🧠': 'психотерапия психотерапию терапия терапию психолог',
  '📚': 'учеба учиться занятия чтение',
  '✍️': 'учеба учиться занятия конспект',
};
const normalize = (text: string) => text.toLowerCase().replaceAll('ё', 'е').replaceAll('\uFE0F', '');

function recentEmojis(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(recentKey) ?? '[]');
    return Array.isArray(stored)
      ? stored.filter((value): value is string => emojiInput.safeParse(value).success).slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function EmojiPicker({ value, onChoose }: { value: string; onChoose: (emoji: string) => void }) {
  const [recents] = useState(recentEmojis);
  const [catalog, setCatalog] = useState<{ emojis: Emoji[]; groups: Group[] }>();
  const [failed, setFailed] = useState(false);
  const [group, setGroup] = useState(6);
  const [search, setSearch] = useState('');
  const [manual, setManual] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function read<T>(url: string): Promise<T> {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error('Emoji data unavailable');
      return response.json();
    }
    void Promise.all([read<Emoji[]>(catalogUrl), read<{ groups: Group[] }>(messagesUrl)])
      .then(([emojis, { groups }]) => {
        if (controller.signal.aborted) return;
        const selectable = emojis.filter(emoji => emoji.group !== undefined && emoji.group !== 2 && emojiInput.safeParse(emoji.unicode).success);
        setCatalog({
          emojis: selectable.sort((a, b) => a.order - b.order),
          groups: groups.filter(item => item.order !== 2),
        });
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  function choose(emoji: string) {
    try {
      localStorage.setItem(recentKey, JSON.stringify([emoji, ...recents.filter(item => item !== emoji)].slice(0, 12)));
    } catch { /* Emoji selection still works with browser storage disabled. */ }
    onChoose(emoji);
  }

  const query = normalize(search.trim());
  const words = query.split(/\s+/);
  const suggested = (emoji: string) => words.every(word => (searchAliases[emoji] ?? '').includes(word));
  const results = catalog?.emojis.filter(emoji => {
    if (!query) return emoji.group === group;
    const keywords = normalize([emoji.unicode, emoji.label, ...(emoji.tags ?? []), searchAliases[emoji.unicode] ?? ''].join(' '));
    return words.every(word => keywords.includes(word));
  }) ?? [];
  if (query) results.sort((a, b) => Number(suggested(b.unicode)) - Number(suggested(a.unicode)));
  const pasted = emojiInput.safeParse(manual);

  function option(emoji: string, label: string) {
    return <button key={emoji} type="button" className="option emoji-choice" aria-label={label} title={label}
      aria-pressed={value === emoji} onClick={() => choose(emoji)}>{emoji}</button>;
  }

  return <section className="editor-panel" aria-label="Выбор эмодзи">
    <input type="search" aria-label="Поиск эмодзи" placeholder="Например, тренировка" autoFocus value={search}
      onChange={event => setSearch(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (results.length) choose(results[0].unicode);
        }
      }} />
    {!query && !!recents.length && <div>
      <p className="emoji-caption">Недавние</p>
      <div className="emoji-grid" role="group" aria-label="Недавние эмодзи">
        {recents.map(emoji => option(emoji, catalog?.emojis.find(item => item.unicode === emoji)?.label ?? emoji))}
      </div>
    </div>}
    {catalog ? <>
      {!query && <select aria-label="Категория эмодзи" value={group} onChange={event => setGroup(Number(event.target.value))}>
        {catalog.groups.map(item => <option key={item.order} value={item.order}>{item.message[0].toUpperCase() + item.message.slice(1)}</option>)}
      </select>}
      {results.length ? <div key={query || group} className="emoji-grid emoji-scroll" role="group" aria-label={query ? 'Результаты поиска' : 'Эмодзи категории'}>
        {results.map(item => option(item.unicode, item.label))}
      </div> : <p className="emoji-caption" role="status">Эмодзи не найдены.</p>}
    </> : <p className="emoji-caption" role="status">{failed ? 'Список эмодзи не загрузился.' : 'Загружаем эмодзи…'}</p>}
    <div className="event-title-row">
      <input aria-label="Свой эмодзи" placeholder="Вставить свой эмодзи" maxLength={32} value={manual}
        onChange={event => setManual(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (pasted.success) choose(pasted.data);
          }
        }} />
      <button type="button" className="secondary" disabled={!pasted.success}
        onClick={() => { if (pasted.success) choose(pasted.data); }}>Выбрать</button>
    </div>
  </section>;
}
