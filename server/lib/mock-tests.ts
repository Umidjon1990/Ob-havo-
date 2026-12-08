// Mock testlar (Milliy sertifikat, CEFR): Seshanba va Shanba kunlari, soat 20:00.
// Testlar arabictest'da tayyorlanadi (online havola, imtihon audiosi, PDF); bu modul ularni Telegram postiga aylantiradi:
// muqova + izoh + tugmalar → imtihon audiosi → PDF → mock testlar mundarijasi, so'ng boshqa kanallarga forward.
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { pool } from "../db";
import { requireAdmin } from "../modules/media/security";
import { tg, messageUrl, getWeeklyConfig } from "./weekly-tests";
import { renderMockCover } from "./mock-cover";

export interface MockEntry { n: number; listening?: string; reading?: string; pdf?: string; post?: string }
export interface MockConfig {
  enabled: boolean;
  primaryChat: string;
  forwardChats: string[];
  arabictestUrl: string;
  allTestsUrl: string;
  history: MockEntry[];
}

const AT = "https://arabictestuz.up.railway.app";
export const DEFAULT_MOCK_CONFIG: MockConfig = {
  enabled: true,
  primaryChat: "@www_arabictest_uz",
  forwardChats: ["@zamonaviymedia"],
  arabictestUrl: AT,
  allTestsUrl: "https://www.zamonaviytalim.uz/testlar",
  history: [
    { n: 1, listening: `${AT}/listening-test/1a821ff2-44b3-489c-98e3-b19cf92166f0`, reading: `${AT}/reading-test/c5033073-0119-4e8b-8a8b-75c8b638643d` },
    { n: 2, listening: `${AT}/listening-test/51fae4d8-5193-45ac-9145-d7a43df23a77` },
  ],
};

const chatSchema = z.string().trim().regex(/^(@[A-Za-z0-9_]{4,64}|-?\d{5,20})$/, "Kanal @username yoki ID bo‘lishi kerak");
const urlSchema = z.string().trim().url().refine((u) => u.startsWith("https://"), "https havola kerak");
const configSchema = z.object({
  enabled: z.boolean(),
  primaryChat: chatSchema,
  forwardChats: z.array(chatSchema).max(5),
  arabictestUrl: urlSchema,
  allTestsUrl: urlSchema,
  history: z.array(z.object({ n: z.number().int().min(1), listening: urlSchema.optional(), reading: urlSchema.optional(), pdf: urlSchema.optional(), post: urlSchema.optional() })).max(200),
});
const idSchema = z.string().uuid();

export async function ensureMockTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mock_test_settings (id INTEGER PRIMARY KEY CHECK (id=1), config JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS mock_test_runs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      mode TEXT NOT NULL,
      number INTEGER NOT NULL,
      scheduled_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled',
      primary_chat TEXT NOT NULL,
      forward_chats JSONB NOT NULL DEFAULT '[]',
      data JSONB NOT NULL,
      messages JSONB NOT NULL DEFAULT '{}',
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      sent_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS mock_test_runs_live_number ON mock_test_runs(number) WHERE mode='live' AND status<>'cancelled';
  `);
}

export async function getMockConfig(): Promise<MockConfig> {
  const row = (await pool.query("SELECT config FROM mock_test_settings WHERE id=1")).rows[0];
  return { ...DEFAULT_MOCK_CONFIG, ...(row?.config || {}) };
}
async function saveMockConfig(config: MockConfig) {
  await pool.query(
    "INSERT INTO mock_test_settings(id,config,updated_at) VALUES (1,$1,now()) ON CONFLICT (id) DO UPDATE SET config=$1, updated_at=now()",
    [JSON.stringify(config)],
  );
}

// ─── Matnlar ───────────────────────────────────────────────────────────────────

const keycap = (n: number) => String(n).split("").map((d) => d + "⃣").join("");
const WEEKDAYS = ["yakshanba", "dushanba", "seshanba", "chorshanba", "payshanba", "juma", "shanba"];
const MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"];
export function tashkentDateText(at: Date, withTime = true) {
  const t = new Date(at.getTime() + 5 * 3600_000);
  const hm = `${String(t.getUTCHours()).padStart(2, "0")}:${String(t.getUTCMinutes()).padStart(2, "0")}`;
  return `${t.getUTCDate()}-${MONTHS[t.getUTCMonth()]}, ${WEEKDAYS[t.getUTCDay()]}${withTime ? ` · ${hm}` : ""}`;
}

export function mockCaption(n: number, dateText: string, test = false) {
  return `🎓 <b>${test ? "SINOV · " : ""}MOCK TEST № ${n}</b> | Milliy sertifikat (CEFR)
📅 ${dateText}

🎧 <b>Tinglash</b> — 6 qism, 35 savol (~30 daqiqa)
📕 <b>O‘qish</b> — 5 qism, 35 savol (60 daqiqa)

📊 <b>Baholash (35 ball):</b>
C1: 29–35 · B2: 21–28 · B1: 15–20 · A2: 10–14 · A1: 0–9

✅ Online ishlasangiz, natija va namunaviy sertifikat darhol chiqadi.
🖨 PDF’ni chop etib, quyidagi imtihon audiosi bilan ham yechishingiz mumkin.

#mock_test #milliy_sertifikat #arab_tili`;
}

