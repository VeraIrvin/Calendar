import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Trash2, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { addMonths, monthOf, nextShare, splitTotal } from '../../packages/domain/finance.js';
import type { Expense, ExpenseInput, ExpenseKind, ExpenseRow, Finance, MonthSummary, Split } from '../../packages/domain/finance.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';
import { EmojiPicker } from './emoji-picker.js';
import { monthLabel } from './calendar-header.js';

const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
export const rubles = (value: number) => format.format(value) + '\u00a0₽';
export const monthName = (value: string) => monthLabel(Temporal.PlainDate.from(value + '-01'));
export const dayLabel = (date: string) => Temporal.PlainDate.from(date).toLocaleString('ru-RU', { day: 'numeric', month: 'long' });

const amountPattern = '[0-9][0-9 \u00a0]*([.,][0-9]{1,2})?';
const readAmount = (value: FormDataEntryValue | null) => {
  const text = String(value ?? '').replace(/[\s\u00a0]/g, '').replace(',', '.');
  return text ? Number(text) : null;
};

function Amount({ name, label, value, required = false, disabled, autoFocus }: {
  name: string; label: ReactNode; value?: number | null; required?: boolean; disabled: boolean; autoFocus?: boolean;
}) {
  return <label>{label}<input name={name} inputMode="decimal" autoComplete="off" pattern={amountPattern} title="Например, 5 000 или 499,90"
    placeholder="0 ₽" required={required} disabled={disabled} autoFocus={autoFocus} defaultValue={value ? format.format(value) : ''} /></label>;
}

/** The dot repeats the payday everywhere, so it is clear which salary covers an expense. */
export function PaydayDot({ day, paydays }: { day: number; paydays: number[] }) {
  return <i className="finance-dot" data-payday={Math.max(0, paydays.indexOf(day)) % 4} role="img" aria-label={`С зарплаты ${day}-го`} title={`С зарплаты ${day}-го`} />;
}

function SplitFields({ split, paydays, disabled, prefix = 'split-' }: { prefix?: string; split: Split; paydays: number[]; disabled: boolean }) {
  const days = paydays.length ? paydays : [1];
  return <div className="form-grid">{days.map((day, index) => <Amount key={day} name={prefix + day} disabled={disabled}
    label={paydays.length ? <span className="finance-split-label"><PaydayDot day={day} paydays={paydays} />С зарплаты {day}-го</span> : 'Сумма'}
    value={splitTotal(split.filter(share => share.day === day || index === 0 && !days.includes(share.day)))} />)}</div>;
}
const readSplit = (fields: FormData, paydays: number[], prefix = 'split-'): Split => (paydays.length ? paydays : [1])
  .map(day => ({ day, amount: readAmount(fields.get(prefix + day)) ?? 0 })).filter(share => share.amount > 0);

/** Runs a write, then reloads the page data. Errors stay in the open form. */
function useSave(done: () => void, unauthorized: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      done();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    } finally { setBusy(false); }
  }
  return { busy, save, message: error && <p className="error" role="alert">{error}</p> };
}

function Heading({ title, note, close, busy }: { title: ReactNode; note?: string; close: () => void; busy: boolean }) {
  return <div className="dialog-heading">
    <div><h2 id="dialog-title">{title}</h2>{note && <p className="finance-note">{note}</p>}</div>
    <button type="button" className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={19} /></button>
  </div>;
}

const kinds: { id: ExpenseKind; label: string; hint: string }[] = [
  { id: 'monthly', label: 'Каждый месяц', hint: 'Одна и та же сумма каждый месяц.' },
  { id: 'limit', label: 'Лимит', hint: 'Сколько можно потратить за месяц: еда, такси.' },
  { id: 'periodic', label: 'Реже', hint: 'Платёж раз в несколько месяцев.' },
  { id: 'once', label: 'Один раз', hint: 'Только в одном месяце.' },
];

type FormProps = { close: () => void; done: () => void; unauthorized: () => void };

