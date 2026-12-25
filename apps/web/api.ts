const endpoints = '/calendar/api/v1';
let authorization: string | undefined;
export function authorizeApi(value: string) { authorization = value; }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoints + path, {
    method, signal,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(response.status, data.message ?? 'Не удалось подключиться к календарю.');
  }
  return response.status === 204 ? undefined as T : response.json();
}

export const description = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Не удалось подключиться. Попробуй ещё раз.';
