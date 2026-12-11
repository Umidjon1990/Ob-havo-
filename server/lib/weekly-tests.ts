// Haftalik testlar: Dushanba A1/A2, Juma B1/B2.
// Asosiy kanalga (ARABICTEST.UZ) tinglash + o'qish testlari, PDF va mundarija e'loni chiqadi,
// so'ng xuddi shu postlar boshqa kanallarga (Zamonaviy ta'lim) forward qilinadi.
// Tayyorlash vaqtdan oldin bajariladi (generatsiya 1–3 daqiqa), yuborish aynan belgilangan vaqtda.
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { pool } from "../db";
import { storage } from "../storage";
import { requireAdmin } from "../modules/media/security";
import { generateListeningPassage, generateListeningQuizzes, textToSpeechArabic, type ListeningLevel } from "./listening";
import { generateReadingPassage, generateReadingQuizzes, shuffleReadingOptions } from "./reading";
import { shuffleQuizOptions } from "./quiz-quality";
import { getUzbekistanDate, getUzbekistanDateKey } from "./learning-schedule";
import { createLearningTestsPdf } from "./learning-pdf";
import type { LearningTestPayload } from "./learning-docx";

type Level = "A1A2" | "B1B2";
const BOT_TOKEN = () => process.env.TELEGRAM_BOT_TOKEN || "";

// ─── Sozlamalar ─────────────────────────────────────────────────────────────────

export interface HistoryEntry {
  n: number;
  level: Level;
  listening?: string;
  reading?: string;
  pdf?: string;
}

export interface WeeklyConfig {
  enabled: boolean;
  primaryChat: string;
  forwardChats: string[];
  time: string; // "HH:MM", Toshkent vaqti
  days: Record<string, Level>; // "1" = Dushanba, "5" = Juma
  nextNumber: number;
  pageSize: number;
  pageStart: number; // joriy mundarija sahifasidagi birinchi test raqami
  prevPageUrl: string; // oldingi sahifa (masalan 1–20) havolasi
  history: HistoryEntry[]; // joriy sahifadagi testlar
  siteUrl: string;
  maleVoiceId?: string | null;
  femaleVoiceId?: string | null;
  footerHtml: string;
}

const DEFAULT_FOOTER = `🔔<b>Yangilik!</b>
Endilikda testlarni sayt orqali ham ishlashingiz mumkin.

Sayt havolasi: ➡ https://www.zamonaviytalim.uz/testlar/mini


📱 @www_arabictest_uz🎧

============
⏺️<b>Biz haqimizda.</b>
➖<a href="https://t.me/zamonaviymedia/5156">Guvohnoma</a>
➖<a href="https://t.me/zamonaviymedia/5157">Litsenziya (Masofaviy ta'lim uchun)</a>
➖<a href="https://t.me/zamonaviymedia/5159">Litsenziya (Offline ta'lim uchun)</a>
➖<a href="https://t.me/zamonaviymedia/5161">Rasmiy sayt guvohnomasi</a>
➖<a href="https://t.me/zamonaviymedia/5214">ZAMONAVIY TA'LIM nashriyoti</a>
➖<a href="https://t.me/zamonaviymedia/4387">Umidjon Abdurayimov kim ?</a>`;

export const DEFAULT_CONFIG: WeeklyConfig = {
  enabled: false,
  primaryChat: "@www_arabictest_uz",
  forwardChats: ["@zamonaviymedia"],
  time: "10:00",
  days: { "1": "A1A2", "5": "B1B2" },
  nextNumber: 25,
  pageSize: 20,
  pageStart: 21,
  prevPageUrl: "https://t.me/www_arabictest_uz/23128",
  history: [
    { n: 21, level: "A1A2", listening: "https://t.me/www_arabictest_uz/23134", reading: "https://t.me/www_arabictest_uz/23138", pdf: "https://t.me/www_arabictest_uz/23143" },
    { n: 22, level: "A1A2", listening: "https://t.me/www_arabictest_uz/23145", reading: "https://t.me/www_arabictest_uz/23150", pdf: "https://t.me/www_arabictest_uz/23154" },
    { n: 23, level: "B1B2", listening: "https://t.me/www_arabictest_uz/23156", reading: "https://t.me/www_arabictest_uz/23160", pdf: "https://t.me/www_arabictest_uz/23165" },
    { n: 24, level: "A1A2", listening: "https://t.me/www_arabictest_uz/23167", reading: "https://t.me/www_arabictest_uz/23171", pdf: "https://t.me/www_arabictest_uz/23176" },
  ],
  siteUrl: "https://www.zamonaviytalim.uz",
  maleVoiceId: "rUaPbzcZIu8df8iNL9WZ",
  femaleVoiceId: "tavIIPLplRB883FzWU0V",
  footerHtml: DEFAULT_FOOTER,
};