export function ExpenseEditor({ entry, date, month, paydays, close, done, unauthorized }: FormProps & { entry?: Expense; date: string; month: string; paydays: number[] }) {
  const [id] = useState(() => entry?.id ?? crypto.randomUUID());
  const [kind, setKind] = useState<ExpenseKind>(entry?.kind ?? 'monthly');
  const [emoji, setEmoji] = useState(entry?.emoji ?? null);
  const [picking, setPicking] = useState(false);
  const [day, setDay] = useState(String(entry?.dueDay ?? ''));
  const [removing, setRemoving] = useState(false);
  const { busy, save, message } = useSave(done, unauthorized);
  const dated = kind === 'periodic' || kind === 'once';
  const single = kind === 'monthly';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const expense: ExpenseInput = {
      title: String(fields.get('title')), emoji, kind, split: readSplit(fields, paydays), uncertain: fields.has('uncertain'),
      dueDay: single && day ? Number(day) : null,
      everyMonths: kind === 'periodic' ? Number(fields.get('every')) : null,
      startsOn: dated ? String(fields.get('date')) : null,
      remind: dated || single && !!day ? fields.has('remind') : true,
    };
    void save(() => entry ? api('/finance/expenses/' + id, 'PUT', { version: entry.version, expense })
      : api('/finance/expenses', 'POST', { id, from: month, expense }));
  }

  return <Dialog close={() => { if (!busy) close(); }}>
    <Heading title={entry ? 'Изменить трату' : 'Новая трата'} close={close} busy={busy} />
    <form className="editor" onSubmit={submit}>
      <div className="goal-title-row">
        <label>Название<input name="title" required maxLength={60} defaultValue={entry?.title} autoFocus={!entry} disabled={busy} /></label>
        <button type="button" className="option marker-option" aria-label="Выбрать эмодзи" aria-expanded={picking}
          onClick={() => setPicking(value => !value)}>{emoji ?? '🙂'}</button>
      </div>
      {picking && <EmojiPicker value={emoji ?? ''} onChoose={value => { setEmoji(value); setPicking(false); }} />}
      <div className="segments" role="group" aria-label="Как часто">
        {kinds.map(item => <button key={item.id} type="button" aria-pressed={kind === item.id} disabled={busy}
          onClick={() => setKind(item.id)}>{item.label}</button>)}
      </div>
      <p className="finance-note">{kinds.find(item => item.id === kind)!.hint}</p>
      <SplitFields split={entry?.split ?? []} paydays={paydays} disabled={busy} />
      <div className="form-grid">
        {dated && <label>{kind === 'once' ? 'Дата' : 'Ближайший платёж'}<input type="date" name="date" required
          defaultValue={entry?.startsOn ?? date} disabled={busy} /></label>}
        {kind === 'periodic' && <label>Раз в сколько месяцев<input type="number" name="every" min={2} max={60} required
          defaultValue={entry?.everyMonths ?? 3} disabled={busy} /></label>}
        {single && <label>Число месяца, если есть<input type="number" min={1} max={31} value={day} placeholder="Любое" disabled={busy}
          onChange={event => setDay(event.target.value)} /></label>}
      </div>
      {(dated || single && !!day) && <label className="check-label"><input type="checkbox" name="remind" defaultChecked={entry?.remind ?? true}
        disabled={busy} />Напомнить в Telegram за день и в день платежа</label>}
      <label className="check-label"><input type="checkbox" name="uncertain" defaultChecked={entry?.uncertain} disabled={busy} />Под вопросом</label>
      {message}
      <div className="form-actions">
        {entry && (removing
          ? <button type="button" className="danger" disabled={busy}
            onClick={() => void save(() => api('/finance/expenses/' + id, 'DELETE', { version: entry.version }))}>Удалить с этого месяца</button>
          : <button type="button" className="text-button delete" disabled={busy} onClick={() => setRemoving(true)}>Удалить</button>)}
        <button className="primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить'}</button>
      </div>
    </form>
  </Dialog>;
}

