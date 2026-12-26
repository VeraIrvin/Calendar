import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Mountain, Pencil, Plus } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { monthGrid } from '../../packages/domain/calendar.js';
import { addMonths, averageMonth, monthOf, monthSummary, nextDue, nextShare, payDate, salaryPlans, splitTotal } from '../../packages/domain/finance.js';
import type { Expense, ExpenseRow, Finance, MonthSummary } from '../../packages/domain/finance.js';
import { api, ApiError, description } from './api.js';
import { Brand, LogoutButton } from './calendar-header.js';
import { weekdays } from './editor.js';
import { dayLabel, ExpenseDialog, ExpenseEditor, IncomeDialog, monthName, PaydayDot, rubles, SpendDialog } from './finance-forms.js';
import { SettingsButton } from './settings.js';
import './money.css';
import './finance.css';

const inMonth = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
const monthIndex = (value: string) => Number(value.slice(5)) - 1;
const shortMonth = (value: string) => Temporal.PlainDate.from(value + '-01').toLocaleString('ru-RU', { month: 'short' }).slice(0, 3);
const horizon = 11;
const history = 24;
const plural = new Intl.PluralRules('ru-RU');
const monthsWord = (value: number) => ({ one: 'месяц', few: 'месяца' } as Record<string, string>)[plural.select(value)] ?? 'месяцев';

type Open = { kind: 'income' | 'spend' | 'new' } | { kind: 'edit'; item: Expense } | { kind: 'row'; id: string };

export function FinancePage({ signedOut }: { signedOut: () => void }) {
  const [data, setData] = useState<Finance>();
  const [month, setMonth] = useState<string>();
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Open>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const read = () => void api<Finance>('/finance', 'GET', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setData(result);
      setMonth(value => {
        const now = monthOf(result.today);
        const empty = (month: string) => !monthSummary(result, month).rows.length;
        // Before the first planned month begins, the page opens on that plan.
        return value ?? (empty(now) && !empty(addMonths(now, 1)) ? addMonths(now, 1) : now);
      });
      setError('');
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) signedOut();
      else setError(description(failure));
    });
    const refresh = () => { if (document.visibilityState === 'visible') read(); };
    read();
    window.addEventListener('focus', refresh);
    return () => { controller.abort(); window.removeEventListener('focus', refresh); };
  }, [revision, signedOut]);

  const reload = () => setRevision(value => value + 1);
  const summary = data && month ? monthSummary(data, month) : undefined;
  const current = data && monthOf(data.today);
  const form = { close: () => setOpen(undefined), done: () => { setOpen(undefined); reload(); }, unauthorized: signedOut };
  const row = open?.kind === 'row' ? summary?.rows.find(item => item.item.id === open.id) : undefined;

  return <>
    <header className="site-bar">
      <Brand label="Finance" />
      <div className="profile">
        <a className="icon section-link" href="/calendar/" aria-label="Календарь" title="Календарь"><CalendarDays size={17} /></a>
        <a className="icon section-link" href="/tracker" aria-label="Трекер целей" title="Трекер целей"><Mountain size={17} /></a>
        <SettingsButton unauthorized={signedOut} calendarChanged={reload} />
        <LogoutButton signedOut={signedOut} onError={setError} />
      </div>
    </header>
    <main className="tracker-workspace finance" aria-label="Финансы">
      {error && <p className="error" role="alert">{error} <button type="button" className="text-button" onClick={reload}>Повторить</button></p>}
      {!data || !month || !summary || !current ? !error && <p role="status">Загружаем финансы…</p> : <>
        <header className="page-header">
          <h1>{monthName(month)}</h1>
          <div className="navigation">
            <button type="button" className="icon nav" aria-label="Предыдущий месяц" disabled={month <= addMonths(current, -history)}
              onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft size={18} /></button>
            {month === current
              ? <button type="button" className="secondary today" onClick={() => setMonth(addMonths(current, 1))}>Следующий месяц</button>
              : <button type="button" className="secondary today" onClick={() => setMonth(current)}>Этот месяц</button>}
            <button type="button" className="icon nav" aria-label="Следующий месяц" disabled={month >= addMonths(current, horizon)}
              onClick={() => setMonth(addMonths(month, 1))}><ChevronRight size={18} /></button>
          </div>
        </header>
        <Overview summary={summary} month={month} editIncome={() => setOpen({ kind: 'income' })} />
        {!summary.past && <Salaries data={data} month={month} />}
        <div className="finance-columns">
          <Expenses data={data} summary={summary} month={month} open={setOpen} pay={async item => {
            try {
              await api('/finance/payments', 'POST', {
                id: crypto.randomUUID(), expenseId: item.item.id, title: null, date: data.today, amount: nextShare(item),
              });
              reload();
            } catch (failure) {
              if (failure instanceof ApiError && failure.status === 401) signedOut();
              else setError(description(failure));
            }
          }} />
          <div className="finance-side">
            {summary.spent > 0 && <Spending summary={summary} month={month} />}
            <PaymentCalendar data={data} month={month} summary={summary} />
          </div>
        </div>
        <Year data={data} current={current} month={month} choose={setMonth} />
        {open?.kind === 'income' && <IncomeDialog {...form} month={month} data={data} summary={summary} />}
        {open?.kind === 'spend' && <SpendDialog {...form} month={month} data={data} summary={summary} />}
        {open?.kind === 'new' && <ExpenseEditor {...form} month={month} paydays={data.paydays} date={month > current ? month + '-01' : data.today} />}
        {open?.kind === 'edit' && <ExpenseEditor {...form} entry={open.item} month={month} paydays={data.paydays} date={data.today} />}
        {row && <ExpenseDialog {...form} row={row} month={month} data={data} edit={() => setOpen({ kind: 'edit', item: row.item })} />}
      </>}
    </main>
  </>;
}