const levelSchema = z.enum(["A1A2", "B1B2"]);
const chatSchema = z.string().trim().regex(/^(@[A-Za-z0-9_]{4,64}|-?\d{5,20})$/, "Kanal @nom yoki raqamli ID bo‘lishi kerak");
const urlSchema = z.string().trim().url().max(300);
const configSchema = z.object({
  enabled: z.boolean(),
  primaryChat: chatSchema,
  forwardChats: z.array(chatSchema).max(5),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days: z.record(z.string().regex(/^[0-6]$/), levelSchema),
  nextNumber: z.number().int().min(1).max(100000),
  pageSize: z.number().int().min(5).max(40),
  pageStart: z.number().int().min(1),
  prevPageUrl: z.union([urlSchema, z.literal("")]),
  history: z.array(z.object({
    n: z.number().int().min(1),
    level: levelSchema,
    listening: urlSchema.optional(),
    reading: urlSchema.optional(),
    pdf: urlSchema.optional(),
  })).max(60),
  siteUrl: urlSchema,
  maleVoiceId: z.string().max(80).nullable().optional(),
  femaleVoiceId: z.string().max(80).nullable().optional(),
  footerHtml: z.string().max(3000),
});

export async function ensureWeeklyTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS weekly_test_settings (id INTEGER PRIMARY KEY CHECK (id=1), config JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS weekly_test_runs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      mode TEXT NOT NULL,
      date_key TEXT NOT NULL,
      level TEXT NOT NULL,
      number INTEGER,
      status TEXT NOT NULL DEFAULT 'preparing',
      attempts INTEGER NOT NULL DEFAULT 0,
      primary_chat TEXT NOT NULL,
      forward_chats JSONB NOT NULL DEFAULT '[]',
      listening_test_id VARCHAR,
      reading_test_id VARCHAR,
      topic_keys JSONB NOT NULL DEFAULT '{}',
      messages JSONB NOT NULL DEFAULT '{}',
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      sent_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS weekly_test_runs_live_day ON weekly_test_runs(date_key) WHERE mode='live';
  `);
}

export async function getWeeklyConfig(): Promise<WeeklyConfig> {
  const row = (await pool.query("SELECT config FROM weekly_test_settings WHERE id=1")).rows[0];
  return { ...DEFAULT_CONFIG, ...(row?.config || {}) };
}

async function saveWeeklyConfig(config: WeeklyConfig) {
  await pool.query(
    "INSERT INTO weekly_test_settings(id,config,updated_at) VALUES (1,$1,now()) ON CONFLICT (id) DO UPDATE SET config=EXCLUDED.config, updated_at=now()",
    [JSON.stringify(config)],
  );
}

// ─── Telegram ──────────────────────────────────────────────────────────────────

export async function tg(method: string, body: Record<string, unknown> | FormData): Promise<any> {
  const token = BOT_TOKEN();
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN sozlanmagan");
  const isForm = body instanceof FormData;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      ...(isForm ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const data: any = await r.json().catch(() => ({}));
    if (data.ok) return data.result;
    const wait = Number(data?.parameters?.retry_after);
    if (r.status === 429 && wait && attempt < 2) {
      await sleep((wait + 1) * 1000);
      continue;
    }
    throw new Error(`Telegram ${method}: ${data.description || r.status}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function messageUrl(chat: any, messageId: number): string {
  if (chat?.username) return `https://t.me/${chat.username}/${messageId}`;
  const id = String(chat?.id || "").replace(/^-100/, "");
  return `https://t.me/c/${id}/${messageId}`;
}

// ─── Matnlar ───────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const levelLabel = (l: Level) => (l === "A1A2" ? "A1/A2" : "B1/B2");
const keycap = (n: number) => String(n).split("").map((d) => d + "⃣").join("");

function uzDateText(dateKey: string) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const months = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun", "Iyul", "Avgust", "Sentabr", "Oktabr", "Noyabr", "Dekabr"];
  return `${d} ${months[m - 1]} ${y}`;
}