export function ExpenseDialog({ row, month, data, edit, close, done, unauthorized }: FormProps & {
  row: ExpenseRow; month: string; data: Finance; edit: () => void;
}) {
  const { item, split, reserved, plan, payments } = row;
  const { busy, save, message } = useSave(done, unauthorized);
  const current = monthOf(data.today);
  const own = data.plans.some(value => value.expenseId === item.id && value.month === month);
  const title = <>{item.emoji && <span aria-hidden="true">{item.emoji} </span>}{item.title}</>;
  return <Dialog close={() => { if (!busy) close(); }}>
    <Heading title={title} note={monthName(month)} close={close} busy={busy} />
    <div className="editor">
      {month >= current && !item.deletedOn && <form key={'plan-' + plan} className="finance-inline" onSubmit={event => {
        event.preventDefault();
        const value = readSplit(new FormData(event.currentTarget), data.paydays);
        void save(() => api(`/finance/expenses/${item.id}/months/${month}`, 'PUT', { split: value }));
      }}>
        <h3>План только на этот месяц</h3>
        <SplitFields split={split} paydays={data.paydays} disabled={busy} />
        <button className="secondary" disabled={busy}>Сохранить план</button>
        {own && <button type="button" className="text-button" disabled={busy}
          onClick={() => void save(() => api(`/finance/expenses/${item.id}/months/${month}`, 'PUT', { split: null }))}>Вернуть обычный</button>}
      </form>}
      {month >= current && split.length > 0 && <form key={'reserve-' + splitTotal(reserved)} className="finance-spend" onSubmit={event => {
        event.preventDefault();
        const value = readSplit(new FormData(event.currentTarget), data.paydays, 'reserve-');
        void save(() => api(`/finance/expenses/${item.id}/reserves/${month}`, 'PUT', { split: value }));
      }}>
        <h3>Уже отложено на этот месяц</h3>
        <p className="finance-note">Эта сумма не будет браться из зарплаты.</p>
        <SplitFields prefix="reserve-" split={reserved} paydays={data.paydays} disabled={busy} />
        <button className="secondary" disabled={busy}>Сохранить отложенное</button>
      </form>}
      {month <= current && <SpendForm expense={item} month={month} today={data.today} amount={item.kind === 'limit' ? null : nextShare(row) || null}
        busy={busy} save={save} />}
      <PaymentList payments={payments.map(payment => ({ ...payment, label: dayLabel(payment.date) }))} busy={busy}
        remove={id => void save(() => api('/finance/payments/' + id, 'DELETE'))} />
      {message}
      {!item.deletedOn && <div className="form-actions"><button type="button" className="secondary" disabled={busy} onClick={edit}>Изменить на все месяцы</button></div>}
    </div>
  </Dialog>;
}

function PaymentList({ payments, busy, remove }: {
  payments: { id: string; label: string; amount: number }[]; busy: boolean; remove: (id: string) => void;
}) {
  if (!payments.length) return null;
  return <ul className="finance-records">{payments.map(payment => <li key={payment.id}>
    <span>{payment.label}</span><strong>{rubles(payment.amount)}</strong>
    <button type="button" className="icon" aria-label={`Удалить запись: ${payment.label}, ${rubles(payment.amount)}`} disabled={busy}
      onClick={() => remove(payment.id)}><Trash2 size={16} /></button>
  </li>)}</ul>;
}

function dateBounds(month: string, today: string) {
  const first = Temporal.PlainDate.from(month + '-01');
  const last = first.with({ day: first.daysInMonth }).toString();
  return { min: first.toString(), max: last < today ? last : today };
}

function SpendForm({ expense, month, today, amount, busy, save }: {
  expense: Expense; month: string; today: string; amount: number | null; busy: boolean; save: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const bounds = dateBounds(month, today);
  return <form className="finance-spend" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void save(() => api('/finance/payments', 'POST', {
      id, expenseId: expense.id, title: null, date: String(fields.get('date')), amount: readAmount(fields.get('amount')),
    }));
  }}>
    <div className="form-grid">
      <Amount name="amount" label="Потрачено" value={amount} required disabled={busy} />
      <label>Дата<input type="date" name="date" required {...bounds} defaultValue={bounds.max} disabled={busy} /></label>
    </div>
    <button className="primary" disabled={busy}>Записать трату</button>
  </form>;
}

/** Records spending in any category, including money that was never planned. */
export function SpendDialog({ month, data, summary, close, done, unauthorized }: FormProps & { month: string; data: Finance; summary: MonthSummary }) {
  const [id] = useState(() => crypto.randomUUID());
  const items = data.expenses.filter(item => !item.deletedOn);
  const [category, setCategory] = useState(items[0]?.id ?? '');
  const { busy, save, message } = useSave(done, unauthorized);
  const bounds = dateBounds(month, data.today);
  return <Dialog close={() => { if (!busy) close(); }}>
    <Heading title="Записать трату" note={monthName(month)} close={close} busy={busy} />
    <form className="editor" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void save(() => api('/finance/payments', 'POST', {
        id, expenseId: category || null, title: category ? null : String(fields.get('title')),
        date: String(fields.get('date')), amount: readAmount(fields.get('amount')),
      }));
    }}>
      <div className="form-grid">
        <Amount name="amount" label="Сумма" required disabled={busy} autoFocus />
        <label>Дата<input type="date" name="date" required {...bounds} defaultValue={bounds.max} disabled={busy} /></label>
      </div>
      <label>На что<select value={category} onChange={event => setCategory(event.target.value)} disabled={busy}>
        {items.map(item => <option key={item.id} value={item.id}>{item.emoji} {item.title}</option>)}
        <option value="">Другое, вне плана</option>
      </select></label>
      {!category && <label>Название<input name="title" required maxLength={60} placeholder="Например, подарок" disabled={busy} /></label>}
      <PaymentList payments={summary.other.map(payment => ({ ...payment, label: `${payment.title}, ${dayLabel(payment.date)}` }))} busy={busy}
        remove={payment => void save(() => api('/finance/payments/' + payment, 'DELETE'))} />
      {message}
      <div className="form-actions"><button className="primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Записать'}</button></div>
    </form>
  </Dialog>;
}

