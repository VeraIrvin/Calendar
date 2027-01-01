import { setTimeout as delay } from 'node:timers/promises';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { zone } from '../../packages/domain/calendar.js';
import { databaseUnavailable } from './db.js';
import { parseTelegramIntent, restoreSpaces, transcribeTelegramVoice } from './telegram-intent.js';
import { isGlued, separateKnownWords } from './telegram-spaces.js';
import { executeTelegramCommand, telegramDecision } from './telegram-calendar.js';
import { executeCycleCommand, parseCycleText } from './telegram-cycle.js';
import { sendDueDigests } from './telegram-digest.js';
import { emotionsUrl, toggleHabit, trackerButton } from './telegram-tracker.js';
import { showTodos, todoUrl } from './telegram-todo.js';
import { lastReminder, sendDueReminders } from './telegram-reminders.js';
import { careContext } from './telegram-care.js';
import type { Recent } from './telegram-intent.js';
import type { Answer } from './telegram-calendar.js';

const configSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().regex(/^\d+:[A-Za-z0-9_-]+$/),
  TELEGRAM_OWNER_ID: z.string().regex(/^[1-9]\d{0,14}$/).transform(Number),
  TELEGRAM_CHAT_ID: z.string().regex(/^[1-9]\d{0,14}$/).transform(Number),
  DEEPSEEK_API_KEY: z.string().trim().min(1),
});

const offline = 'Планер сейчас не отвечает. Повтори чуть позже.';