export function buildAnnouncement(config: WeeklyConfig, entries: HistoryEntry[], prevPageUrl: string, pageStart: number, test = false): string {
  const lines: string[] = [];
  if (test) lines.push("🧪 <b>SINOV</b> — bu post faqat tekshirish uchun.\n");
  lines.push("🔔 <b>Diqqat yangilik !</b>", "", "➕Yangi test joylandi", "", "🌁 Haftada 2 kun", "🎧Tinglash /📕 O'qish bo'yicha testlar !", "");
  const dayNames: Record<string, string> = { "0": "Yakshanba", "1": "Dushanba", "2": "Seshanba", "3": "Chorshanba", "4": "Payshanba", "5": "Juma", "6": "Shanba" };
  for (const [d, l] of Object.entries(config.days).sort()) lines.push(`⏺${dayNames[d]}: ${l === "A1A2" ? "A1, A2 darajada" : "B1,B2 daraja"}`);
  lines.push("", "<b>MUNDARIJA:</b>", "");
  if (prevPageUrl && pageStart > 1) lines.push(`${keycap(1)}➖${keycap(pageStart - 1)} <a href="${prevPageUrl}">TESTLAR SHU YERDA...</a>`, "");
  for (const e of entries) {
    if (e.listening) lines.push(`🎧➡️ <a href="${e.listening}">TEST ${e.n}: Daraja ${levelLabel(e.level)}</a>`);
    if (e.reading) lines.push(`📕➡️ <a href="${e.reading}">TEST ${e.n}: Daraja ${levelLabel(e.level)}</a>`);
    if (e.pdf) lines.push(`⬇️➡ <a href="${e.pdf}">PDF shakli</a>`);
    lines.push("");
  }
  lines.push("", config.footerHtml);
  return lines.join("\n");
}

function buttons(siteUrl: string, pdfUrl?: string, contentsUrl?: string) {
  const rows: any[] = [[{ text: "🖥 Saytda ishlash", url: siteUrl }]];
  const second: any[] = [];
  if (pdfUrl) second.push({ text: "⬇️ PDF shakli", url: pdfUrl });
  if (contentsUrl) second.push({ text: "📚 Mundarija", url: contentsUrl });
  if (second.length) rows.push(second);
  return { inline_keyboard: rows };
}

// ─── Tayyorlash ────────────────────────────────────────────────────────────────

async function usedTopicKeys(kind: "listening" | "reading", level: Level): Promise<string[]> {
  const rows = (await pool.query(
    "SELECT topic_keys->>$1 AS k FROM weekly_test_runs WHERE level=$2 AND topic_keys ? $1 ORDER BY created_at DESC",
    [kind, level],
  )).rows;
  const fromHistory = await pool.query(
    "SELECT topic_key FROM learning_content_history WHERE content_type=$1 ORDER BY created_at DESC LIMIT 400",
    [kind],
  ).then((r) => r.rows.map((x: any) => x.topic_key)).catch(() => [] as string[]);
  return Array.from(new Set([...rows.map((r: any) => r.k), ...fromHistory].filter(Boolean)));
}

