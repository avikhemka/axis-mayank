export const DAY = 864e5;

export const rs = (n: unknown) =>
  "Rs " + (Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });

export const fd = (t?: number | null) =>
  t ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "–";

export const ft = (t?: number | null) =>
  t ? new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

export const iso = (t?: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "");

export const sum = <T,>(a: T[], f: (x: T) => number) => a.reduce((x, y) => x + (Number(f(y)) || 0), 0);

export const roleName = (r?: string | null) =>
  r === "admin" ? "Admin" : r === "head" ? "Head of Accounts" : "Accountant";
