import { useEffect, useState } from "react";

type Level = "A1A2" | "B1B2";
type Entry = { n: number; level: Level; listening?: string; reading?: string; pdf?: string };
type Config = {
  enabled: boolean;
  primaryChat: string;
  forwardChats: string[];
  time: string;
  days: Record<string, Level>;
  nextNumber: number;
  pageSize: number;
  pageStart: number;
  prevPageUrl: string;
  history: Entry[];
  siteUrl: string;
  maleVoiceId?: string | null;
  femaleVoiceId?: string | null;
  footerHtml: string;
};
type Run = {
  id: string;
  mode: "live" | "test";
  date_key: string;
  listening_test_id?: string | null;
  reading_test_id?: string | null;
  level: Level;
  number: number | null;
  status: string;
  primary_chat: string;
  forward_chats: string[];
  messages: any;
  error: string | null;
  created_at: string;
  sent_at: string | null;
};

const DAY_NAMES = ["Yakshanba", "Dushanba", "Seshanba", "Chorshanba", "Payshanba", "Juma", "Shanba"];
const STATUS: Record<string, string> = {
  preparing: "Tayyorlanmoqda",
  prepared: "Tayyor, vaqtini kutyapti",
  prepare_failed: "Tayyorlashda xato",
  sending: "Yuborilmoqda",
  sent: "Yuborildi",
  failed: "Yuborishda xato",
};

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "So‘rov bajarilmadi.");
  return data;
}

