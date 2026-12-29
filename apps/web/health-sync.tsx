import { useState } from 'react';
import { X } from 'lucide-react';
import type { Goal } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';

type Credentials = { token: string; endpoint: string };

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return <label>{label}<input readOnly value={value} onFocus={event => event.currentTarget.select()} />
    <button type="button" className="secondary" aria-label={'Скопировать: ' + label}
      onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => setCopied(false))}>
      {copied ? 'Скопировано' : 'Скопировать'}</button>
  </label>;
}

export function HealthSyncDialog({ goal, close, changed, unauthorized }: {
  goal: Goal; close: () => void; changed: () => void; unauthorized: () => void;
}) {
  const [credentials, setCredentials] = useState<Credentials>();
  const [connected, setConnected] = useState(!!goal.health);
  const [confirm, setConfirm] = useState<'rotate' | 'disconnect'>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const route = '/goals/' + goal.id + '/apple-health';

  async function update(disconnect = false) {
    setBusy(true);
    setError('');
    try {
      if (disconnect) {
        await api(route, 'DELETE');
        setCredentials(undefined);
        setConnected(false);
      } else {
        setCredentials(await api<Credentials>(route, 'POST'));
        setConnected(true);
      }
      setConfirm(undefined);
      changed();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    } finally { setBusy(false); }
  }

  const endpoint = credentials && new URL(credentials.endpoint, window.location.origin).href;
  return <Dialog close={() => { if (!busy) close(); }}>
    <div className="dialog-heading">
      <h2 id="dialog-title">Apple Health</h2>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={19} /></button>
    </div>
    <div className="editor health-setup">
      {credentials && endpoint ? <>
        <p>Вставь оба значения в действие «Получить содержимое URL» в приложении «Команды» на iPhone. Ключ виден только сейчас.</p>
        <CopyField label="Адрес" value={endpoint} />
        <CopyField label="Authorization" value={'Bearer ' + credentials.token} />
      </> : connected ?
        <p>{goal.health?.lastSync ? 'Последний импорт: ' +
          new Date(goal.health.lastSync).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' МСК' : 'Ждём первую выгрузку с iPhone.'}</p> :
        <p>Шаги и пульс отправляет приложение «Команды» на iPhone. Подключи цель, чтобы получить адрес и ключ.</p>}
      {confirm ? <div className="form-options">
        <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(undefined)}>Отмена</button>
        <button type="button" className="primary" disabled={busy}
          onClick={() => void update(confirm === 'disconnect')}>{confirm === 'disconnect' ? 'Отключить' : 'Заменить ключ'}</button>
      </div> : <div className="form-options">
        {!connected && <button className="primary" type="button" disabled={busy} onClick={() => void update()}>Подключить</button>}
        {connected && <>
          {!credentials && <button className="secondary" type="button" disabled={busy} onClick={() => setConfirm('rotate')}>Заменить ключ</button>}
          <button className="text-button delete" type="button" disabled={busy} onClick={() => setConfirm('disconnect')}>Отключить</button>
        </>}
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </Dialog>;
}
