export class ApiError extends Error {
  status: number;
  payload: any;
  constructor(status: number, message: string, payload: any) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

function messageFrom(payload: any, status: number): string {
  const d = payload?.detail;
  if (typeof d === "string") return d;
  if (Array.isArray(d) && d.length) {
    // FastAPI validation errors: [{loc, msg}]
    const e = d[0];
    const field = Array.isArray(e.loc) ? e.loc[e.loc.length - 1] : "";
    return `${field ? field + ": " : ""}${String(e.msg).replace(/^Value error, /, "")}`;
  }
  return status >= 500 ? "The server had a problem. Try again." : "Could not save. Try again.";
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch("/api" + path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  let payload: any = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = { detail: text }; }
  if (!res.ok) throw new ApiError(res.status, messageFrom(payload, res.status), payload);
  return payload as T;
}

export const get = <T = any>(p: string) => api<T>("GET", p);
export const post = <T = any>(p: string, b: unknown = {}) => api<T>("POST", p, b);
export const patch = <T = any>(p: string, b: unknown) => api<T>("PATCH", p, b);
export const put = <T = any>(p: string, b: unknown) => api<T>("PUT", p, b);
export const del = <T = any>(p: string) => api<T>("DELETE", p);
