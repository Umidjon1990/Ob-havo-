// Mock testlar (Milliy sertifikat, CEFR): Seshanba va Shanba kunlari, soat 11:00 (So'z farqlaridan 1 soat keyin).
// Testlar arabictest'da tayyorlanadi (online havola, imtihon audiosi, PDF); bu modul ularni Telegram postiga aylantiradi:
// muqova + izoh + tugmalar → imtihon audiosi → PDF → mock testlar mundarijasi, so'ng boshqa kanallarga forward.
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { pool } from "../db";
import { requireAdmin } from "../modules/media/security";
import { tg, messageUrl } from "./weekly-tests";
import { renderMockCover } from "./mock-cover";

export interface MockEntry { n: number; listening?: string; reading?: string; pdf?: string; post?: string; chats?: Record<string, { pdf: string; post: string }> }
export interface MockConfig {
  enabled: boolean;
  primaryChat: string;
  forwardChats: string[];
  arabictestUrl: string;
  allTestsUrl: string;
  pageSize: number;
  pageStart: number;
  prevPageUrl: string;
  history: MockEntry[];
}

const AT = "https://arabictestuz.up.railway.app";
export const DEFAULT_MOCK_CONFIG: MockConfig = {
  enabled: true,
  primaryChat: "@www_arabictest_uz",
  forwardChats: ["@zamonaviymedia"],
  arabictestUrl: AT,
  allTestsUrl: "https://www.zamonaviytalim.uz/testlar/milliy",
  pageSize: 15,
  pageStart: 1,
  prevPageUrl: "",
  history: [
    { n: 1, listening: `${AT}/listening-test/1a821ff2-44b3-489c-98e3-b19cf92166f0`, reading: `${AT}/reading-test/c5033073-0119-4e8b-8a8b-75c8b638643d`,
      pdf: `${AT}/pdf/1a821ff2-44b3-489c-98e3-b19cf92166f0,c5033073-0119-4e8b-8a8b-75c8b638643d?nomi=CEFR%20Mock%201` },
    { n: 2, listening: `${AT}/listening-test/51fae4d8-5193-45ac-9145-d7a43df23a77`, reading: `${AT}/reading-test/ed431354-af61-41bf-9178-220532c7ed1a`,
      pdf: `${AT}/pdf/51fae4d8-5193-45ac-9145-d7a43df23a77,ed431354-af61-41bf-9178-220532c7ed1a?nomi=CEFR%20Mock%202` },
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
  pageSize: z.number().int().min(3).max(30),
  pageStart: z.number().int().min(1),
  prevPageUrl: z.union([urlSchema, z.literal("")]),
  history: z.array(z.object({ n: z.number().int().min(1), listening: urlSchema.optional(), reading: urlSchema.optional(), pdf: urlSchema.optional(), post: urlSchema.optional(),
    chats: z.record(z.object({ pdf: urlSchema, post: urlSchema })).optional() })).max(200),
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
    CREATE TABLE IF NOT EXISTS mock_test_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  // Mock vaqti 20:00 dan 11:00 ga (So'z farqlari 10:00 dan 1 soat keyin): rejadagi, hali chiqmagan 20:00 lik mocklar ko'chiriladi.
  // Faqat 20:00 dagilarga tegadi — har ishga tushishda takrorlansa ham xavfsiz; xato bo'lsa server yiqilmaydi, sababi logga yoziladi.
  try {
    const moved = await pool.query(
      `UPDATE mock_test_runs SET scheduled_at = scheduled_at - interval '9 hours'
        WHERE mode='live' AND status='scheduled' AND scheduled_at > now()
          AND extract(hour FROM (scheduled_at AT TIME ZONE 'Asia/Tashkent')) = 20
        RETURNING number, scheduled_at`,
    );
    const left = await pool.query(
      "SELECT number, scheduled_at FROM mock_test_runs WHERE mode='live' AND status='scheduled' AND scheduled_at > now() ORDER BY scheduled_at",
    );
    console.log(
      `[mock-time] ko'chirildi: ${moved.rows.map((r: any) => "№" + r.number).join(", ") || "yo'q"}; rejada: ${left.rows.map((r: any) => `№${r.number} ${new Date(r.scheduled_at).toISOString()}`).join(", ") || "yo'q"}`,
    );
  } catch (e: any) {
    console.error("[mock-time] xato:", e?.message || e);
  }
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

const visibleLength = (html: string) =>
  html.replace(/<[^>]+>/g, "").replace(/&lt;|&gt;|&amp;|&quot;|&#39;/g, "x").length;

/** Rasmli post izohi: test haqida ma'lumot + ichki mundarija (har bir mock o'z PDF postiga olib boradi). */
export function mockPostCaption(opts: { n: number; dateText: string; entries: MockEntry[]; prevPageUrl?: string; test?: boolean }) {
  const { n, dateText, entries, prevPageUrl, test } = opts;
  const head = `🎓 <b>${test ? "SINOV · " : ""}MOCK TEST № ${n}</b> | Milliy sertifikat (CEFR)
📅 ${dateText}

🎧 <b>Tinglash</b> — 6 qism, 35 savol (~30 daqiqa)
📕 <b>O‘qish</b> — 5 qism, 35 savol (60 daqiqa)
📊 <b>Baholash:</b> C1 29–35 · B2 21–28 · B1 15–20 · A2 10–14 · A1 0–9

✅ Online ishlasangiz, natija va namunaviy sertifikat darhol chiqadi.
🖨 PDF’da ishlasangiz: audio — PDF ichidagi QR orqali, javoblarni esa «✅ Tekshirish» tugmasi orqali tekshirasiz (to‘liq yoki qism bo‘yicha).`;
  const list = [...entries].sort((a, b) => a.n - b.n).map((e) => {
    const name = e.n === n ? `<b>Mock test № ${e.n}</b>` : `Mock test № ${e.n}`;
    return `${keycap(e.n)} ${e.pdf ? `<a href="${e.pdf}">${name}</a>` : name}${e.n === n ? " 🆕" : ""}`;
  });
  const prev = prevPageUrl ? `\n⬅️ <a href="${prevPageUrl}">Oldingi mock testlar</a>` : "";
  const contents = `📚 <b>MUNDARIJA</b> <i>(PDF shakliga o‘tish)</i>\n${list.join("\n")}${prev}`;
  const tags = `#mock_test #milliy_sertifikat #arab_tili`;
  const footer = `📱 @www_arabictest_uz · 🌐 <a href="https://www.zamonaviytalim.uz/testlar">zamonaviytalim.uz/testlar</a>`;
  let text = `${head}\n\n${contents}\n\n${footer}\n${tags}`;
  if (visibleLength(text) > 1024) text = `${head}\n\n${contents}\n\n${tags}`;
  return text;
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

const isTme = (u?: string) => !!u && /^https:\/\/t\.me\//.test(u);
/** Shu kanal uchun mundarija: faqat shu kanalga chiqqan mocklar, har biri shu kanaldagi PDF postiga. */
function entriesFor(history: MockEntry[], chat: string, primary: string, n: number, pageStart: number) {
  return history
    .filter((e) => e.n !== n && e.n >= pageStart)
    .map((e) => ({ n: e.n, pdf: e.chats?.[chat]?.pdf || (chat === primary ? e.pdf : undefined) }))
    .filter((e) => isTme(e.pdf));
}

export function mockKeyboard(lUrl: string, rUrl: string, pdfUrl: string, checkUrl: string, contentsUrl: string) {
  return {
    inline_keyboard: [
      [{ text: "🎧 Tinglash", url: lUrl }, { text: "📕 O‘qish", url: rUrl }],
      [{ text: "📄 PDF", url: pdfUrl }, { text: "✅ Tekshirish", url: checkUrl }],
      [{ text: "📚 Mundarija", url: contentsUrl }],
    ],
  };
}

interface SendCtx { n: number; live: boolean; when: Date; cover: Buffer; pdf: Buffer; lUrl: string; rUrl: string; checkUrl: string; allUrl: string; history: MockEntry[]; primary: string; pageStart: number; prevPageUrl: string }
/** Bitta kanalga to'g'ridan-to'g'ri (forwardsiz): avval PDF, so'ng rasmli post. */
async function sendToChat(chat: string, c: SendCtx) {
  const pdfForm = new FormData();
  pdfForm.set("chat_id", chat);
  pdfForm.set("caption", `📄 <b>${c.live ? "" : "SINOV · "}MOCK TEST № ${c.n}</b> — o‘quvchilar uchun PDF\nTinglash + O‘qish, 70 savol. Audio va javoblarni tekshirish — PDF ichidagi QR kodlar orqali.\n\n#mock_test #pdf`);
  pdfForm.set("parse_mode", "HTML");
  pdfForm.set("document", new Blob([c.pdf], { type: "application/pdf" }), `Mock test ${c.n} - Zamonaviy Talim.pdf`);
  const pMsg = await tg("sendDocument", pdfForm);
  const pdfUrl = messageUrl(pMsg.chat, pMsg.message_id);
  const entries = [...entriesFor(c.history, chat, c.primary, c.n, c.pageStart), { n: c.n, pdf: pdfUrl }];
  const photoForm = new FormData();
  photoForm.set("chat_id", chat);
  photoForm.set("caption", mockPostCaption({ n: c.n, dateText: tashkentDateText(c.when, false), entries, prevPageUrl: chat === c.primary ? c.prevPageUrl : "", test: !c.live }));
  photoForm.set("parse_mode", "HTML");
  photoForm.set("reply_markup", JSON.stringify(mockKeyboard(c.lUrl, c.rUrl, pdfUrl, c.checkUrl, c.allUrl)));
  photoForm.set("photo", new Blob([c.cover], { type: "image/jpeg" }), `mock-${c.n}.jpg`);
  const photo = await tg("sendPhoto", photoForm);
  // «Mundarija» tugmasi shu postning o'ziga (izohidagi mundarijaga) olib boradi — havola yuborilgandan keyin ma'lum bo'ladi.
  await tg("editMessageReplyMarkup", { chat_id: chat, message_id: photo.message_id,
    reply_markup: mockKeyboard(c.lUrl, c.rUrl, pdfUrl, c.checkUrl, messageUrl(photo.chat, photo.message_id)) }).catch(() => undefined);
  return { chat: pMsg.chat, pdf: pMsg.message_id, cover: photo.message_id, ids: [pMsg.message_id, photo.message_id], urls: { pdf: pdfUrl, post: messageUrl(photo.chat, photo.message_id) } };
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
    const live = run.mode === "live";
    const n: number = run.number;
    // Jonli mocklar kanali sozlamadan olinadi (rejadagi postlar ham yangi kanalga ketadi).
    const chat = (live ? config.primaryChat : run.primary_chat) as string;
    const forwardChats = (live ? config.forwardChats : run.forward_chats) as string[];
    const base = config.arabictestUrl.replace(/\/$/, "");
    const d = run.data as { listeningId: string; readingId: string; pdfPath: string };
    const lUrl = `${base}/listening-test/${d.listeningId}`;
    const rUrl = `${base}/reading-test/${d.readingId}`;
    const pdfUrl = base + d.pdfPath;
    const checkUrl = `${base}/tekshirish/${d.listeningId},${d.readingId}`;
    const msgs: any = { all: [] as number[] };
    const save = () => pool.query("UPDATE mock_test_runs SET messages=$2 WHERE id=$1", [runId, JSON.stringify(msgs)]);
    let sentAny = false;
    try {
      // Hamma fayllarni oldindan tayyorlaymiz — yarim yo'lda to'xtab qolmaslik uchun.
      // Imtihon audiosi PDF dagi QR va online test uchun oldindan tayyor turishi kerak.
      await examAudioUrl(base, d.listeningId);
      const [cover, pdf] = await Promise.all([
        renderMockCover({ number: n, dateText: tashkentDateText(new Date(run.scheduled_at)) }),
        fetchBuffer(pdfUrl),
      ]);
      if (pdf.subarray(0, 5).toString() !== "%PDF-") throw new Error("PDF fayl emas");

      let pageStart = config.pageStart;
      let prevPageUrl = config.prevPageUrl;
      if (live && n >= pageStart + config.pageSize) {
        const last = [...config.history].filter((e) => e.post).sort((a, b) => b.n - a.n)[0];
        if (last?.post) prevPageUrl = last.post;
        pageStart = n;
      }
      const ctx: SendCtx = { n, live, when: new Date(run.scheduled_at), cover, pdf, lUrl, rUrl, checkUrl, allUrl: config.allTestsUrl, history: config.history, primary: chat, pageStart, prevPageUrl };
      // Har bir kanalga alohida (forward emas): avval asosiy kanal, so'ng qolganlari.
      msgs.chats = {};
      const first = await sendToChat(chat, ctx);
      sentAny = true;
      msgs.chats[chat] = first;
      msgs.chat = first.chat;
      msgs.pdf = first.pdf;
      msgs.cover = first.cover;
      msgs.all = first.ids;
      msgs.urls = { ...first.urls, listening: lUrl, reading: rUrl };
      await save();
      const urls = first.urls;
      for (const target of forwardChats) {
        try {
          await new Promise((s) => setTimeout(s, 1500));
          msgs.chats[target] = await sendToChat(target, ctx);
        } catch (e: any) {
          msgs.chats[target] = { error: String(e?.message || e).slice(0, 300) };
        }
        await save();
      }
      const chatLinks: Record<string, { pdf: string; post: string }> = {};
      for (const [k, v] of Object.entries<any>(msgs.chats)) if (v?.urls) chatLinks[k] = v.urls;

      await pool.query("UPDATE mock_test_runs SET status='sent', sent_at=now(), error=NULL WHERE id=$1", [runId]);
      if (live) {
        const fresh = await getMockConfig();
        await saveMockConfig({ ...fresh, pageStart, prevPageUrl, history: [...fresh.history.filter((e) => e.n !== n), { n, listening: lUrl, reading: rUrl, pdf: urls.pdf, post: urls.post, chats: chatLinks }].sort((a, b) => a.n - b.n) });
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
  void ensureMockTables()
    .catch((e) => console.error("Mock jadvallari:", e?.message || e))
    .then(() => {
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
  // Chiqqan postni tuzatish: asosiy kanaldagi izohni qayta tuzib tahrirlaydi; boshqa kanallardagi eski
  // xabarlarni (forward yoki to'g'ridan-to'g'ri) o'chirib, o'sha kanalga to'g'ridan-to'g'ri qayta yuboradi.
  app.post("/api/mock-tests/runs/:id/refresh", requireAdmin, route(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const run = (await pool.query("SELECT * FROM mock_test_runs WHERE id=$1 AND status='sent'", [id])).rows[0];
    if (!run) return void res.status(404).json({ error: "Yuborilgan post topilmadi" });
    const config = await getMockConfig();
    const msgs = run.messages || {};
    const n: number = run.number;
    const live = run.mode === "live";
    const primary = run.primary_chat as string;
    const base = config.arabictestUrl.replace(/\/$/, "");
    const d = run.data as { listeningId: string; readingId: string; pdfPath: string };
    const entries = [...entriesFor(config.history, primary, primary, n, 1).filter((e) => e.n < n), { n, pdf: msgs.urls?.pdf }];
    await tg("editMessageCaption", { chat_id: primary, message_id: msgs.cover, parse_mode: "HTML",
      caption: mockPostCaption({ n, dateText: tashkentDateText(new Date(run.scheduled_at), false), entries, test: !live }) });
    const [cover, pdf] = await Promise.all([renderMockCover({ number: n, dateText: tashkentDateText(new Date(run.scheduled_at)) }), fetchBuffer(base + d.pdfPath)]);
    const ctx: SendCtx = { n, live, when: new Date(run.scheduled_at), cover, pdf, lUrl: `${base}/listening-test/${d.listeningId}`, rUrl: `${base}/reading-test/${d.readingId}`,
      checkUrl: `${base}/tekshirish/${d.listeningId},${d.readingId}`, allUrl: config.allTestsUrl, history: config.history.filter((e) => e.n < n), primary, pageStart: 1, prevPageUrl: "" };
    msgs.chats = msgs.chats || {};
    const out: Record<string, any> = {};
    for (const target of run.forward_chats as string[]) {
      const old = [...(msgs.forwards?.[target]?.ids || []), ...(msgs.chats?.[target]?.ids || [])];
      for (const mid of old) await tg("deleteMessage", { chat_id: target, message_id: mid }).catch(() => undefined);
      msgs.chats[target] = await sendToChat(target, ctx);
      out[target] = msgs.chats[target].urls;
    }
    delete msgs.forwards;
    await pool.query("UPDATE mock_test_runs SET messages=$2 WHERE id=$1", [id, JSON.stringify(msgs)]);
    if (live) {
      const fresh = await getMockConfig();
      await saveMockConfig({ ...fresh, history: fresh.history.map((e) => (e.n === n ? { ...e, chats: { ...(e.chats || {}), [primary]: { pdf: msgs.urls.pdf, post: msgs.urls.post }, ...out } } : e)) });
    }
    res.json({ ok: true, sent: out });
  }));
  // Chiqqan postni butunlay qayta yuborish: qolgan eski xabarlarni o'chiradi, mundarijadagi yozuvini olib tashlaydi
  // va postni darhol (yangi tartibda — har kanalga to'g'ridan-to'g'ri) qayta chiqaradi.
  app.post("/api/mock-tests/runs/:id/resend", requireAdmin, route(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const run = (await pool.query("SELECT * FROM mock_test_runs WHERE id=$1 AND status IN ('sent','failed')", [id])).rows[0];
    if (!run) return void res.status(404).json({ error: "Qayta yuboriladigan post topilmadi" });
    const msgs = run.messages || {};
    const del = async (chat: string, ids: number[]) => { for (const m of ids || []) await tg("deleteMessage", { chat_id: chat, message_id: m }).catch(() => undefined); };
    await del(run.primary_chat, msgs.all);
    for (const [chat, f] of Object.entries<any>(msgs.forwards || {})) await del(chat, f?.ids);
    for (const [chat, f] of Object.entries<any>(msgs.chats || {})) if (chat !== run.primary_chat) await del(chat, f?.ids);
    if (run.mode === "live") {
      const fresh = await getMockConfig();
      await saveMockConfig({ ...fresh, history: fresh.history.map((e) => (e.n === run.number ? { n: e.n, listening: e.listening, reading: e.reading } : e)) });
    }
    await pool.query("UPDATE mock_test_runs SET status='scheduled', scheduled_at=now(), messages='{}', error=NULL, sent_at=NULL WHERE id=$1", [id]);
    void deliverMockRun(id);
    res.json({ ok: true });
  }));
  // Chiqqan postning tugmalarini yangilash (postni o'chirmasdan): «Mundarija» → shu kanaldagi postning o'zi.
  app.post("/api/mock-tests/runs/:id/buttons", requireAdmin, route(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const run = (await pool.query("SELECT * FROM mock_test_runs WHERE id=$1 AND status='sent'", [id])).rows[0];
    if (!run) return void res.status(404).json({ error: "Yuborilgan post topilmadi" });
    const config = await getMockConfig();
    const base = config.arabictestUrl.replace(/\/$/, "");
    const d = run.data as { listeningId: string; readingId: string };
    const out: Record<string, string> = {};
    for (const [chat, v] of Object.entries<any>(run.messages?.chats || {})) {
      if (!v?.cover || !v?.urls) continue;
      const entries = [...entriesFor(config.history, chat, run.primary_chat, run.number, 1).filter((e) => e.n < run.number), { n: run.number, pdf: v.urls.pdf }];
      await tg("editMessageCaption", { chat_id: chat, message_id: v.cover, parse_mode: "HTML",
        caption: mockPostCaption({ n: run.number, dateText: tashkentDateText(new Date(run.scheduled_at), false), entries, test: run.mode !== "live" }) }).catch(() => undefined);
      await tg("editMessageReplyMarkup", { chat_id: chat, message_id: v.cover,
        reply_markup: mockKeyboard(`${base}/listening-test/${d.listeningId}`, `${base}/reading-test/${d.readingId}`, v.urls.pdf, `${base}/tekshirish/${d.listeningId},${d.readingId}`, v.urls.post) });
      out[chat] = v.urls.post;
    }
    res.json({ ok: true, contents: out });
  }));
  app.post("/api/mock-tests/runs/:id/cancel", requireAdmin, route(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const r = await pool.query("UPDATE mock_test_runs SET status='cancelled' WHERE id=$1 AND status IN ('scheduled','failed_before_send') RETURNING id", [id]);
    if (!r.rowCount) return void res.status(409).json({ error: "Faqat hali yuborilmagan postni bekor qilish mumkin" });
    res.json({ ok: true });
  }));
}
