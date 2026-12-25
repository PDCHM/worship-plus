"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

export type Subscriber = { id: string; full_name: string | null; email: string | null; created_at: string; last_seen_at: string | null };
export type Tip = { id: string; name: string | null; amount: number; currency: string; tip_date: string; note: string | null; created_at: string };

type SortKey = "sno" | "name" | "email" | "joined" | "active";
type Sort = { key: SortKey; dir: "asc" | "desc" };

const TZ = "Asia/Singapore";
const monthKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(d); // "2026-12"
const todaySG = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const fmtDate = (iso: string) => new Intl.DateTimeFormat("en-SG", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
const fmtTipDate = (ymd: string) => new Intl.DateTimeFormat("en-SG", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(ymd + "T00:00:00Z"));
const money = (amount: number, currency: string) => {
  const n = new Intl.NumberFormat("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  return currency === "SGD" ? `S$${n}` : `${currency} ${n}`;
};
const sumByCurrency = (tips: Tip[]) => {
  const m = new Map<string, number>();
  for (const t of tips) m.set(t.currency, (m.get(t.currency) ?? 0) + t.amount);
  if (!m.size) return money(0, "SGD");
  return [...m.entries()].map(([c, a]) => money(a, c)).join(" + ");
};

function relativeTime(iso: string | null, now: number): string {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24); if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  const mo = Math.round(d / 30); if (mo < 12) return `${mo} month${mo === 1 ? "" : "s"} ago`;
  const y = Math.round(d / 365); return `${y} year${y === 1 ? "" : "s"} ago`;
}

// Spreadsheet-safe CSV cell (quotes, and no formula injection).
const csvCell = (v: string) => {
  const safe = /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const SORT_OPTIONS: { label: string; sort: Sort }[] = [
  { label: "Newest joined", sort: { key: "joined", dir: "desc" } },
  { label: "Oldest joined", sort: { key: "joined", dir: "asc" } },
  { label: "Name A–Z", sort: { key: "name", dir: "asc" } },
  { label: "Email A–Z", sort: { key: "email", dir: "asc" } },
  { label: "Recently active", sort: { key: "active", dir: "desc" } },
];

function Sparkline({ values }: { values: number[] }) {
  const w = 120, h = 36, max = Math.max(1, ...values);
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const pts = values.map((v, i) => [i * step, h - 3 - (v / max) * (h - 6)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="overflow-visible">
      <path d={`${line} L${w},${h} L0,${h} Z`} fill="#735fee" opacity="0.12" />
      <path d={line} fill="none" stroke="#735fee" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {pts.length > 0 && <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="3" fill="#735fee" />}
    </svg>
  );
}

function Tile({ label, value, sub, icon, children }: { label: string; value: string; sub?: string; icon: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="rounded-3xl bg-white border border-violet-100 shadow-sm shadow-violet-900/5 p-5 flex items-end justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-500">
          <span className="w-8 h-8 rounded-xl bg-[#efe9fe] text-[#735fee] flex items-center justify-center">{icon}</span>
          {label}
        </div>
        <div className="mt-3 text-3xl font-bold tracking-tight text-slate-900" data-admin-tile-value>{value}</div>
        {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
      </div>
      {children}
    </div>
  );
}

const ic = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };

export default function AdminDashboard({ subscribers, tips: initialTips, loadError, now }: { subscribers: Subscriber[]; tips: Tip[]; loadError: string | null; now: number }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>({ key: "joined", dir: "desc" });
  const [sortMenu, setSortMenu] = useState(false);
  const [tips, setTips] = useState<Tip[]>(initialTips);

  // ── Tiles ──
  const thisMonth = monthKey(new Date(now));
  const newThisMonth = subscribers.filter((s) => monthKey(new Date(s.created_at)) === thisMonth).length;
  const spark = useMemo(() => {
    const months: string[] = [];
    const d = new Date(now);
    for (let i = 11; i >= 0; i--) months.push(monthKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 15))));
    const counts = new Map(months.map((m) => [m, 0]));
    for (const s of subscribers) { const k = monthKey(new Date(s.created_at)); if (counts.has(k)) counts.set(k, counts.get(k)! + 1); }
    return months.map((m) => counts.get(m)!);
  }, [subscribers, now]);
  const tipsThisMonth = tips.filter((t) => t.tip_date.slice(0, 7) === thisMonth);

  // ── Table ──
  const ordered = useMemo(() => {
    const base = subscribers.map((s, i) => ({ ...s, sno: i + 1 })); // S/No = join order
    const val = (s: (typeof base)[number]): string | number => {
      switch (sort.key) {
        case "sno": return s.sno;
        case "name": return (s.full_name || "").toLocaleLowerCase();
        case "email": return (s.email || "").toLocaleLowerCase();
        case "joined": return new Date(s.created_at).getTime();
        case "active": return s.last_seen_at ? new Date(s.last_seen_at).getTime() : -Infinity;
      }
    };
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...base].sort((a, b) => {
      const x = val(a), y = val(b);
      if (sort.key === "name" || sort.key === "email") {
        if (!x && y) return 1; if (x && !y) return -1; // blanks last
      }
      return (x < y ? -1 : x > y ? 1 : 0) * dir || a.sno - b.sno;
    });
  }, [subscribers, sort]);
  const q = query.trim().toLocaleLowerCase();
  const rows = q ? ordered.filter((s) => (s.full_name || "").toLocaleLowerCase().includes(q) || (s.email || "").toLocaleLowerCase().includes(q)) : ordered;

  const clickHeader = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "joined" || key === "active" ? "desc" : "asc" }));

  const exportCsv = () => {
    const lines = [["S/No", "Name", "Email", "Joined", "Last active"].join(",")];
    for (const s of ordered) lines.push([String(s.sno), s.full_name || "", s.email || "", s.created_at, s.last_seen_at || ""].map(csvCell).join(","));
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `worship-plus-subscribers-${todaySG()}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ── Tips ──
  const [form, setForm] = useState({ name: "", amount: "", tip_date: todaySG(), note: "" });
  const [saving, setSaving] = useState(false);
  const [tipError, setTipError] = useState<string | null>(null);
  const logTip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true); setTipError(null);
    try {
      const res = await fetch("/api/admin/tips", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, amount: Number(form.amount), currency: "SGD" }) });
      const data = (await res.json().catch(() => ({}))) as { tip?: Tip; error?: string };
      if (res.status === 404) { router.refresh(); return; } // passcode session expired
      if (!res.ok || !data.tip) { setTipError(data.error || "Couldn't save the tip."); return; }
      setTips((t) => [{ ...data.tip!, amount: Number(data.tip!.amount) }, ...t].sort((a, b) => b.tip_date.localeCompare(a.tip_date) || b.created_at.localeCompare(a.created_at)));
      setForm({ name: "", amount: "", tip_date: todaySG(), note: "" });
    } catch { setTipError("Couldn't reach the server."); }
    finally { setSaving(false); }
  };
  const deleteTip = async (t: Tip) => {
    if (!window.confirm(`Delete the ${money(t.amount, t.currency)} tip from ${t.name || "Anonymous"}?`)) return;
    const res = await fetch(`/api/admin/tips?id=${encodeURIComponent(t.id)}`, { method: "DELETE" }).catch(() => null);
    if (res?.status === 404) { router.refresh(); return; }
    if (res?.ok) setTips((all) => all.filter((x) => x.id !== t.id));
    else setTipError("Couldn't delete the tip.");
  };

  const lock = async () => { await fetch("/api/admin/lock", { method: "POST" }).catch(() => null); router.refresh(); };

  const th = (key: SortKey, label: string, cls = "") => {
    const active = sort.key === key;
    return (
      <th scope="col" className={"px-4 py-3 font-semibold " + cls} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
        <button type="button" onClick={() => clickHeader(key)} data-sort-key={key}
          className={"inline-flex items-center gap-1 hover:text-[#735fee] " + (active ? "text-[#735fee]" : "")}>
          {label}
          <span aria-hidden="true" className="text-[10px]">{active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
        </button>
      </th>
    );
  };

  return (
    <main className="min-h-screen bg-[#f8f6ff] text-slate-900" data-admin-dashboard>
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-6 sm:py-8">
        <header className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Admin dashboard</h1>
            <p className="text-sm text-slate-500">Worship+ · subscribers and PayNow tips</p>
          </div>
          <div className="flex items-center gap-2">
            <a href="/app" className="rounded-xl px-3 py-2 text-sm font-medium text-slate-600 hover:bg-white">Back to app</a>
            <button type="button" onClick={lock} className="rounded-xl border border-violet-200 bg-white px-3 py-2 text-sm font-semibold text-[#735fee] hover:bg-[#efe9fe]">Lock</button>
          </div>
        </header>

        {loadError && <p role="alert" className="mt-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">{loadError}</p>}

        {/* Tiles — 3 across */}
        <section className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4" aria-label="Summary">
          <Tile label="Total Subscribers" value={subscribers.length.toLocaleString("en-SG")} sub="All accounts"
            icon={<svg {...ic}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg>} />
          <Tile label="New Signups" value={newThisMonth.toLocaleString("en-SG")} sub="This month · last 12 months →"
            icon={<svg {...ic}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><line x1="19" y1="8" x2="19" y2="14" /><line x1="22" y1="11" x2="16" y2="11" /></svg>}>
            <Sparkline values={spark} />
          </Tile>
          <Tile label="PayNow Tips" value={sumByCurrency(tipsThisMonth)} sub={`This month · ${tipsThisMonth.length} tip${tipsThisMonth.length === 1 ? "" : "s"}`}
            icon={<svg {...ic}><path d="M10 2v2" /><path d="M14 2v2" /><path d="M6 2v2" /><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" /></svg>} />
        </section>

        {/* Lower: subscribers (2/3) | tips (1/3) */}
        <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
          <section className="md:col-span-2 rounded-3xl bg-white border border-violet-100 shadow-sm shadow-violet-900/5 overflow-hidden" aria-label="Subscribers" data-admin-subscribers>
            <div className="flex flex-wrap items-center gap-2 p-4 border-b border-violet-50">
              <h2 className="text-base font-bold mr-auto">Subscribers <span className="text-slate-400 font-medium">({rows.length}{q ? ` of ${subscribers.length}` : ""})</span></h2>
              <label className="relative">
                <span className="sr-only">Search subscribers</span>
                <svg {...ic} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
                <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or email" data-admin-search
                  className="w-56 max-w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm outline-none focus:border-[#735fee] focus:ring-2 focus:ring-[#735fee]/20" />
              </label>
              <div className="relative">
                <button type="button" onClick={() => setSortMenu((o) => !o)} aria-haspopup="menu" aria-expanded={sortMenu} data-admin-sort
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:border-[#735fee]">
                  <svg {...ic}><path d="M3 6h18" /><path d="M7 12h10" /><path d="M10 18h4" /></svg>Sort
                </button>
                {sortMenu && (
                  <div role="menu" className="absolute right-0 mt-1 z-10 w-44 rounded-xl border border-violet-100 bg-white p-1 shadow-lg">
                    {SORT_OPTIONS.map((o) => {
                      const on = sort.key === o.sort.key && sort.dir === o.sort.dir;
                      return (
                        <button key={o.label} type="button" role="menuitemradio" aria-checked={on} onClick={() => { setSort(o.sort); setSortMenu(false); }}
                          className={"w-full text-left rounded-lg px-3 py-2 text-sm hover:bg-[#f3f0ff] " + (on ? "text-[#735fee] font-semibold" : "text-slate-700")}>{o.label}</button>
                      );
                    })}
                  </div>
                )}
              </div>
              <button type="button" onClick={exportCsv} data-admin-export
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#735fee] px-3 py-2 text-sm font-semibold text-white hover:bg-[#6350ef]">
                <svg {...ic}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>Export CSV
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-[#faf8ff] text-left text-slate-500">
                  <tr>{th("sno", "S/No", "w-16")}{th("name", "Name")}{th("email", "Email")}{th("joined", "Joined")}{th("active", "Last active")}</tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <tr key={s.id} className="border-t border-slate-100 hover:bg-[#faf8ff]" data-admin-row>
                      <td className="px-4 py-3 text-slate-400 tabular-nums">{s.sno}</td>
                      <td className="px-4 py-3 font-medium text-slate-900">{s.full_name || <span className="text-slate-400">—</span>}</td>
                      <td className="px-4 py-3 text-slate-600 break-all">{s.email || "—"}</td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{fmtDate(s.created_at)}</td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap" title={s.last_seen_at ? new Date(s.last_seen_at).toLocaleString("en-SG", { timeZone: TZ }) : "Not seen since tracking began"}>
                        {relativeTime(s.last_seen_at, now)}
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-slate-400">{q ? "No subscribers match your search." : "No subscribers yet."}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-3xl bg-white border border-violet-100 shadow-sm shadow-violet-900/5 p-4" aria-label="PayNow tips" data-admin-tips>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-base font-bold">Log a tip</h2>
              <span className="text-xs text-slate-500">This month: <b className="text-slate-800" data-admin-month-total>{sumByCurrency(tipsThisMonth)}</b></span>
            </div>
            <form onSubmit={logTip} className="mt-3 space-y-2.5">
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Name (blank = Anonymous)" aria-label="Name" maxLength={120}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#735fee] focus:ring-2 focus:ring-[#735fee]/20" />
              <div className="flex gap-2">
                <label className="relative flex-1">
                  <span className="sr-only">Amount (SGD)</span>
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400">S$</span>
                  <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="0.00"
                    className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm outline-none focus:border-[#735fee] focus:ring-2 focus:ring-[#735fee]/20" />
                </label>
                <input type="date" required value={form.tip_date} onChange={(e) => setForm({ ...form, tip_date: e.target.value })} aria-label="Date"
                  className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#735fee] focus:ring-2 focus:ring-[#735fee]/20" />
              </div>
              <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Note (optional)" aria-label="Note" maxLength={500}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#735fee] focus:ring-2 focus:ring-[#735fee]/20" />
              {tipError && <p role="alert" className="text-sm text-red-600">{tipError}</p>}
              <button type="submit" disabled={saving || !form.amount}
                className="w-full rounded-xl bg-[#735fee] px-3 py-2.5 text-sm font-semibold text-white hover:bg-[#6350ef] disabled:opacity-50">{saving ? "Saving…" : "Log tip"}</button>
            </form>

            <h3 className="mt-5 text-sm font-bold text-slate-700">Tips <span className="text-slate-400 font-medium">({tips.length})</span></h3>
            <ul className="mt-2 divide-y divide-slate-100" data-admin-tip-list>
              {tips.map((t) => (
                <li key={t.id} className="py-2.5 flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-medium text-slate-900">{t.name || <span className="text-slate-500 italic">Anonymous</span>}</span>
                      <span className="shrink-0 text-sm font-semibold text-[#735fee] tabular-nums">{money(t.amount, t.currency)}</span>
                    </div>
                    <div className="text-xs text-slate-500">{fmtTipDate(t.tip_date)}{t.note ? ` · ${t.note}` : ""}</div>
                  </div>
                  <button type="button" onClick={() => deleteTip(t)} aria-label={`Delete tip from ${t.name || "Anonymous"}`}
                    className="shrink-0 w-7 h-7 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center">
                    <svg {...ic} width={14} height={14}><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /></svg>
                  </button>
                </li>
              ))}
              {tips.length === 0 && <li className="py-6 text-center text-sm text-slate-400">No tips logged yet.</li>}
            </ul>
          </section>
        </div>
      </div>
    </main>
  );
}