export function mockContents(entries: MockEntry[], footerHtml: string, test = false) {
  const lines = [...entries].sort((a, b) => a.n - b.n).map((e) => {
    const parts = [
      e.listening && `<a href="${e.listening}">🎧 Tinglash</a>`,
      e.reading && `<a href="${e.reading}">📕 O‘qish</a>`,
      e.pdf && `<a href="${e.pdf}">⬇️ PDF</a>`,
    ].filter(Boolean);
    const title = e.post ? `<a href="${e.post}"><b>Mock ${e.n}</b></a>` : `<b>Mock ${e.n}</b>`;
    return `${keycap(e.n)} ${title} — ${parts.join(" · ")}`;
  });
  return `📚 <b>${test ? "SINOV · " : ""}MOCK TESTLAR — MUNDARIJA</b>
<i>Milliy sertifikat (CEFR) · Tinglash + O‘qish, to‘liq imtihon formatida</i>

${lines.join("\n")}

${footerHtml}`.slice(0, 4000);
}

// ─── Yuborish ──────────────────────────────────────────────────────────────────

async function fetchBuffer(url: string, max = 45 * 1024 * 1024): Promise<Buffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Fayl olinmadi (${r.status}): ${new URL(url).pathname}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (!b.length || b.length > max) throw new Error("Fayl hajmi noto‘g‘ri");
  return b;
}

async function examAudioUrl(base: string, listeningId: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`${base}/api/tests/${listeningId}/exam-audio`);
    const d: any = await r.json().catch(() => ({}));
    if (r.ok && d.status === "ready" && d.url) return base + d.url;
    if (!r.ok && r.status !== 503) throw new Error(`Imtihon audiosi olinmadi (${r.status})`);
    await new Promise((s) => setTimeout(s, 15000));
  }
  throw new Error("Imtihon audiosi 10 daqiqada tayyor bo‘lmadi");
}

const busy = new Set<string>();

