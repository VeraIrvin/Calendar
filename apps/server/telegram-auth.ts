import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const maxAgeSeconds = 24 * 60 * 60;
const signedUser = z.object({ id: z.number().int() });

/** Checks the launch data that Telegram signs with the bot token and that it belongs to the owner. */
export function isOwnerLaunch(initData: string, token: string, owner: number, nowSeconds = Date.now() / 1000) {
  const fields = new URLSearchParams(initData);
  const hash = fields.get('hash') ?? '';
  if (!/^[a-f0-9]{64}$/.test(hash)) return false;
  fields.delete('hash');
  const checked = [...fields].map(([key, value]) => `${key}=${value}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', secret).update(checked).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return false;
  const age = nowSeconds - Number(fields.get('auth_date'));
  if (!(age >= -300 && age <= maxAgeSeconds)) return false;
  try { return signedUser.parse(JSON.parse(fields.get('user') ?? '')).id === owner; } catch { return false; }
}

/** Reads `Authorization: tma <launch data>`. Disabled unless the bot runs in this process. */
export function telegramOwnerRequest(authorization: string | undefined) {
  const { TELEGRAM_BOT_ENABLED: enabled, TELEGRAM_BOT_TOKEN: token, TELEGRAM_OWNER_ID: owner } = process.env;
  if (enabled !== '1' || !token || !owner || !authorization?.startsWith('tma ')) return false;
  return isOwnerLaunch(authorization.slice(4), token, Number(owner));
}