/** Long-polls Telegram until the signal aborts. */
export async function runTelegramBot(signal: AbortSignal): Promise<void> {
  const config = configSchema.safeParse(process.env);
  if (!config.success) {
    console.error('Бот не запущен. Проверь параметры:', config.error.issues.map(issue => issue.path[0]).join(', '));
    return;
  }
  const {
    TELEGRAM_BOT_TOKEN: token, TELEGRAM_OWNER_ID: owner, TELEGRAM_CHAT_ID: chat, DEEPSEEK_API_KEY: key,
  } = config.data;

  const user = z.object({ id: z.literal(owner) });
  const privateChat = z.object({ id: z.literal(chat), type: z.literal('private') });
  const voiceSchema = z.object({
    file_id: z.string().min(1), duration: z.number().int().nonnegative(), file_size: z.number().int().nonnegative().optional(),
  });
  const messageSchema = z.object({
    date: z.number().int(), from: user, chat: privateChat,
    text: z.string().trim().min(1).max(1000).optional(), voice: voiceSchema.optional(),
  });
  const callbackSchema = z.object({
    id: z.string(), from: user, message: z.object({ chat: privateChat }),
    data: z.string().regex(/^(?:save:\d{1,15}:\d{1,8}|(?:skip|undo):\d{1,15})$/),
  });
  const trackerCallbackSchema = z.object({
    id: z.string(), from: user, data: z.string().refine(data => trackerButton.test(data)),
    message: z.object({
      chat: privateChat, message_id: z.number().int(),
      reply_markup: z.object({ inline_keyboard: z.array(z.array(z.object({
        callback_data: z.string().optional(), web_app: z.unknown().optional(),
      }))) }),
    }),
  });
  const updateSchema = z.array(z.object({
    update_id: z.number().int().nonnegative(), message: z.unknown().optional(), callback_query: z.unknown().optional(),
  }));
  const telegramResult = z.object({ ok: z.literal(true), result: z.unknown() });

  async function telegram(method: string, payload: object) {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: method === 'getUpdates' ? AbortSignal.any([signal, AbortSignal.timeout(32_000)]) : AbortSignal.timeout(8_000),
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error('Telegram HTTP ' + response.status);
    return telegramResult.parse(await response.json()).result;
  }

  const maxAudioBytes = 8 * 1024 * 1024;
  async function downloadVoice(fileId: string) {
    const file = z.object({ file_path: z.string().regex(/^[\w.\/-]+$/) }).parse(await telegram('getFile', { file_id: fileId }));
    const parts = file.file_path.split('/');
    if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('Invalid voice file path');
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok || !response.body) throw new Error('Could not download voice file');
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxAudioBytes) throw new Error('Voice file too large');
        chunks.push(Uint8Array.from(value));
      }
    } finally { await reader.cancel(); }
    return new Blob(chunks, { type: 'audio/ogg' });
  }

  let followUp: { previousCommand: string; question: string; date: string; voice: boolean; expires: number } | undefined;
  let recent: { exchange: Recent; expires: number } | undefined;
  let cycleQuestion: { kind: 'mark' | 'unmark'; expires: number } | undefined;
  async function answer(update: number, message: z.infer<typeof messageSchema>): Promise<Answer> {
    const voice = message.voice;
    let text = message.text;
    if (voice) {
      if (voice.duration > 120 || (voice.file_size ?? 0) > maxAudioBytes) {
        return { text: 'Запиши голосовое до двух минут или напиши команду текстом.' };
      }
      try {
        text = await transcribeTelegramVoice(await downloadVoice(voice.file_id), key);
      } catch { return { text: 'Не удалось расшифровать голосовое. Попробуй ещё раз или напиши текстом.' }; }
    }
    if (!text) return { text: 'Пришли текст или короткое голосовое.' };
    const sentOn = Temporal.Instant.fromEpochMilliseconds(message.date * 1000).toZonedDateTimeISO(zone).toPlainDate();
    const pendingCycle = cycleQuestion && cycleQuestion.expires > Date.now() ? cycleQuestion.kind : undefined;
    if (voice && isGlued(text)) {
      // Phrases about the cycle are recognised here first, so only the other ones go to the language model.
      const separated = separateKnownWords(text);
      text = parseCycleText(separated, sentOn, pendingCycle) ? separated : await restoreSpaces(text, key) ?? separated;
    }
    const url = emotionsUrl();
    if (url && /^\/?(?:эмоции|настроение|emotions)[.!?]?$/i.test(text)) {
      followUp = undefined;
      return { text: 'Открывай и отмечай.', keyboard: [[{ text: '💛 Отметить эмоции', web_app: { url } }]] };
    }
    if (/^\/?(?:(?:мой |покажи |открой )?список(?: дел)?|ту ?ду|to-?do)[.!?]?$/i.test(text)) {
      followUp = undefined;
      return showTodos();
    }
    const cycle = parseCycleText(text, sentOn, pendingCycle);
    cycleQuestion = undefined;
    if (cycle) {
      // Health details are parsed here and never reach the language model.
      followUp = undefined;
      const result = await executeCycleCommand(update, cycle, sentOn);
      if (result.clarify && (cycle.kind === 'mark' || cycle.kind === 'unmark')) cycleQuestion = { kind: cycle.kind, expires: Date.now() + 10 * 60_000 };
      return voice ? { ...result, text: `Расслышала: «${text}».\n\n${result.text}` } : result;
    }
    if (text.startsWith('/')) {
      followUp = undefined;
      return { text: 'Пиши как удобно. Покажу и поменяю дела в календаре, найду событие, запишу мелочи в список дел, напомню о чём попросишь, пришлю уход за лицом, расскажу про шаги, сон, вес и привычки, отмечу месячные. На остальное просто отвечу. Текст и голосовые для разбора отправляются в DeepSeek. Перед записью из голосового покажу, что услышала, и попрошу подтвердить.' };
    }
    const context = followUp && followUp.expires > Date.now() ? followUp : undefined;
    const date = context?.date ?? sentOn.toString();
    let draft;
    const details = {
      ...(context ? { previousCommand: context.previousCommand, question: context.question } : {}),
      ...(!context && recent && recent.expires > Date.now() ? { recent: recent.exchange } : {}),
      now: Temporal.Now.zonedDateTimeISO(zone).toPlainTime().toString({ smallestUnit: 'minute' }),
      lastReminder: await lastReminder(),
      care: await careContext(Temporal.PlainDate.from(date)),
    };
    const parse = () => parseTelegramIntent(text, key, date, details);
    try { draft = await parse().catch(parse); }
    catch { return { text: 'Не получилось разобрать сообщение: сервис распознавания не ответил. Попробуй ещё раз чуть позже.' }; }
    recent = { exchange: { message: text, intent: draft.intent, date: draft.date, until: draft.until, title: draft.title,
      metrics: draft.metrics, reply: draft.reply }, expires: Date.now() + 10 * 60_000 };
    const heardVoice = !!voice || !!context?.voice;
    const result = await executeTelegramCommand(update, draft, heardVoice);
    followUp = result.clarify ? {
      previousCommand: [context?.previousCommand, text].filter(Boolean).join('\n').slice(-3000),
      question: result.text, date, voice: heardVoice, expires: Date.now() + 10 * 60_000,
    } : undefined;
    return voice ? { ...result, text: `Расслышала: «${text}».\n\n${result.text}`.trim() } : result;
  }

  function send(result: Answer) {
    if (result.photo) return telegram('sendPhoto', { chat_id: chat, photo: result.photo, protect_content: true, ...(result.text ? { caption: result.text } : {}) });
    return telegram('sendMessage', {
      chat_id: chat, text: result.text, protect_content: true,
      ...(result.buttons || result.keyboard ? { reply_markup: { inline_keyboard: result.keyboard ?? [result.buttons] } } : {}),
    });
  }

  async function digestLoop() {
    while (!signal.aborted) {
      await sendDueReminders(send).catch(() => console.error('Не удалось отправить напоминание. Повторим через минуту.'));
      await sendDueDigests(send).catch(() => console.error('Не удалось отправить сводку. Повторим через минуту.'));
      await delay(60_000 - Date.now() % 60_000, undefined, { signal }).catch(() => undefined);
    }
  }
  const digest = digestLoop();
  const menuUrl = todoUrl();
  if (menuUrl) void telegram('setChatMenuButton', {
    chat_id: chat, menu_button: { type: 'web_app', text: 'Дела', web_app: { url: menuUrl } },
  }).catch(() => console.error('Не удалось добавить кнопку «Дела» в чат.'));

  let offset: number | undefined;
  console.log('Бот ждёт новые сообщения от владелицы в личном чате.');
  while (!signal.aborted) {
    try {
      const updates = updateSchema.parse(await telegram('getUpdates', {
        offset, timeout: 25, allowed_updates: ['message', 'callback_query'],
      }));
      for (const update of updates) {
        offset = Math.max(offset ?? 0, update.update_id + 1);
        const callback = callbackSchema.safeParse(update.callback_query);
        if (callback.success) {
          const [decision, id, revision] = callback.data.data.split(':');
          if (decision !== 'save' && decision !== 'skip' && decision !== 'undo') continue;
          await telegram('answerCallbackQuery', { callback_query_id: callback.data.id }).catch(() => undefined);
          await send(await telegramDecision(Number(id), decision, revision === undefined ? undefined : Number(revision))
            .catch((error: unknown) => {
              if (databaseUnavailable(error)) return { text: offline };
              throw error;
            }));
          continue;
        }
        const mark = trackerCallbackSchema.safeParse(update.callback_query);
        if (mark.success) {
          const { id, data, message: source } = mark.data;
          const buttons = source.reply_markup.inline_keyboard.flat();
          const shown = buttons.flatMap(button => button.callback_data ?? []);
          const rows = await toggleHabit(data, shown, buttons.some(button => button.web_app)).catch(() => undefined);
          const text = rows ? 'Готово' : rows === null ? 'Эта кнопка уже не действует.' : 'Не получилось сохранить. Попробуй ещё раз.';
          await telegram('answerCallbackQuery', { callback_query_id: id, text }).catch(() => undefined);
          if (rows) await telegram('editMessageReplyMarkup', {
            chat_id: chat, message_id: source.message_id, reply_markup: { inline_keyboard: rows },
          });
          continue;
        }
        const message = messageSchema.safeParse(update.message);
        if (!message.success) continue;
        let result: Answer;
        try { result = await answer(update.update_id, message.data); }
        catch (error) {
          result = { text: databaseUnavailable(error) ? offline
            : 'Не удалось выполнить команду. Проверь день в календаре и попробуй ещё раз.' };
        }
        await send(result);
      }
    } catch (error) {
      if (signal.aborted) break;
      // Only the HTTP status is logged: request URLs contain the bot token.
      const status = error instanceof Error && /^Telegram HTTP \d+$/.test(error.message) ? ` (${error.message})` : '';
      console.error(`Ошибка обмена с Telegram${status}. Повторяем подключение.`);
      await delay(status.includes('401') ? 60_000 : 3000, undefined, { signal }).catch(() => undefined);
    }
  }
  await digest;
}