async function prepareRun(runId: string) {
  const run = (await pool.query("SELECT * FROM weekly_test_runs WHERE id=$1", [runId])).rows[0];
  if (!run) throw new Error("Run topilmadi");
  const config = await getWeeklyConfig();
  const level = run.level as Level;
  const dateKey = run.date_key as string;
  const channel = { chatId: run.primary_chat, title: run.primary_chat };

  // Tinglash
  const lPassage = await generateListeningPassage(level as ListeningLevel, await usedTopicKeys("listening", level));
  if (!lPassage) throw new Error("Tinglash matni tuzilmadi");
  let lQuiz = await generateListeningQuizzes(lPassage, level as ListeningLevel);
  if (lQuiz.length < 3) lQuiz = await generateListeningQuizzes(lPassage, level as ListeningLevel);
  if (lQuiz.length < 3) throw new Error("Tinglash savollari tuzilmadi");
  lQuiz = lQuiz.slice(0, 3).map((q) => {
    const { options, correctIndex } = shuffleQuizOptions(q.options, q.correctIndex);
    return { ...q, options, correctIndex } as typeof q;
  });
  const audio = await textToSpeechArabic(lPassage, { maleVoiceId: config.maleVoiceId, femaleVoiceId: config.femaleVoiceId });
  if (!audio) throw new Error("Tinglash audiosi yaratilmadi");

  // O'qish
  const rPassage = await generateReadingPassage(level, await usedTopicKeys("reading", level));
  if (!rPassage) throw new Error("O‘qish matni tuzilmadi");
  let rQuiz = await generateReadingQuizzes(rPassage, level);
  if (rQuiz.length < 3) rQuiz = await generateReadingQuizzes(rPassage, level);
  if (rQuiz.length < 3) throw new Error("O‘qish savollari tuzilmadi");
  rQuiz = rQuiz.slice(0, 3).map((q) => {
    const { options, correctIndex } = shuffleReadingOptions(q);
    return { ...q, options, correctIndex };
  });

  const lTest = await storage.createLearningTest({
    contentType: "listening",
    titleAr: lPassage.topicAr,
    titleUz: lPassage.topicUz,
    testDate: dateKey,
    level,
    channelId: channel.chatId,
    channelTitle: channel.title,
    payload: JSON.stringify({ contentType: "listening", passage: lPassage, quizzes: lQuiz }),
    audioBase64: audio.toString("base64"),
    audioMimeType: "audio/mpeg",
  });
  const rTest = await storage.createLearningTest({
    contentType: "reading",
    titleAr: rPassage.titleAr,
    titleUz: rPassage.titleUz,
    testDate: dateKey,
    level,
    channelId: channel.chatId,
    channelTitle: channel.title,
    payload: JSON.stringify({ contentType: "reading", passage: rPassage, quizzes: rQuiz }),
  });
  await storage.recordTopic(channel.chatId, "listening", lPassage.topicKey || lPassage.topicAr);
  await storage.recordTopic(channel.chatId, "reading", rPassage.topicKey || rPassage.topicAr);
  await pool.query(
    "UPDATE weekly_test_runs SET status='prepared', listening_test_id=$2, reading_test_id=$3, topic_keys=$4, error=NULL WHERE id=$1",
    [runId, lTest.id, rTest.id, JSON.stringify({ listening: lPassage.topicKey, reading: rPassage.topicKey })],
  );
}

// ─── Yuborish ──────────────────────────────────────────────────────────────────

