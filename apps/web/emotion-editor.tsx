import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import { emotionNoteLimit, moods, moodsOf } from '../../packages/domain/emotions.js';
import type { EmotionDay } from '../../packages/domain/emotions.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';

type Mood = (typeof moods)[number];
const tint = (mood: Mood) => ({ '--mood-color': mood.color }) as CSSProperties;
const defaultMood = moods[0];

export function EmotionEditor({ entry, close, saved, stale, unauthorized }: {
  entry: EmotionDay; close: () => void; saved: (day: EmotionDay) => void; stale: () => void; unauthorized: () => void;
}) {
  const [picked, setPicked] = useState(entry.emotions);
  const [note, setNote] = useState(entry.note);
  const [mood, setMood] = useState<Mood>(moodsOf(entry.emotions)[0] ?? defaultMood);
  const [tooltip, setTooltip] = useState<{ name: string; text: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const press = useRef<{ timer: number; x: number; y: number } | undefined>(undefined);
  const held = useRef('');
  const tip = useRef<HTMLDivElement>(null);
  const date = Temporal.PlainDate.from(entry.date).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  const selectedMoods = moodsOf(picked);
  const changed = note.trim() !== entry.note || picked.length !== entry.emotions.length || picked.some(name => !entry.emotions.includes(name));

  function stopPress() {
    window.clearTimeout(press.current?.timer);
    press.current = undefined;
  }

  useEffect(() => stopPress, []);
  useEffect(() => { tip.current?.scrollIntoView({ block: 'nearest' }); }, [tooltip]);

  async function submit() {
    if (!changed || busy || conflict) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<EmotionDay>('/emotions/' + entry.date, 'PUT', { version: entry.version, emotions: picked, note });
      saved(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else {
        setError(description(failure));
        if (failure instanceof ApiError && failure.status === 409) setConflict(true);
      }
    } finally {
      setBusy(false);
    }
  }

  return <Dialog close={() => { if (!busy) close(); }}>
    <div className="dialog-heading">
      <div><h2 id="dialog-title">Эмоции</h2><p className="emotion-editor-date">{date}</p></div>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={19} /></button>
    </div>
    <div className="editor emotion-editor" onKeyDown={event => {
      if (event.key === 'Escape' && tooltip) {
        event.preventDefault();
        event.stopPropagation();
        setTooltip(undefined);
      }
    }}>
      {selectedMoods.length > 0 && <ul className="emotion-selected" aria-label="Выбрано за день">
        {selectedMoods.map(group => <li key={group.id} style={tint(group)}>
          <strong><i />{group.label}</strong><span>{picked.filter(name => Object.hasOwn(group.emotions, name)).join(', ')}</span>
        </li>)}
      </ul>}
      <div className="emotion-tabs" role="group" aria-label="Настроение">
        {moods.map(group => <button key={group.id} type="button" className="emotion-tab" style={tint(group)}
          aria-pressed={group.id === mood.id} onClick={() => {
            setMood(group);
            setTooltip(undefined);
          }}>{group.label}</button>)}
      </div>
      <div className="emotion-choices" style={tint(mood)} role="group" aria-label={mood.label}>
        {Object.entries(mood.emotions).map(([name, text]) => <button key={name} type="button" className="emotion-chip"
          aria-pressed={picked.includes(name)} aria-keyshortcuts="F2"
          aria-describedby={tooltip?.name === name ? 'emotion-definition' : undefined}
          onPointerDown={event => {
            if (event.button !== 0) return;
            stopPress();
            held.current = '';
            press.current = { x: event.clientX, y: event.clientY, timer: window.setTimeout(() => {
              held.current = name;
              setTooltip({ name, text });
            }, 500) };
          }}
          onPointerMove={event => {
            if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 10) stopPress();
          }}
          onPointerUp={stopPress} onPointerCancel={stopPress} onPointerLeave={stopPress}
          onContextMenu={event => event.preventDefault()}
          onKeyDown={event => {
            if (event.key !== 'F2') return;
            event.preventDefault();
            setTooltip({ name, text });
          }}
          onClick={event => {
            if (event.detail !== 0 && held.current === name) { held.current = ''; return; }
            setTooltip(undefined);
            setPicked(items => items.includes(name) ? items.filter(item => item !== name) : [...items, name]);
          }}>{name}</button>)}
      </div>
      {tooltip && <div className="emotion-definition">
        <div ref={tip} id="emotion-definition" role="tooltip"><strong>{tooltip.name}</strong><p>{tooltip.text}</p></div>
        <button type="button" className="icon" aria-label="Закрыть подсказку" onClick={() => setTooltip(undefined)}><X size={16} /></button>
      </div>}
      <label className="emotion-note">Заметка<textarea rows={3} maxLength={emotionNoteLimit} value={note} disabled={busy}
        placeholder="Что повлияло на настроение?" onChange={event => setNote(event.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="text-button delete" disabled={busy || !picked.length} onClick={() => {
          setPicked([]);
          setTooltip(undefined);
        }}>Снять эмоции</button>
        {conflict ? <button className="primary" type="button" onClick={stale}>Обновить</button> :
          <button className="primary" type="button" disabled={busy || !changed} onClick={() => void submit()}>
            {busy ? 'Сохраняем…' : 'Записать'}
          </button>}
      </div>
    </div>
  </Dialog>;
}