function Overview({ summary, month, editIncome }: { summary: MonthSummary; month: string; editIncome: () => void }) {
  const { past, income, expected, plan, spent, savings, saving, loanInTarget, left, uncertain, covered, cut } = summary;
  const short = left < 0;
  const room = income - expected + covered;
  return <section className="money-card finance-overview" aria-label="Итоги месяца">
    <div className="finance-left" data-short={short || undefined}>
      <span>{short ? !past && room >= 0 ? 'Не хватает на сбережения' : 'Не хватает' : past ? 'Осталось' : 'Останется свободных'}</span>
      <strong>{rubles(Math.abs(left))}</strong>
      <small>{past ? 'после трат и сбережений' : short && room >= 0 ? `после расходов остаётся ${rubles(room)} из ${rubles(savings)}` : 'к концу месяца, если всё пойдёт по плану'}</small>
    </div>
    <dl>
      <div>
        <dt>Доходы</dt><dd>{rubles(income)}</dd>
        {cut > 0 && <small>меньше на {rubles(cut)} из-за отпускных</small>}
        <button type="button" className="text-button" onClick={editIncome}>{income ? 'Изменить' : 'Указать зарплату'}</button>
      </div>
      <div>
        <dt>Расходы</dt><dd>{rubles(expected)}</dd>
        <small>{past ? `по плану было ${rubles(plan)}` : spent ? `уже потрачено ${rubles(spent)}` : `план на ${monthName(month).split(' ')[0].toLowerCase()}`}{!past && uncertain > 0 && `, под вопросом ${rubles(uncertain)}`}</small>
        {covered > 0 && <small>из них отложено раньше {rubles(covered)}</small>}
      </div>
      <div>
        <dt>{loanInTarget > 0 ? 'Сбережения без кредита' : 'Сбережения'}</dt><dd>{rubles(savings)}</dd>
        {loanInTarget > 0 && <small>Из цели {rubles(saving.target)} на кредит приходится {rubles(loanInTarget)}. Он учтён в расходах.</small>}
        <small>{!past && saving.target > 0 && saving.saved > 0 ? `уже отложено ${rubles(saving.saved)} · ` : ''}<a href="/tracker">{saving.target ? 'Цель в трекере' : 'Поставить цель'}</a></small>
      </div>
    </dl>
  </section>;
}