async function deliverRun(runId: string) {
  const claimed = (await pool.query(
    "UPDATE weekly_test_runs SET status='sending', attempts=attempts+1 WHERE id=$1 AND status='prepared' RETURNING *",
    [runId],
  )).rows[0];
  if (!claimed) return;
  const run = claimed;
  const config = await getWeeklyConfig();
  const live = run.mode === "live";
  const level = run.level as Level;
  const number: number = live ? config.nextNumber : run.number || config.nextNumber;
  const chat = run.primary_chat as string;
  const msgs: any = { listening: {}, reading: {}, all: [] as number[] };
  const save = () => pool.query("UPDATE weekly_test_runs SET messages=$2, number=$3 WHERE id=$1", [runId, JSON.stringify(msgs), number]);

  try {
    const [lTest, rTest] = await Promise.all([
      storage.getLearningTest(run.listening_test_id),
      storage.getLearningTest(run.reading_test_id),
    ]);
    if (!lTest || !rTest) throw new Error("Tayyorlangan testlar topilmadi");
    const lPayload = JSON.parse(lTest.payload) as Extract<LearningTestPayload, { contentType: "listening" }>;
    const rPayload = JSON.parse(rTest.payload) as Extract<LearningTestPayload, { contentType: "reading" }>;
    const site = config.siteUrl.replace(/\/$/, "");
    const lSite = `${site}/testlar/mini/${lTest.id}`;
    const rSite = `${site}/testlar/mini/${rTest.id}`;
    const tag = levelLabel(level);
    const hash = level === "A1A2" ? "A1A2" : "B1B2";
    const dateText = uzDateText(run.date_key);
    const testLabel = live ? `TEST ${number}` : `SINOV · TEST ${number}`;

    // 1. Tinglash: audio + 3 ta test
    const lp = lPayload.passage;
    const audioCaption = `🧩 <b>${testLabel}</b> · 🎧 <b>Tinglash | اخْتِبَارُ الاسْتِمَاع</b>
📅 ${dateText}
${level === "A1A2" ? "🟢 A1/A2 — Boshlang'ich" : "🔵 B1/B2 — O'rta daraja"}
🏷 <b>${esc(lp.topicUz)}</b> | ${esc(lp.topicAr)}

👨 المتحدث الأول  ·  👩 المتحدثة الثانية
🎵 <i>Dialogni diqqat bilan tinglang, so'ng savollarga javob bering!</i>
⬇️ Quyidagi testlarga javob bering

#tinglash_${hash} #haftalik_test`;
    const form = new FormData();
    form.append("chat_id", chat);
    form.append("caption", audioCaption);
    form.append("parse_mode", "HTML");
    form.append("reply_markup", JSON.stringify(buttons(lSite)));
    form.append("audio", new Blob([Buffer.from(lTest.audioBase64 || "", "base64")], { type: "audio/mpeg" }), `test-${number}-tinglash.mp3`);
    form.append("title", `TEST ${number} — Tinglash (${tag})`);
    const audioMsg = await tg("sendAudio", form);
    msgs.chat = { id: audioMsg.chat.id, username: audioMsg.chat.username || null };
    msgs.listening.audio = audioMsg.message_id;
    msgs.all.push(audioMsg.message_id);
    await save();
    await sleep(1500);
    msgs.listening.polls = [];
    for (const q of lPayload.quizzes) {
      const m = await tg("sendPoll", {
        chat_id: chat,
        question: `🎧 [${tag}] | ${testLabel}\n❓ ${q.question}`.slice(0, 300),
        options: q.options,
        type: "quiz",
        correct_option_id: q.correctIndex,
        explanation: q.explanation || undefined,
        is_anonymous: true,
      });
      msgs.listening.polls.push(m.message_id);
      msgs.all.push(m.message_id);
      await sleep(1000);
    }
    await save();

    // 2. O'qish: kirish + matn + 3 ta test
    const rp = rPayload.passage;
    const intro = `🧩 <b>${testLabel}</b> · 📕 <b>O'qish | اخْتِبَارُ القِرَاءَة</b>
📅 ${dateText}
${level === "A1A2" ? "🟢 A1/A2 — Boshlang'ich" : "🔵 B1/B2 — O'rta daraja"}
🏷 <b>${esc(rp.topicUz)}</b> | ${esc(rp.topicAr)}

📌 Quyidagi arabcha matnni diqqat bilan o'qing, so'ng 3 ta savolga javob bering!
⬇️ <i>Matn keyingi xabarda</i>

#oqish_${hash} #haftalik_test`;
    const introMsg = await tg("sendMessage", { chat_id: chat, text: intro, parse_mode: "HTML", reply_markup: buttons(rSite), link_preview_options: { is_disabled: true } });
    msgs.reading.intro = introMsg.message_id;
    msgs.all.push(introMsg.message_id);
    const passageText = `📄 <b>${esc(rp.titleAr)}</b>\n\n${esc(rp.fullAr)}`;
    msgs.reading.passage = [];
    for (const chunk of passageText.match(/[\s\S]{1,4000}/g) || [passageText]) {
      const m = await tg("sendMessage", { chat_id: chat, text: chunk, parse_mode: "HTML" });
      msgs.reading.passage.push(m.message_id);
      msgs.all.push(m.message_id);
      await sleep(800);
    }
    const labels = ["1️⃣ اختيار من متعدد", "2️⃣ صواب / غلط / غير معطى", "3️⃣ اختر العنوان"];
    msgs.reading.polls = [];
    for (let i = 0; i < rPayload.quizzes.length; i++) {
      const q = rPayload.quizzes[i];
      const m = await tg("sendPoll", {
        chat_id: chat,
        question: `📕 [${tag}] ${labels[i] || ""}\n❓ ${q.question}`.slice(0, 300),
        options: q.options,
        type: "quiz",
        correct_option_id: q.correctIndex,
        explanation: q.explanation || undefined,
        is_anonymous: true,
      });
      msgs.reading.polls.push(m.message_id);
      msgs.all.push(m.message_id);
      await sleep(1000);
    }
    await save();

    // 3. PDF (tinglash + o'qish bitta faylda)
    const pdf = await createLearningTestsPdf([
      { meta: { contentType: "listening", titleAr: lTest.titleAr, titleUz: lTest.titleUz, testDate: lTest.testDate, level: lTest.level, channelTitle: "@www_arabictest_uz" }, payload: lPayload },
      { meta: { contentType: "reading", titleAr: rTest.titleAr, titleUz: rTest.titleUz, testDate: rTest.testDate, level: rTest.level, channelTitle: "@www_arabictest_uz" }, payload: rPayload },
    ]);
    const pdfForm = new FormData();
    pdfForm.append("chat_id", chat);
    pdfForm.append("caption", `⬇️ <b>${testLabel} — PDF shakli</b>\n🎧 Tinglash + 📕 O'qish · ${tag}\n\n#pdf_${hash} #haftalik_test`);
    pdfForm.append("parse_mode", "HTML");
    pdfForm.append("document", new Blob([pdf], { type: "application/pdf" }), `TEST-${number}-${hash}.pdf`);
    const pdfMsg = await tg("sendDocument", pdfForm);
    msgs.pdf = pdfMsg.message_id;
    msgs.all.push(pdfMsg.message_id);
    await save();

    const urls = {
      listening: messageUrl(msgs.chat, msgs.listening.audio),
      reading: messageUrl(msgs.chat, msgs.reading.intro),
      pdf: messageUrl(msgs.chat, msgs.pdf),
    };

    // 4. Mundarija e'loni
    let pageStart = config.pageStart;
    let prevPageUrl = config.prevPageUrl;
    let entries = [...config.history];
    const rollover = number >= pageStart + config.pageSize;
    if (rollover) {
      // Yangi sahifa: oldingi sahifaga oxirgi e'lon orqali havola beriladi.
      const lastAnnouncement = (await pool.query(
        "SELECT messages FROM weekly_test_runs WHERE mode='live' AND status='sent' ORDER BY sent_at DESC LIMIT 1",
      )).rows[0]?.messages;
      if (lastAnnouncement?.announcement && lastAnnouncement.chat) prevPageUrl = messageUrl(lastAnnouncement.chat, lastAnnouncement.announcement);
      pageStart = number;
      entries = [];
    }
    const entry: HistoryEntry = { n: number, level, ...urls };
    entries.push(entry);
    const annText = buildAnnouncement(config, entries, prevPageUrl, pageStart, !live);
    const annMarkup = {
      inline_keyboard: [
        [{ text: "🎧 Tinglash — saytda", url: lSite }, { text: "📕 O‘qish — saytda", url: rSite }],
        [{ text: "⬇️ PDF shakli", url: urls.pdf }, { text: "🌐 Barcha testlar", url: `${site}/testlar/mini` }],
      ],
    };
    // Rasm (banner) matn tepasida, pastida bosiladigan mundarija — bitta post. Forward qilinganda ham shunday ko'rinadi.
    const bannerUrl = `${(process.env.APP_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "https://web-production-d1f0.up.railway.app")).replace(/\/$/, "")}/haftalik-testlar.jpg`;
    const ann = await tg("sendMessage", {
      chat_id: chat, text: annText, parse_mode: "HTML", reply_markup: annMarkup,
      link_preview_options: { url: bannerUrl, prefer_large_media: true, show_above_text: true },
    });
    msgs.announcement = ann.message_id;
    msgs.all.push(ann.message_id);
    msgs.urls = { ...urls, announcement: messageUrl(msgs.chat, ann.message_id) };
    await save();

    // 5. Tugmalarga PDF va mundarija havolasini qo'shish
    await tg("editMessageReplyMarkup", { chat_id: chat, message_id: msgs.listening.audio, reply_markup: buttons(lSite, urls.pdf, msgs.urls.announcement) });
    await tg("editMessageReplyMarkup", { chat_id: chat, message_id: msgs.reading.intro, reply_markup: buttons(rSite, urls.pdf, msgs.urls.announcement) });

    // 6. Boshqa kanallarga faqat eng oxirgi mundarija posti (rasm + mundarija + tugmalar) forward qilinadi.
    // Test postlari va PDF forward qilinmaydi — ular faqat asosiy kanalda qoladi.
    msgs.forwards = {};
    for (const target of run.forward_chats as string[]) {
      try {
        await sleep(2000);
        const res = await tg("forwardMessage", { chat_id: target, from_chat_id: chat, message_id: msgs.announcement });
        msgs.forwards[target] = { ok: true, ids: [res?.message_id].filter(Boolean) };
      } catch (e: any) {
        msgs.forwards[target] = { ok: false, error: String(e?.message || e).slice(0, 300) };
      }
      await save();
    }

    await pool.query("UPDATE weekly_test_runs SET status='sent', sent_at=now(), error=NULL WHERE id=$1", [runId]);
    if (live) {
      const fresh = await getWeeklyConfig();
      await saveWeeklyConfig({ ...fresh, nextNumber: number + 1, pageStart, prevPageUrl, history: entries });
    }
    console.log(`✓ Haftalik test ${number} (${run.mode}) yuborildi: ${chat}`);
  } catch (error: any) {
    // Yarim yuborilgan postni qayta yubormaymiz (dublikat bo'lmasligi uchun) — admin ko'radi.
    await pool.query("UPDATE weekly_test_runs SET status='failed', error=$2 WHERE id=$1", [runId, String(error?.message || error).slice(0, 500)]);
    await save().catch(() => undefined);
    console.error("✗ Haftalik test yuborilmadi:", error?.message || error);
  }
}