export async function deliverMockRun(runId: string) {
  if (busy.has(runId)) return;
  busy.add(runId);
  try {
    const run = (await pool.query(
      "UPDATE mock_test_runs SET status='sending' WHERE id=$1 AND status IN ('scheduled','failed_before_send') RETURNING *",
      [runId],
    )).rows[0];
    if (!run) return;
    const config = await getMockConfig();
    const weekly = await getWeeklyConfig().catch(() => null);
    const footer = weekly?.footerHtml || "";
    const live = run.mode === "live";
    const n: number = run.number;
    const chat = run.primary_chat as string;
    const base = config.arabictestUrl.replace(/\/$/, "");
    const d = run.data as { listeningId: string; readingId: string; pdfPath: string };
    const lUrl = `${base}/listening-test/${d.listeningId}`;
    const rUrl = `${base}/reading-test/${d.readingId}`;
    const pdfUrl = base + d.pdfPath;
    const msgs: any = { all: [] as number[] };
    const save = () => pool.query("UPDATE mock_test_runs SET messages=$2 WHERE id=$1", [runId, JSON.stringify(msgs)]);
    let sentAny = false;
    try {
      // Hamma fayllarni oldindan tayyorlaymiz — yarim yo'lda to'xtab qolmaslik uchun.
      const [cover, audio, pdf] = await Promise.all([
        renderMockCover({ number: n, dateText: tashkentDateText(new Date(run.scheduled_at)) }),
        examAudioUrl(base, d.listeningId).then((u) => fetchBuffer(u)),
        fetchBuffer(pdfUrl),
      ]);
      if (pdf.subarray(0, 5).toString() !== "%PDF-") throw new Error("PDF fayl emas");

      // 1. Muqova + izoh + tugmalar
      const keyboard = (extra: any[][] = []) => ({
        inline_keyboard: [
          [{ text: "🎧 Tinglash — online", url: lUrl }, { text: "📕 O‘qish — online", url: rUrl }],
          ...extra,
        ],
      });
      const photoForm = new FormData();
      photoForm.set("chat_id", chat);
      photoForm.set("caption", mockCaption(n, tashkentDateText(new Date(run.scheduled_at), false), !live));
      photoForm.set("parse_mode", "HTML");
      photoForm.set("reply_markup", JSON.stringify(keyboard([[{ text: "⬇️ PDF (chop etish uchun)", url: pdfUrl }]])));
      photoForm.set("photo", new Blob([cover], { type: "image/jpeg" }), `mock-${n}.jpg`);
      const photo = await tg("sendPhoto", photoForm);
      sentAny = true;
      msgs.chat = photo.chat;
      msgs.cover = photo.message_id;
      msgs.all.push(photo.message_id);
      await save();

      // 2. Imtihon audiosi
      const audioForm = new FormData();
      audioForm.set("chat_id", chat);
      audioForm.set("title", `Mock ${n} — Tinglash (imtihon audiosi)`);
      audioForm.set("performer", "Zamonaviy Ta’lim");
      audioForm.set("caption", `🎧 <b>MOCK TEST № ${n} · Tinglash audiosi</b>\nDavlat imtihoni tartibida: ko‘rsatmalar, savollarni o‘qish vaqti, har bir audio 2 marta.\n\n#mock_test #tinglash`);
      audioForm.set("parse_mode", "HTML");
      audioForm.set("reply_markup", JSON.stringify({ inline_keyboard: [[{ text: "🎧 Online ishlash", url: lUrl }]] }));
      audioForm.set("audio", new Blob([audio], { type: "audio/mpeg" }), `Mock ${n} - Tinglash.mp3`);
      const aMsg = await tg("sendAudio", audioForm);
      msgs.audio = aMsg.message_id;
      msgs.all.push(aMsg.message_id);
      await save();

      // 3. PDF
      const pdfForm = new FormData();
      pdfForm.set("chat_id", chat);
      pdfForm.set("caption", `📄 <b>MOCK TEST № ${n} · PDF</b>\nTinglash + O‘qish (70 savol). Chop etib ishlang, audio yuqorida.\n\n#mock_test #pdf`);
      pdfForm.set("parse_mode", "HTML");
      pdfForm.set("document", new Blob([pdf], { type: "application/pdf" }), `Mock test ${n} - Zamonaviy Talim.pdf`);
      const pMsg = await tg("sendDocument", pdfForm);
      msgs.pdf = pMsg.message_id;
      msgs.all.push(pMsg.message_id);
      await save();

      const urls = { post: messageUrl(msgs.chat, msgs.cover), audio: messageUrl(msgs.chat, msgs.audio), pdf: messageUrl(msgs.chat, msgs.pdf) };

      // 4. Mundarija
      const entries = config.history.filter((e) => e.n !== n);
      entries.push({ n, listening: lUrl, reading: rUrl, pdf: urls.pdf, post: urls.post });
      const ann = await tg("sendMessage", {
        chat_id: chat,
        text: mockContents(entries, footer, !live),
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: "🎧 Tinglash", url: lUrl }, { text: "📕 O‘qish", url: rUrl }], [{ text: "🌐 Barcha testlar", url: config.allTestsUrl }]] },
      });
      msgs.contents = ann.message_id;
      msgs.all.push(ann.message_id);
      msgs.urls = { ...urls, contents: messageUrl(msgs.chat, ann.message_id), listening: lUrl, reading: rUrl };
      await save();

      // 5. Muqova tugmalariga audio, PDF va mundarija havolalari
      await tg("editMessageReplyMarkup", {
        chat_id: chat,
        message_id: msgs.cover,
        reply_markup: keyboard([[{ text: "🎵 Audio", url: urls.audio }, { text: "⬇️ PDF", url: urls.pdf }], [{ text: "📚 Mundarija", url: msgs.urls.contents }]]),
      });

      // 6. Forward
      msgs.forwards = {};
      for (const target of run.forward_chats as string[]) {
        try {
          await new Promise((s) => setTimeout(s, 2000));
          const res = await tg("forwardMessages", { chat_id: target, from_chat_id: chat, message_ids: [...msgs.all].sort((a, b) => a - b) });
          msgs.forwards[target] = { ok: true, ids: (res || []).map((x: any) => x.message_id) };
        } catch (e: any) {
          msgs.forwards[target] = { ok: false, error: String(e?.message || e).slice(0, 300) };
        }
        await save();
      }

      await pool.query("UPDATE mock_test_runs SET status='sent', sent_at=now(), error=NULL WHERE id=$1", [runId]);
      if (live) {
        const fresh = await getMockConfig();
        await saveMockConfig({ ...fresh, history: [...fresh.history.filter((e) => e.n !== n), { n, listening: lUrl, reading: rUrl, pdf: urls.pdf, post: urls.post }].sort((a, b) => a.n - b.n) });
      }
      console.log(`✓ Mock ${n} (${run.mode}) yuborildi: ${chat}`);
    } catch (error: any) {
      // Hech narsa chiqmagan bo'lsa — keyingi daqiqada qayta urinadi; yarim chiqqan postni takrorlamaymiz.
      const status = sentAny ? "failed" : "failed_before_send";
      await pool.query("UPDATE mock_test_runs SET status=$3, error=$2 WHERE id=$1", [runId, String(error?.message || error).slice(0, 500), status]);
      await save().catch(() => undefined);
      console.error("✗ Mock yuborilmadi:", error?.message || error);
    }
  } finally {
    busy.delete(runId);
  }
}