function rowNote({ item, split, covered, due, plan, spent }: ExpenseRow, past: boolean) {
  const parts = [];
  if (due) parts.push(dayLabel(due));
  if (item.kind === 'periodic') parts.push(`раз в ${item.everyMonths} ${monthsWord(item.everyMonths!)}`);
  if (item.kind === 'once') parts.push('один раз');
  if (split.length > 1) parts.push(split.map(share => rubles(share.amount)).join(' + '));
  if (item.uncertain) parts.push('под вопросом');
  if (covered) parts.push(covered >= plan ? 'отложено полностью' : `отложено ${rubles(covered)}`);
  if (plan && spent > plan) parts.push(`больше плана на ${rubles(spent - plan)}`);
  else if (!past && plan && spent && spent < plan) parts.push(`осталось ${rubles(plan - spent)}`);
  return parts.join(' · ');
}

function Expenses({ data, summary, month, open, pay }: {
  data: Finance; summary: MonthSummary; month: string; open: (value: Open) => void; pay: (row: ExpenseRow) => Promise<void>;
}) {
  const [paying, setPaying] = useState<string>();
  const { rows, other, otherSpent, past } = summary;
  const isCurrent = month === monthOf(data.today);
  const groups = [
    { title: 'Платежи', rows: rows.filter(row => row.item.kind !== 'limit').toSorted((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9')) },
    { title: 'Лимиты на месяц', rows: rows.filter(row => row.item.kind === 'limit') },
  ].filter(group => group.rows.length);
  const later = past ? [] : data.expenses.filter(item => !item.deletedOn && !rows.some(row => row.item.id === item.id))
    .flatMap(item => { const date = nextDue(item, month); return date ? [{ item, date }] : []; })
    .sort((a, b) => a.date.localeCompare(b.date));

  return <section className="money-card finance-expenses" aria-labelledby="finance-expenses">
    <header className="finance-heading">
      <h2 id="finance-expenses">Расходы</h2>
      <div>
        {month <= monthOf(data.today) && <button type="button" className="secondary" onClick={() => open({ kind: 'spend' })}>Записать трату</button>}
        {!past && <button type="button" className="icon secondary" aria-label="Новая постоянная трата" title="Новая постоянная трата"
          onClick={() => open({ kind: 'new' })}><Plus size={18} /></button>}
      </div>
    </header>
    {!rows.length && !other.length && <p className="finance-note">{past ? 'За этот месяц записей нет.' : 'Добавь первую трату: коммуналку, еду или спорт.'}</p>}
    {groups.map(group => <section key={group.title}>
      <h3>{group.title}</h3>
      <ul>{group.rows.map(row => {
        const { item, split, plan, spent } = row;
        const share = plan ? Math.min(100, spent * 100 / plan) : 0;
        const missing = !past && !item.split.length && !plan;
        return <li key={item.id}>
          <button type="button" className="finance-row" onClick={() => open(missing ? { kind: 'edit', item } : { kind: 'row', id: item.id })}>
            <span className="finance-emoji" aria-hidden="true">{item.emoji ?? '•'}</span>
            <span className="finance-name"><b>{item.title}{split.map(share => <PaydayDot key={share.day} day={share.day} paydays={data.paydays} />)}</b>
              {rowNote(row, past) && <small>{rowNote(row, past)}</small>}</span>
            <span className="finance-amount">{missing ? <em>Указать сумму</em> : past || spent
              ? <><b>{rubles(spent)}</b><small>из {rubles(plan)}</small></> : <b>{rubles(plan)}</b>}</span>
            {spent > 0 && plan > 0 && <span className="money-bar" data-over={spent > plan || undefined}
              style={{ '--jar-fill': share + '%' } as CSSProperties}><span /></span>}
          </button>
          {isCurrent && item.kind !== 'limit' && plan > 0 && (spent >= plan
            ? <span className="finance-paid" role="img" aria-label="Оплачено" title="Оплачено"><Check size={17} /></span>
            : <button type="button" className="finance-pay" disabled={!!paying} aria-label={`Отметить оплату: ${item.title}, ${rubles(nextShare(row))}`} title={`Оплачено ${rubles(nextShare(row))}`}
              onClick={() => { setPaying(item.id); void pay(row).finally(() => setPaying(undefined)); }}><Check size={17} /></button>)}
        </li>;
      })}</ul>
    </section>)}
    {other.length > 0 && <section>
      <h3>Вне плана</h3>
      <ul>{other.map(payment => <li key={payment.id}><button type="button" className="finance-row" onClick={() => open({ kind: 'spend' })}>
        <span className="finance-emoji" aria-hidden="true">•</span>
        <span className="finance-name"><b>{payment.title}</b><small>{dayLabel(payment.date)}</small></span>
        <span className="finance-amount"><b>{rubles(payment.amount)}</b></span>
      </button></li>)}</ul>
      {other.length > 1 && <p className="finance-note">Всего вне плана {rubles(otherSpent)}</p>}
    </section>}
    {later.length > 0 && <section>
      <h3>В другие месяцы</h3>
      <ul>{later.map(({ item, date }) => <li key={item.id}><button type="button" className="finance-row" onClick={() => open({ kind: 'edit', item })}>
        <span className="finance-emoji" aria-hidden="true">{item.emoji ?? '•'}</span>
        <span className="finance-name"><b>{item.title}</b><small>{dayLabel(date)}{date.slice(0, 4) !== month.slice(0, 4) && ' ' + date.slice(0, 4)}</small></span>
        <span className="finance-amount">{item.split.length ? <b>{rubles(splitTotal(item.split))}</b> : <em>Указать сумму</em>}</span>
      </button></li>)}</ul>
    </section>}
  </section>;
}

function Spending({ summary, month }: { summary: MonthSummary; month: string }) {
  const { rows, otherSpent, spent } = summary;
  const items = [
    ...rows.map(row => ({ id: row.item.id, name: (row.item.emoji ? row.item.emoji + ' ' : '') + row.item.title, amount: row.spent })),
    { id: 'other', name: 'Вне плана', amount: otherSpent },
  ].filter(item => item.amount > 0).sort((a, b) => b.amount - a.amount);
  return <section className="money-card" aria-labelledby="finance-spending">
    <header className="finance-heading"><h2 id="finance-spending">Куда ушли деньги в {inMonth[monthIndex(month)]}</h2></header>
    <ul className="finance-shares">{items.map(item => <li key={item.id}>
      <span>{item.name}</span><span><b>{rubles(item.amount)}</b> <small>{Math.round(item.amount * 100 / spent)}%</small></span>
      <span className="money-bar" style={{ '--jar-fill': item.amount * 100 / items[0].amount + '%' } as CSSProperties}><span /></span>
    </li>)}</ul>
    <p className="finance-note">Всего {rubles(spent)}</p>
  </section>;
}

function Salaries({ data, month }: { data: Finance; month: string }) {
  const plans = salaryPlans(data, month);
  if (!plans.some(plan => plan.amount || plan.shares.length)) return null;
  const named = plans.length === 2 && plans[0].amount !== plans[1].amount;
  const largest = Math.max(...plans.map(plan => plan.amount));
  return <div className="finance-salaries">{plans.map(plan => <section key={plan.day} className="money-card" aria-labelledby={'finance-salary-' + plan.day}>
    <header>
      <h2 id={'finance-salary-' + plan.day}><PaydayDot day={plan.day} paydays={data.paydays} />{named ? plan.amount === largest ? 'Большая' : 'Маленькая' : 'Зарплата'}
        <small>{dayLabel(plan.date)}</small></h2>
      <b>{rubles(plan.amount)}</b>
    </header>
    <ul>{plan.shares.map(({ item, amount, reserved, paid }) => <li key={item.id} data-paid={paid || undefined}>
      <span>{item.emoji} {item.title}{item.uncertain && <small> под вопросом</small>}</span><span>{reserved > 0 && <small>отложено {rubles(reserved)}{amount > 0 && ' · '}</small>}{amount > 0 && rubles(amount)}</span>
    </li>)}</ul>
    <footer data-short={plan.left < 0 || undefined}><span>{plan.left < 0 ? 'Не хватает' : 'Остаётся'}</span><b>{rubles(Math.abs(plan.left))}</b></footer>
  </section>)}</div>;
}

function PaymentCalendar({ data, month, summary }: { data: Finance; month: string; summary: MonthSummary }) {
  const marks = new Map<string, { emoji: string; label: string }[]>();
  const add = (date: string, emoji: string, label: string) => marks.set(date, [...marks.get(date) ?? [], { emoji, label }]);
  // The next month's first salary can move back to a Friday of this one.
  for (const value of [month, addMonths(month, 1)]) for (const number of data.paydays) add(payDate(value, number), '💰', 'Зарплата');
  for (const row of summary.rows) if (row.due) add(row.due, row.item.emoji ?? '•', row.item.title);
  return <section className="money-card" aria-labelledby="finance-calendar">
    <header className="finance-heading"><h2 id="finance-calendar">Календарь платежей</h2></header>
    <div className="finance-calendar">
      {weekdays.map(name => <span key={name} className="finance-weekday">{name}</span>)}
      {monthGrid(month).map(date => {
        const key = date.toString();
        const inside = monthOf(key) === month;
        const items = inside ? marks.get(key) ?? [] : [];
        return <div key={key} data-outside={!inside || undefined} data-today={key === data.today || undefined} title={items.map(item => item.label).join(', ') || undefined}>
          <span>{date.day}</span>
          <span className="finance-marks">{items.map((item, index) => <i key={index} role="img" aria-label={item.label}>{item.emoji}</i>)}</span>
        </div>;
      })}
    </div>
  </section>;
}

function Year({ data, current, month, choose }: { data: Finance; current: string; month: string; choose: (month: string) => void }) {
  const [hovered, setHovered] = useState<string>();
  const months = Array.from({ length: horizon + 1 }, (_, index) => {
    const value = addMonths(current, index);
    const { income, savings, expected, covered, left } = monthSummary(data, value);
    return { value, available: Math.max(0, income + covered - savings), expected, left };
  });
  const highest = Math.max(...months.flatMap(item => [item.available, item.expected]));
  if (!highest) return null;
  const shown = months.find(item => item.value === (hovered ?? month)) ?? months[0];
  const height = (value: number) => value * 100 / highest + '%';
  const average = averageMonth(data.expenses);
  return <section className="money-card finance-year" aria-labelledby="finance-year">
    <header className="finance-heading"><h2 id="finance-year">Год вперёд</h2>
      {average > 0 && <p className="finance-note">Обычный месяц стоит {rubles(average)} вместе с редкими платежами</p>}</header>
    <p className="finance-year-detail" aria-live="polite"><b>{monthName(shown.value)}</b>
      <span>расходы {rubles(shown.expected)}</span>
      <span data-short={shown.left < 0 || undefined}>{shown.left < 0 ? 'не хватает' : 'свободно'} {rubles(Math.abs(shown.left))}</span></p>
    <div className="finance-bars">{months.map(item => <button key={item.value} type="button" aria-pressed={item.value === month}
      aria-label={`${monthName(item.value)}: расходы ${rubles(item.expected)}, ${item.left < 0 ? 'не хватает' : 'свободно'} ${rubles(Math.abs(item.left))}`}
      onClick={() => choose(item.value)} onMouseEnter={() => setHovered(item.value)} onMouseLeave={() => setHovered(undefined)}
      onFocus={() => setHovered(item.value)} onBlur={() => setHovered(undefined)}>
      <span className="finance-bar" data-short={item.left < 0 || undefined}>
        <i style={{ height: height(item.expected) }} />{item.available > 0 && <u style={{ bottom: height(item.available) }} />}
      </span>
      <span>{shortMonth(item.value)}</span>
    </button>)}</div>
    <ul className="finance-legend"><li><i />Расходы</li><li><i data-short />Расходы больше доступного</li><li><u />Доход и отложенное минус накопления</li></ul>
  </section>;
}