// ─── Rejalashtiruvchi ──────────────────────────────────────────────────────────

const busy = new Set<string>();
const PREPARE_MINUTES = 25;

async function prepareSafely(runId: string) {
  if (busy.has(runId)) return;
  busy.add(runId);
  try {
    await pool.query("UPDATE weekly_test_runs SET status='preparing', attempts=attempts+1 WHERE id=$1", [runId]);
    await prepareRun(runId);
  } catch (error: any) {
    await pool.query("UPDATE weekly_test_runs SET status='prepare_failed', error=$2 WHERE id=$1", [runId, String(error?.message || error).slice(0, 500)]);
    console.error("✗ Haftalik test tayyorlanmadi:", error?.message || error);
  } finally {
    busy.delete(runId);
  }
}

export async function weeklyTick(now = new Date()) {
  const config = await getWeeklyConfig();
  if (!config.enabled) return;
  const uz = getUzbekistanDate(now);
  const level = config.days[String(uz.getUTCDay())];
  if (!level) return;
  const [h, m] = config.time.split(":").map(Number);
  const nowMin = uz.getUTCHours() * 60 + uz.getUTCMinutes();
  const target = h * 60 + m;
  if (nowMin < target - PREPARE_MINUTES || nowMin > target + 180) return;
  const dateKey = getUzbekistanDateKey(now);
  let run = (await pool.query("SELECT * FROM weekly_test_runs WHERE mode='live' AND date_key=$1", [dateKey])).rows[0];
  if (!run) {
    run = (await pool.query(
      "INSERT INTO weekly_test_runs(mode,date_key,level,primary_chat,forward_chats) VALUES ('live',$1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *",
      [dateKey, level, config.primaryChat, JSON.stringify(config.forwardChats)],
    )).rows[0];
    if (run) void prepareSafely(run.id);
    return;
  }
  if (run.status === "prepare_failed" && run.attempts < 3) return void prepareSafely(run.id);
  if (run.status === "preparing" && !busy.has(run.id) && Date.now() - new Date(run.created_at).getTime() > 20 * 60000 && run.attempts < 3)
    return void prepareSafely(run.id); // server qayta ishga tushgan bo'lsa
  if (run.status === "prepared" && nowMin >= target) void deliverRun(run.id);
}