async function mockTick() {
  const config = await getMockConfig();
  if (!config.enabled) return;
  const due = (await pool.query(
    "SELECT id FROM mock_test_runs WHERE mode='live' AND status IN ('scheduled','failed_before_send') AND scheduled_at<=now() AND scheduled_at>now()-interval '6 hours' ORDER BY scheduled_at LIMIT 1",
  )).rows[0];
  if (due) void deliverMockRun(due.id);
}

export function startMockScheduler() {
  void ensureMockTables().then(() => {
    setInterval(() => mockTick().catch((e) => console.error("Mock tick:", e?.message || e)), 60000);
  });
}

// ─── Admin API ─────────────────────────────────────────────────────────────────

const runSchema = z.object({
  mode: z.enum(["live", "test"]),
  number: z.number().int().min(1).max(9999),
  listeningId: idSchema,
  readingId: idSchema,
  pdfPath: z.string().regex(/^\/pdf-files\/pdf-[0-9a-f]{32}\.pdf$/),
  scheduledAt: z.string().datetime().optional(),
  chat: chatSchema.optional(),
  forwardTo: z.array(chatSchema).max(3).optional(),
});

export function registerMockRoutes(app: Express) {
  const ready = ensureMockTables();
  const route = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
    try {
      await ready;
      await fn(req, res);
    } catch (error: any) {
      if (error instanceof z.ZodError) return void res.status(400).json({ error: error.issues.map((i) => i.message).join("; ") });
      if (error?.code === "23505") return void res.status(409).json({ error: "Bu raqamli mock allaqachon rejada bor" });
      res.status(500).json({ error: String(error?.message || "Xatolik") });
    }
  };
  app.get("/api/mock-tests", requireAdmin, route(async (_req, res) => {
    const config = await getMockConfig();
    const runs = (await pool.query("SELECT id,mode,number,scheduled_at,status,primary_chat,forward_chats,data,messages,error,created_at,sent_at FROM mock_test_runs ORDER BY scheduled_at DESC LIMIT 60")).rows;
    res.json({ config, runs });
  }));
  app.put("/api/mock-tests/config", requireAdmin, route(async (req, res) => {
    const config = configSchema.parse(req.body) as MockConfig;
    await saveMockConfig(config);
    res.json({ config });
  }));
  app.post("/api/mock-tests/runs", requireAdmin, route(async (req, res) => {
    const b = runSchema.parse(req.body);
    const config = await getMockConfig();
    const live = b.mode === "live";
    if (live && !b.scheduledAt) return void res.status(400).json({ error: "Kanal uchun vaqt (scheduledAt) kerak" });
    const at = live ? new Date(b.scheduledAt!) : new Date();
    if (live && at.getTime() < Date.now() - 60000) return void res.status(400).json({ error: "Vaqt o‘tib ketgan" });
    const run = (await pool.query(
      "INSERT INTO mock_test_runs(mode,number,scheduled_at,primary_chat,forward_chats,data) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [b.mode, b.number, at.toISOString(), live ? config.primaryChat : b.chat || "@ARABICNEWSKANALI",
        JSON.stringify(live ? config.forwardChats : b.forwardTo || []),
        JSON.stringify({ listeningId: b.listeningId, readingId: b.readingId, pdfPath: b.pdfPath })],
    )).rows[0];
    if (!live) void deliverMockRun(run.id);
    res.json({ id: run.id });
  }));
  app.post("/api/mock-tests/runs/:id/cancel", requireAdmin, route(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const r = await pool.query("UPDATE mock_test_runs SET status='cancelled' WHERE id=$1 AND status IN ('scheduled','failed_before_send') RETURNING id", [id]);
    if (!r.rowCount) return void res.status(409).json({ error: "Faqat hali yuborilmagan postni bekor qilish mumkin" });
    res.json({ ok: true });
  }));
}
