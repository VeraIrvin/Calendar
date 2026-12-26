import { useState } from 'react';
import { X } from 'lucide-react';
import type { Goal } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';

type Credentials = { token: string; endpoint: string };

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
  const setup = endpoint && 'com.HealthExport://automation?' + new URLSearchParams({
    url: endpoint, name: 'Calendar — шаги', datatype: 'healthMetrics', format: 'json', exportversion: 'v2',
    metrics: 'Step Count', aggregatedata: 'true', interval: 'days', period: 'none', syncinterval: 'hours', syncquantity: '1',
  }).toString().replaceAll('+', '%20');
  return <Dialog close={() => { if (!busy) close(); }}>
    <div className="dialog-heading">
      <h2 id="dialog-title">Apple Health</h2>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={19} /></button>
    </div>
    <div className="editor health-setup">
      {credentials && setup ? <>
        <p>Открой настройку в Health Auto Export на iPhone, добавь заголовок Authorization и включи автоматизацию. Для проверки запусти первый экспорт вручную.</p>
        <p>Настройка запрашивает выгрузку раз в час. iPhone отправляет суточные итоги за сегодня и вчера.</p>
        <a className="secondary section-link" href={setup}>Открыть настройку на iPhone</a>
        <label>Authorization<input readOnly value={'Bearer ' + credentials.token} onFocus={event => event.currentTarget.select()} /></label>
      </> : connected ?
        <p>{goal.health?.lastSync ? 'Последний импорт: ' +
          new Date(goal.health.lastSync).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' МСК' : 'Ждём первую выгрузку с iPhone.'}</p> :
        <p>Для автоимпорта подключи шаги на iPhone через Health Auto Export.</p>}
      {connected && <p>Чтобы передавать сон и пульс, добавь в эту же автоматизацию метрики Sleep Analysis, Heart Rate и Resting Heart Rate. Summarize Data должно быть включено, Time Grouping: Day.</p>}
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