// ─── Oldindan tayyorlash (masalan, 1 oylik zaxira) ─────────────────────────────

export function upcomingDates(config: WeeklyConfig, days: number, from = new Date()): Array<{ dateKey: string; level: Level }> {
  const out: Array<{ dateKey: string; level: Level }> = [];
  const today = getUzbekistanDate(from);
  for (let i = 0; i <= days; i++) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i));
    const level = config.days[String(d.getUTCDay())] as Level | undefined;
    if (!level) continue;
    const dateKey = d.toISOString().slice(0, 10);
    if (i === 0) {
      // Bugungi yuborish vaqti o'tib ketgan bo'lsa, bugunni oddiy rejalashtiruvchiga qoldiramiz.
      const [h, m] = config.time.split(":").map(Number);
      if (today.getUTCHours() * 60 + today.getUTCMinutes() >= h * 60 + m - PREPARE_MINUTES) continue;
    }
    out.push({ dateKey, level });
  }
  return out;
}

let aheadJob: Promise<void> | null = null;

async function prepareAhead(days: number) {
  const config = await getWeeklyConfig();
  for (const { dateKey, level } of upcomingDates(config, days)) {
    let run = (await pool.query("SELECT * FROM weekly_test_runs WHERE mode='live' AND date_key=$1", [dateKey])).rows[0];
    if (!run) {
      run = (await pool.query(
        "INSERT INTO weekly_test_runs(mode,date_key,level,primary_chat,forward_chats) VALUES ('live',$1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *",
        [dateKey, level, config.primaryChat, JSON.stringify(config.forwardChats)],
      )).rows[0];
    }
    if (!run || !["preparing", "prepare_failed"].includes(run.status) || busy.has(run.id)) continue;
    await prepareSafely(run.id);
    // Oldindan tayyorlashdagi xato kun kelganda qayta urinishga xalal bermasin.
    await pool.query("UPDATE weekly_test_runs SET attempts=0 WHERE id=$1 AND status='prepare_failed'", [run.id]);
  }
}