export function IncomeDialog({ month, data, summary, close, done, unauthorized }: FormProps & { month: string; data: Finance; summary: MonthSummary }) {
  const [id] = useState(() => crypto.randomUUID());
  const [vacationId] = useState(() => crypto.randomUUID());
  const [scope, setScope] = useState<'all' | 'month'>(!summary.past && !data.salary.length ? 'all' : 'month');
  const { busy, save, message } = useSave(done, unauthorized);
  const { salary, incomes, cut } = summary;
  const first = month + '-01';
  const bounds = { min: first, max: Temporal.PlainDate.from(first).add({ months: 1 }).subtract({ days: 1 }).toString(),
    defaultValue: monthOf(data.today) === month ? data.today : first };
  return <Dialog close={() => { if (!busy) close(); }}>
    <Heading title="Доходы" note={monthName(month)} close={close} busy={busy} />
    <div className="editor">
      {salary.length ? <form className="finance-spend" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void save(() => api('/finance/salary', 'PUT', {
          month, scope, amounts: salary.map(({ day }) => ({ day, amount: readAmount(fields.get('salary-' + day)) ?? 0 })),
        }));
      }}>
        <div className="form-grid">{salary.map(item => <Amount key={scope + item.day} name={'salary-' + item.day}
          label={'Зарплата ' + dayLabel(item.date)} value={scope === 'all' ? item.usual : item.amount} disabled={busy} />)}</div>
        {cut > 0 && scope === 'month' && <p className="finance-note">Уже меньше на {rubles(cut)}: столько отпускных пришло в прошлом месяце. Узнаешь точную сумму, впиши её сюда.</p>}
        {!summary.past && <div className="segments" role="group" aria-label="Для каких месяцев">
          <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>На все месяцы</button>
          <button type="button" aria-pressed={scope === 'month'} onClick={() => setScope('month')}>Только этот месяц</button>
        </div>}
        <button className="primary" disabled={busy}>Сохранить зарплату</button>
      </form> : <p className="finance-note">Выбери дни зарплаты в настройках календаря.</p>}
      <form className="finance-spend finance-extra" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void save(() => api('/finance/incomes', 'POST', {
          id: vacationId, title: 'Отпускные', date: String(fields.get('date')), amount: readAmount(fields.get('amount')), vacation: true,
        }));
      }}>
        <h3>Отпускные</h3>
        <p className="finance-note">Зарплата за {monthName(addMonths(month, 1)).toLowerCase()} уменьшится на эту сумму.</p>
        <div className="form-grid">
          <Amount name="amount" label="Сумма" required disabled={busy} />
          <label>Когда пришли<input type="date" name="date" required {...bounds} disabled={busy} /></label>
        </div>
        <button className="secondary" disabled={busy}>Добавить отпускные</button>
      </form>
      <form className="finance-spend finance-extra" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void save(() => api('/finance/incomes', 'POST', {
          id, title: String(fields.get('title')), date: String(fields.get('date')), amount: readAmount(fields.get('amount')), vacation: false,
        }));
      }}>
        <h3>Другой доход</h3>
        <label>Название<input name="title" required maxLength={60} placeholder="Премия, возврат, подарок" disabled={busy} /></label>
        <div className="form-grid">
          <Amount name="amount" label="Сумма" required disabled={busy} />
          <label>Дата<input type="date" name="date" required {...bounds} disabled={busy} /></label>
        </div>
        <button className="secondary" disabled={busy}>Добавить доход</button>
      </form>
      <PaymentList payments={incomes.map(item => ({ ...item, label: `${item.title}, ${dayLabel(item.date)}` }))} busy={busy}
        remove={income => void save(() => api('/finance/incomes/' + income, 'DELETE'))} />
      {message}
    </div>
  </Dialog>;
}
