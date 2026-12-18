// Tiny client-side fetch helper that surfaces our ApiError envelope.

export class RequestError extends Error {
  status: number;
  detail?: string;
  constructor(message: string, status: number, detail?: string) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export async function api<T>(
  input: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new RequestError(
      data?.error ?? `Request failed (${res.status})`,
      res.status,
      data?.detail,
    );
  }
  return data as T;
}