export function startWeeklyScheduler() {
  void ensureWeeklyTables().then(() => {
    setInterval(() => weeklyTick().catch((e) => console.error("Weekly tick:", e?.message || e)), 60000);
  });
}

// ─── Admin API ─────────────────────────────────────────────────────────────────

export function registerWeeklyRoutes(app: Express) {
  const ready = ensureWeeklyTables();
  const route = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
    try {
      await ready;
      await fn(req, res);
    } catch (error: any) {
      if (error instanceof z.ZodError) return void res.status(400).json({ error: error.issues.map((i) => i.message).join("; ") });
      res.status(500).json({ error: String(error?.message || "Xatolik") });
    }
  };
  app.get("/api/weekly-tests", requireAdmin, route(async (_req, res) => {
    const config = await getWeeklyConfig();
    const runs = (await pool.query("SELECT id,mode,date_key,level,number,status,attempts,primary_chat,forward_chats,listening_test_id,reading_test_id,messages,error,created_at,sent_at FROM weekly_test_runs ORDER BY created_at DESC LIMIT 40")).rows;
    runs.sort((a: any, b: any) => String(b.date_key).localeCompare(String(a.date_key)) || +new Date(b.created_at) - +new Date(a.created_at));
    res.json({ config, runs, today: getUzbekistanDateKey(), aheadRunning: Boolean(aheadJob), preview: buildAnnouncement(config, config.history, config.prevPageUrl, config.pageStart) });
  }));
  app.put("/api/weekly-tests/config", requireAdmin, route(async (req, res) => {
    const config = configSchema.parse(req.body) as WeeklyConfig;
    await saveWeeklyConfig(config);
    res.json({ config });
  }));
  app.post("/api/weekly-tests/test-run", requireAdmin, route(async (req, res) => {
    const body = z.object({ level: levelSchema, chat: chatSchema, forwardTo: z.array(chatSchema).max(3).default([]) }).parse(req.body);
    const config = await getWeeklyConfig();
    const run = (await pool.query(
      "INSERT INTO weekly_test_runs(mode,date_key,level,number,primary_chat,forward_chats) VALUES ('test',$1,$2,$3,$4,$5) RETURNING id",
      [getUzbekistanDateKey(), body.level, config.nextNumber, body.chat, JSON.stringify(body.forwardTo)],
    )).rows[0];
    void (async () => {
      await prepareSafely(run.id);
      await deliverRun(run.id);
    })();
    res.json({ id: run.id });
  }));
  app.post("/api/weekly-tests/prepare-ahead", requireAdmin, route(async (req, res) => {
    const { days } = z.object({ days: z.number().int().min(1).max(45).default(30) }).parse(req.body || {});
    const config = await getWeeklyConfig();
    const dates = upcomingDates(config, days);
    if (!aheadJob) {
      aheadJob = prepareAhead(days)
        .catch((e) => console.error("Oldindan tayyorlash:", e?.message || e))
        .finally(() => { aheadJob = null; });
    }
    res.json({ dates });
  }));
  // Tayyorlangan testni yuborish yoki qayta tayyorlash (masalan, xatodan keyin).
  app.post("/api/weekly-tests/runs/:id/retry", requireAdmin, route(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const run = (await pool.query("SELECT * FROM weekly_test_runs WHERE id=$1", [id])).rows[0];
    if (!run) return void res.status(404).json({ error: "Topilmadi" });
    if (run.status === "prepare_failed") void prepareSafely(id).then(() => (run.mode === "test" ? deliverRun(id) : undefined));
    else if (run.status === "prepared") {
      if (run.mode === "live" && run.date_key > getUzbekistanDateKey())
        return void res.status(409).json({ error: "Bu test o‘z kunida avtomatik chiqadi; oldinroq yuborib bo‘lmaydi (raqam va mundarija tartibi buziladi)." });
      void deliverRun(id);
    }
    else return void res.status(409).json({ error: "Bu holatda qayta urinib bo‘lmaydi (yarim yuborilgan post dublikat bo‘lmasligi uchun)." });
    res.json({ ok: true });
  }));
}