export default function WeeklyTestsPanel() {
  const [config, setConfig] = useState<Config | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [history, setHistory] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [testChat, setTestChat] = useState("@ARABICNEWSKANALI");
  const [testLevel, setTestLevel] = useState<Level>("A1A2");
  const [testForward, setTestForward] = useState(true);
  const [today, setToday] = useState("");
  const [aheadRunning, setAheadRunning] = useState(false);

  const load = async () => {
    const d = await api<{ config: Config; runs: Run[]; today: string; aheadRunning: boolean }>("/api/weekly-tests");
    setConfig(d.config);
    setRuns(d.runs);
    setToday(d.today);
    setAheadRunning(d.aheadRunning);
    setHistory(JSON.stringify(d.config.history, null, 1));
  };
  useEffect(() => {
    load().catch((e) => setMsg(e.message));
  }, []);
  useEffect(() => {
    if (!aheadRunning && !runs.some((r) => ["preparing", "sending"].includes(r.status))) return;
    const t = setInterval(() => load().catch(() => undefined), 8000);
    return () => clearInterval(t);
  }, [runs, aheadRunning]);

  if (!config) return <section className="media-panel">{msg || "Haftalik testlar yuklanmoqda…"}</section>;
  const set = (patch: Partial<Config>) => setConfig({ ...config, ...patch });

  const save = async () => {
    setBusy(true);
    setMsg("");
    try {
      const parsed = JSON.parse(history);
      const d = await api<{ config: Config }>("/api/weekly-tests/config", "PUT", { ...config, history: parsed });
      setConfig(d.config);
      setMsg("Saqlandi.");
    } catch (e: any) {
      setMsg(e instanceof SyntaxError ? "Mundarija ro‘yxati JSON ko‘rinishida xato." : e.message);
    } finally {
      setBusy(false);
    }
  };
  const testRun = async () => {
    setBusy(true);
    setMsg("");
    try {
      await api("/api/weekly-tests/test-run", "POST", {
        level: testLevel,
        chat: testChat.trim(),
        forwardTo: testForward ? [testChat.trim()] : [],
      });
      setMsg("Sinov boshlandi: testlar 2–4 daqiqada tayyorlanib, kanalga chiqadi.");
      await load();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };
  const prepareAhead = async () => {
    setBusy(true);
    setMsg("");
    try {
      const d = await api<{ dates: Array<{ dateKey: string }> }>("/api/weekly-tests/prepare-ahead", "POST", { days: 30 });
      setMsg(`${d.dates.length} ta kun uchun testlar navbat bilan tayyorlanmoqda (har biri 2–3 daqiqa).`);
      await load();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };
  const retry = async (id: string) => {
    try {
      await api(`/api/weekly-tests/runs/${id}/retry`, "POST", {});
      await load();
    } catch (e: any) {
      setMsg(e.message);
    }
  };

  return (
    <section className="media-panel" style={{ marginBottom: 20 }}>
      <h2>Haftalik testlar — avtomatik yuborish</h2>
      <p className="media-subtle">
        Belgilangan kunlarda tinglash va o‘qish testlari, PDF va mundarija e’loni avval asosiy kanalga chiqadi, so‘ng
        boshqa kanallarga forward qilinadi. Testlar yuborishdan 25 daqiqa oldin tayyorlanadi.
      </p>
      {msg && <div className="media-alert">{msg}</div>}

      <label className="media-check" style={{ margin: "12px 0" }}>
        <input type="checkbox" checked={config.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>
          <b>Avtomatik yuborish yoqilgan</b>
        </span>
      </label>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="media-field">
          <span>Asosiy kanal</span>
          <input className="media-input" value={config.primaryChat} onChange={(e) => set({ primaryChat: e.target.value })} />
        </label>
        <label className="media-field">
          <span>Forward qilinadigan kanallar (vergul bilan)</span>
          <input
            className="media-input"
            value={config.forwardChats.join(", ")}
            onChange={(e) => set({ forwardChats: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
          />
        </label>
        <label className="media-field">
          <span>Yuborish vaqti (Toshkent)</span>
          <input className="media-input" type="time" value={config.time} onChange={(e) => set({ time: e.target.value })} />
        </label>
        <label className="media-field">
          <span>Keyingi test raqami</span>
          <input
            className="media-input"
            type="number"
            value={config.nextNumber}
            onChange={(e) => set({ nextNumber: Number(e.target.value) })}
          />
        </label>
      </div>

      <div style={{ margin: "12px 0" }}>
        <span className="media-subtle">Kunlar va darajalar</span>
        <div className="flex flex-wrap gap-2" style={{ marginTop: 6 }}>
          {DAY_NAMES.map((name, i) => {
            const v = config.days[String(i)] || "";
            return (
              <label key={i} className="media-field" style={{ minWidth: 120 }}>
                <span>{name}</span>
                <select
                  className="media-input"
                  value={v}
                  onChange={(e) => {
                    const days = { ...config.days };
                    if (e.target.value) days[String(i)] = e.target.value as Level;
                    else delete days[String(i)];
                    set({ days });
                  }}
                >
                  <option value="">—</option>
                  <option value="A1A2">A1/A2</option>
                  <option value="B1B2">B1/B2</option>
                </select>
              </label>
            );
          })}
        </div>
      </div>

      <details style={{ margin: "12px 0" }}>
        <summary>Mundarija sozlamalari</summary>
        <div className="grid gap-3 md:grid-cols-2" style={{ marginTop: 10 }}>
          <label className="media-field">
            <span>Joriy sahifa qaysi raqamdan boshlanadi</span>
            <input className="media-input" type="number" value={config.pageStart} onChange={(e) => set({ pageStart: Number(e.target.value) })} />
          </label>
          <label className="media-field">
            <span>Bir sahifada nechta test</span>
            <input className="media-input" type="number" value={config.pageSize} onChange={(e) => set({ pageSize: Number(e.target.value) })} />
          </label>
          <label className="media-field">
            <span>Oldingi sahifa havolasi (1–{config.pageStart - 1})</span>
            <input className="media-input" value={config.prevPageUrl} onChange={(e) => set({ prevPageUrl: e.target.value })} />
          </label>
          <label className="media-field">
            <span>Sayt manzili</span>
            <input className="media-input" value={config.siteUrl} onChange={(e) => set({ siteUrl: e.target.value })} />
          </label>
        </div>
        <label className="media-field" style={{ marginTop: 10 }}>
          <span>Joriy sahifadagi testlar (n, level, listening, reading, pdf)</span>
          <textarea className="media-input" rows={8} style={{ fontFamily: "monospace", fontSize: 12 }} value={history} onChange={(e) => setHistory(e.target.value)} />
        </label>
        <label className="media-field" style={{ marginTop: 10 }}>
          <span>E’lon pastidagi doimiy matn (HTML)</span>
          <textarea className="media-input" rows={10} value={config.footerHtml} onChange={(e) => set({ footerHtml: e.target.value })} />
        </label>
      </details>

      <div className="media-actions">
        <button className="media-btn" disabled={busy} onClick={() => void save()}>
          Saqlash
        </button>
      </div>

      <h2 style={{ marginTop: 24 }}>Sinov yuborish</h2>
      <p className="media-subtle">Yangi test tuziladi va ko‘rsatilgan kanalga hozir yuboriladi. Raqam oshmaydi, mundarija o‘zgarmaydi.</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="media-field">
          <span>Kanal</span>
          <input className="media-input" value={testChat} onChange={(e) => setTestChat(e.target.value)} />
        </label>
        <label className="media-field">
          <span>Daraja</span>
          <select className="media-input" value={testLevel} onChange={(e) => setTestLevel(e.target.value as Level)}>
            <option value="A1A2">A1/A2</option>
            <option value="B1B2">B1/B2</option>
          </select>
        </label>
        <label className="media-check">
          <input type="checkbox" checked={testForward} onChange={(e) => setTestForward(e.target.checked)} />
          <span>Forwardni ham sinash (shu kanalga)</span>
        </label>
        <button className="media-btn secondary" disabled={busy} onClick={() => void testRun()}>
          Sinovni boshlash
        </button>
      </div>

      <h2 style={{ marginTop: 24 }}>Oldindan tayyorlash</h2>
      <p className="media-subtle">
        Keyingi 30 kundagi barcha test kunlari uchun testlar hozir tuziladi va o‘z kunida, belgilangan soatda avtomatik chiqadi.
        Saytdagi ro‘yxatda ular faqat o‘z kunidan boshlab ko‘rinadi.
      </p>
      <div className="media-actions">
        <button className="media-btn secondary" disabled={busy || aheadRunning} onClick={() => void prepareAhead()}>
          {aheadRunning ? "Tayyorlanmoqda…" : "1 oylik testlarni tayyorlash"}
        </button>
      </div>

      <h2 style={{ marginTop: 24 }}>Rejadagi va so‘nggi yuborishlar</h2>
      {!runs.length && <p className="media-subtle">Hali yuborish bo‘lmagan.</p>}
      {runs.map((r) => (
        <div key={r.id} className="media-list-item" style={{ display: "block", padding: "10px 0", borderBottom: "1px solid #e5e7eb" }}>
          <div className="flex flex-wrap items-center gap-2">
            <b>{r.mode === "test" ? "Sinov" : "Kanal"}</b>
            <span>
              {r.date_key} · {r.level === "A1A2" ? "A1/A2" : "B1/B2"} · TEST {r.number ?? "—"} · {r.primary_chat}
            </span>
            <span className={"media-chip " + (r.status === "sent" ? "published" : r.status.includes("fail") ? "failed" : "scheduled")}>
              {STATUS[r.status] || r.status}
            </span>
            {(r.status === "prepare_failed" || (r.status === "prepared" && !(r.mode === "live" && r.date_key > today))) && (
              <button className="media-btn small secondary" onClick={() => void retry(r.id)}>
                {r.status === "prepared" ? "Hozir yuborish" : "Qayta urinish"}
              </button>
            )}
          </div>
          {r.status === "prepared" && r.listening_test_id && (
            <div className="media-subtle flex flex-wrap gap-3">
              <a href={`${config.siteUrl}/testlar/mini/${r.listening_test_id}`} target="_blank" rel="noreferrer">Tinglashni ko‘rish</a>
              <a href={`${config.siteUrl}/testlar/mini/${r.reading_test_id}`} target="_blank" rel="noreferrer">O‘qishni ko‘rish</a>
            </div>
          )}
          {r.error && <div className="media-subtle" style={{ color: "#b91c1c" }}>{r.error}</div>}
          {r.messages?.urls && (
            <div className="media-subtle flex flex-wrap gap-3">
              <a href={r.messages.urls.listening} target="_blank" rel="noreferrer">Tinglash</a>
              <a href={r.messages.urls.reading} target="_blank" rel="noreferrer">O‘qish</a>
              <a href={r.messages.urls.pdf} target="_blank" rel="noreferrer">PDF</a>
              <a href={r.messages.urls.announcement} target="_blank" rel="noreferrer">Mundarija</a>
              {Object.entries(r.messages.forwards || {}).map(([chat, f]: any) => (
                <span key={chat}>
                  → {chat}: {f.ok ? "forward ✓" : "forward xato: " + f.error}
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
