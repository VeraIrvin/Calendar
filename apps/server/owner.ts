import { hash } from '@node-rs/argon2';
import { migrate, pool, transaction } from './db.js';

const username = process.argv[2]?.trim().toLowerCase();
try {
  if (!username || !/^[a-z0-9._-]{3,48}$/.test(username)) throw new Error('Укажи логин из 3–48 латинских символов.');
  const input: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 520) throw new Error('Пароль слишком длинный.');
    input.push(chunk);
  }
  const password = Buffer.concat(input).toString('utf8').replace(/\r?\n$/, '');
  if (password.length < 12 || password.length > 128) throw new Error('Пароль должен содержать 12–128 символов.');
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await migrate();
  await transaction(async client => {
    await client.query(`
      INSERT INTO planner_owner(id, username, password_hash) VALUES (1, $1, $2)
      ON CONFLICT (id) DO UPDATE SET username=EXCLUDED.username, password_hash=EXCLUDED.password_hash
    `, [username, passwordHash]);
    await client.query('DELETE FROM planner_session WHERE owner_id = 1');
  });
  console.log('Учётная запись владельца настроена.');
} finally {
  await pool.end();
}
