// Telegram -> YouTube video import.
// The admin links his Telegram account with a one-time deep link, forwards the
// lesson videos (in order) to this bot, then starts the upload with /youtube.
// A single worker downloads each video over MTProto (no 20 MB Bot API limit),
// uploads it to YouTube with a resumable session, appends it to the playlist and
// reports progress in the admin chat. Order = order of the forwarded messages.
import { randomBytes, createHash } from "crypto";
import { existsSync, statSync, unlinkSync, mkdirSync, renameSync } from "fs";
import { open, statfs } from "fs/promises";
import { pool } from "../db";
import { seal, unseal } from "../modules/media/security";
import { PublishError } from "../modules/media/publish-error";
import { youtubeAccess } from "../modules/media/providers";
import { attachYouTubePlaylist, createYouTubePlaylist, listYouTubePlaylists } from "../modules/media/youtube-playlists";
import { decodeBotFileId } from "./tg-file-id";
import { execFile } from "child_process";
import { promisify } from "util";
import { readFile } from "fs/promises";
import { renderMiftahCover } from "./miftah-cover";
import { Api, TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";
import { returnBigInt } from "teleproto/Helpers";
import { LogLevel } from "teleproto/extensions/Logger";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WORK_DIR = "/tmp/tgvid";
const CHUNK = 16 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
const SITE_LINE = "📚 Zamonaviy Ta'lim: https://zamonaviytalim.uz";

class UserError extends Error {}

// ---------------------------------------------------------------- schema
let tablesReady: Promise<void> | null = null;
export function ensureVideoImportTables(): Promise<void> {
  tablesReady ||= (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tg_video_admins (
        telegram_id bigint PRIMARY KEY, name text, linked_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS tg_video_link_codes (
        code text PRIMARY KEY, expires_at timestamptz NOT NULL, used_at timestamptz);
      CREATE TABLE IF NOT EXISTS tg_video_imports (
        id serial PRIMARY KEY,
        chat_id bigint NOT NULL, message_id bigint NOT NULL,
        file_id text NOT NULL, file_unique_id text NOT NULL UNIQUE,
        file_size bigint, duration integer, width integer, height integer,
        mime_type text, file_name text, caption text, title text,
        status text NOT NULL DEFAULT 'new',
        youtube_id text, upload_url text, pl_state jsonb NOT NULL DEFAULT '{}'::jsonb,
        error text, attempts integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (chat_id, message_id));
      CREATE TABLE IF NOT EXISTS tg_video_job (
        id integer PRIMARY KEY DEFAULT 1,
        state text NOT NULL DEFAULT 'idle',
        chat_id bigint, account_id uuid, playlist_id text, playlist_title text, privacy text,
        pending jsonb NOT NULL DEFAULT '{}'::jsonb, resume_at timestamptz, status_message_id bigint,
        updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS tg_video_session (id integer PRIMARY KEY DEFAULT 1, session text NOT NULL);
      INSERT INTO tg_video_job(id) VALUES (1) ON CONFLICT DO NOTHING;
      ALTER TABLE tg_video_imports ADD COLUMN IF NOT EXISTS sort integer;
      ALTER TABLE tg_video_imports ADD COLUMN IF NOT EXISTS meta jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE tg_video_imports ADD COLUMN IF NOT EXISTS frame bytea;
      ALTER TABLE tg_video_job ADD COLUMN IF NOT EXISTS limit_left integer;
    `);
  })().catch((e) => { tablesReady = null; throw e; });
  return tablesReady;
}

// ---------------------------------------------------------------- bot api
async function bot(method: string, body: Record<string, unknown>): Promise<any> {
  if (!BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN not set");
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`${method}: ${j.description || r.status}`);
  return j.result;
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
async function say(chatId: number | string, text: string, markup?: unknown) {
  try {
    return await bot("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
  } catch (e) {
    console.error("[tg-video] sendMessage", e);
  }
}

export function webhookSecret(): string | null {
  return BOT_TOKEN ? createHash("sha256").update(`tg-webhook:${BOT_TOKEN}`).digest("hex").slice(0, 48) : null;
}

export async function botUsername(): Promise<string> {
  return (await bot("getMe", {})).username;
}

// Re-registers the CURRENT webhook URL with a secret token, keeping its settings.
export async function secureWebhook() {
  const info = await bot("getWebhookInfo", {});
  if (!info.url) throw new Error("Webhook o‘rnatilmagan");
  await bot("setWebhook", {
    url: info.url, secret_token: webhookSecret(),
    ...(info.max_connections ? { max_connections: info.max_connections } : {}),
    ...(info.allowed_updates?.length ? { allowed_updates: Array.from(new Set([...info.allowed_updates, "message", "callback_query"])) } : {}),
  });
  return { url: info.url, pending: info.pending_update_count };
}

export async function createLinkCode(): Promise<string> {
  await ensureVideoImportTables();
  const code = randomBytes(12).toString("hex");
  await pool.query("INSERT INTO tg_video_link_codes(code, expires_at) VALUES ($1, now() + interval '30 minutes')", [code]);
  return `https://t.me/${await botUsername()}?start=vi_${code}`;
}

// ---------------------------------------------------------------- helpers
function fmtSize(bytes?: number | string | null) {
  const b = Number(bytes || 0);
  return b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;
}
function fmtDur(sec?: number | null) {
  if (!sec) return "";
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
export function titleFrom(caption: string | null | undefined, fileName: string | null | undefined, playlist: string, n: number) {
  const clean = (s: string) => s.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  const first = (caption || "").split("\n").map(clean).find((l) => l.length > 2);
  const byName = fileName ? clean(fileName.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[_]+/g, " ")) : "";
  const t = first || (byName && !/^(video|img|vid)[\s\d-]*$/i.test(byName) ? byName : "") || (playlist ? `${playlist} — ${n}-dars` : `${n}-dars`);
  return t.length > 100 ? `${t.slice(0, 97).trimEnd()}...` : t;
}
async function job() {
  return (await pool.query("SELECT * FROM tg_video_job WHERE id=1")).rows[0];
}
async function setJob(fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  await pool.query(
    `UPDATE tg_video_job SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(",")}, updated_at=now() WHERE id=1`,
    keys.map((k) => fields[k]),
  );
}
async function isAdmin(telegramId: number) {
  return (await pool.query("SELECT 1 FROM tg_video_admins WHERE telegram_id=$1", [telegramId])).rowCount! > 0;
}
async function youtubeAccount() {
  const r = await pool.query(
    "SELECT * FROM media_accounts WHERE platform='youtube' AND enabled ORDER BY (external_id = $1) DESC, created_at LIMIT 1",
    [process.env.YOUTUBE_CHANNEL_ID?.trim() || ""],
  );
  if (!r.rows[0]) throw new UserError("YouTube kanali ulanmagan. Admin panel → Platformalar → YouTube → Google orqali ulang.");
  return r.rows[0];
}
async function youtube() {
  const account = await youtubeAccount();
  try {
    const access = await youtubeAccess(account);
    return { account, token: access.token, playlistWrite: access.playlist_write };
  } catch (e) {
    throw new UserError(`YouTube ruxsati ishlamayapti (${e instanceof Error ? e.message : e}). Admin panel → Platformalar → YouTube → «Google orqali ulash» ni qayta bosing.`);
  }
}

// ---------------------------------------------------------------- update handling
const pendingAck = new Map<number, { added: number; dup: number; timer: NodeJS.Timeout }>();
function ack(chatId: number, added: boolean) {
  const cur = pendingAck.get(chatId) || { added: 0, dup: 0, timer: undefined as unknown as NodeJS.Timeout };
  if (added) cur.added++; else cur.dup++;
  clearTimeout(cur.timer);
  cur.timer = setTimeout(async () => {
    pendingAck.delete(chatId);
    const total = (await pool.query("SELECT count(*)::int n, COALESCE(sum(file_size),0) s FROM tg_video_imports WHERE status<>'skipped'")).rows[0];
    await say(chatId, `📥 <b>+${cur.added}</b> ta video qabul qilindi${cur.dup ? ` (takror, o‘tkazildi: ${cur.dup})` : ""}.\nJami: <b>${total.n}</b> ta · ${fmtSize(total.s)}\n\n/videolar — ro‘yxat\n/youtube — YouTube’ga yuklashni boshlash`);
  }, 4000);
  pendingAck.set(chatId, cur);
}

type Update = { message?: any; callback_query?: any };

// Returns true when the update belonged to the video import flow.
export async function handleVideoImportUpdate(update: Update, verified: boolean): Promise<boolean> {
  try {
    await ensureVideoImportTables();
    if (update.callback_query?.data?.startsWith("vi:")) {
      const cq = update.callback_query;
      if (!verified || !(await isAdmin(cq.from.id))) return true;
      await bot("answerCallbackQuery", { callback_query_id: cq.id }).catch(() => {});
      await onCallback(cq.message.chat.id, cq.data);
      return true;
    }
    const m = update.message;
    if (!m || m.chat?.type !== "private" || !m.from) return false;
    const text: string = m.text || "";
    if (text.startsWith("/start vi_")) {
      if (!verified) return true;
      const code = text.slice("/start vi_".length).trim();
      const r = await pool.query("UPDATE tg_video_link_codes SET used_at=now() WHERE code=$1 AND used_at IS NULL AND expires_at>now() RETURNING code", [code]);
      if (!r.rowCount) { await say(m.chat.id, "Havola eskirgan yoki ishlatilgan. Yangi havola so‘rang."); return true; }
      await pool.query("INSERT INTO tg_video_admins(telegram_id,name) VALUES($1,$2) ON CONFLICT (telegram_id) DO UPDATE SET name=EXCLUDED.name", [m.from.id, m.from.first_name || null]);
      await say(m.chat.id, "✅ <b>Video import ulandi.</b>\n\nEndi eski botdagi videolarni <b>tartib bilan</b> shu chatga forward qiling (bir martada 100 tagacha belgilash mumkin). Har to‘plamdan keyin nechta qabul qilinganini yozaman.\n\n/videolar — ro‘yxat\n/youtube — YouTube’ga yuklash\n/yordam — buyruqlar");
      return true;
    }
    if (!verified || !(await isAdmin(m.from.id))) return false;

    const media = m.video || m.animation || (m.document?.mime_type?.startsWith("video/") ? m.document : null);
    if (media) {
      const r = await pool.query(
        `INSERT INTO tg_video_imports(chat_id,message_id,file_id,file_unique_id,file_size,duration,width,height,mime_type,file_name,caption)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
        [m.chat.id, m.message_id, media.file_id, media.file_unique_id, media.file_size ?? null, media.duration ?? null,
          media.width ?? null, media.height ?? null, media.mime_type ?? "video/mp4", media.file_name ?? null, m.caption ?? null],
      );
      ack(m.chat.id, !!r.rowCount);
      return true;
    }
    const cmd = text.split(/\s+/)[0].split("@")[0].toLowerCase();
    const arg = text.slice(text.split(/\s+/)[0].length).trim();
    switch (cmd) {
      case "/videolar": await listVideos(m.chat.id); return true;
      case "/youtube": await startYoutube(m.chat.id, arg); return true;
      case "/holat": await status(m.chat.id); return true;
      case "/toxtat":
        await setJob({ state: "paused" });
        await say(m.chat.id, "⏸ To‘xtatildi. Joriy video tugagach keyingisi boshlanmaydi.\n/davom — davom ettirish");
        return true;
      case "/davom": await resume(m.chat.id); return true;
      case "/otkaz": await skip(m.chat.id, arg); return true;
      case "/tozala":
        await say(m.chat.id, "YouTube’ga hali yuklanmagan videolar ro‘yxatdan o‘chirilsinmi? (Telegramdagi videolarga tegilmaydi.)",
          { inline_keyboard: [[{ text: "Ha, tozalash", callback_data: "vi:clear" }, { text: "Yo‘q", callback_data: "vi:noop" }]] });
        return true;
      case "/yordam":
        await say(m.chat.id, "<b>Video import buyruqlari</b>\n\nVideolarni forward qiling — tartib bilan saqlanadi.\n/videolar — ro‘yxat\n/youtube Playlist nomi — yuklashni boshlash\n/holat — jarayon\n/toxtat, /davom — to‘xtatish / davom\n/otkaz N — N-videoni o‘tkazib yuborish\n/tozala — yuklanmaganlarni ro‘yxatdan o‘chirish");
        return true;
    }
    return false;
  } catch (e) {
    console.error("[tg-video] update", e);
    const chatId = update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
    if (chatId) await say(chatId, `⚠️ ${esc(e instanceof Error ? e.message : String(e))}`);
    return true;
  }
}

async function ordered() {
  return (await pool.query(`SELECT id, chat_id, message_id, file_id, file_unique_id, file_size, duration, width, height, mime_type, file_name, caption,
    title, status, youtube_id, upload_url, pl_state, error, attempts, sort, meta FROM tg_video_imports
    WHERE status<>'skipped' ORDER BY sort NULLS LAST, chat_id, message_id`)).rows;
}

async function listVideos(chatId: number) {
  const rows = await ordered();
  if (!rows.length) { await say(chatId, "Hali video yo‘q. Eski botdan videolarni shu chatga forward qiling."); return; }
  const j = await job();
  const icon: Record<string, string> = { done: "✅", new: "▫️", downloading: "⬇️", uploading: "⬆️", failed: "⚠️" };
  const lines = rows.map((r, i) => `${icon[r.status] || "▫️"} <b>${i + 1}.</b> ${esc(r.title || titleFrom(r.caption, r.file_name, j.playlist_title || "", i + 1))} · ${fmtSize(r.file_size)}${r.duration ? ` · ${fmtDur(r.duration)}` : ""}`);
  const total = rows.reduce((s, r) => s + Number(r.file_size || 0), 0);
  const head = `<b>${rows.length} ta video</b> · ${fmtSize(total)} · YouTube’da: ${rows.filter((r) => r.status === "done").length}\n\n`;
  let buf = head, sent = 0;
  for (const l of lines) {
    if (buf.length + l.length > 3800) { await say(chatId, buf); buf = ""; if (++sent >= 12) { await say(chatId, "… ro‘yxat uzun, qolgani qisqartirildi."); return; } }
    buf += l + "\n";
  }
  if (buf) await say(chatId, buf);
}

async function startYoutube(chatId: number, name: string) {
  const rows = await ordered();
  const left = rows.filter((r) => r.status !== "done");
  if (!left.length) { await say(chatId, rows.length ? "Hamma videolar allaqachon YouTube’da ✅" : "Avval videolarni forward qiling."); return; }
  const j = await job();
  if (j.state === "running") { await say(chatId, "Yuklash allaqachon ketmoqda. /holat — jarayon"); return; }
  if (!process.env.TG_API_ID || !process.env.TG_API_HASH)
    throw new UserError("Railway → OB-HAVO → web → Variables’da TG_API_ID va TG_API_HASH yo‘q. Ularni qo‘shing, keyin qayta /youtube yozing.");
  const yt = await youtube();
  if (yt.playlistWrite === false) throw new UserError("Google ulanishida playlist ruxsati berilmagan. Platformalar → YouTube → qayta ulab, barcha ruxsatlarni belgilang.");
  const playlists = await listYouTubePlaylists(yt.token, yt.account.external_id);
  if (!name) {
    const buttons = playlists.slice(0, 12).map((p: any) => [{ text: `${p.title} (${p.item_count})`, callback_data: `vi:pl:${p.id}` }]);
    await setJob({ pending: JSON.stringify({}) });
    await say(chatId, `Kanal: <b>${esc(yt.account.name.trim())}</b>\nYuklanadi: <b>${left.length}</b> ta video.\n\nPlaylistni tanlang yoki yangisini yarating:\n<code>/youtube Yangi playlist nomi</code>`,
      buttons.length ? { inline_keyboard: buttons } : undefined);
    return;
  }
  const existing = playlists.find((p: any) => p.title.trim().toLowerCase() === name.toLowerCase());
  await setJob({ pending: JSON.stringify(existing ? { playlist_id: existing.id, title: existing.title } : { title: name.slice(0, 150) }) });
  await askPrivacy(chatId, existing ? existing.title : name, !existing, left.length, yt.account.name.trim());
}

async function askPrivacy(chatId: number, title: string, isNew: boolean, count: number, channel: string) {
  await say(chatId, `Kanal: <b>${esc(channel)}</b>\nPlaylist: <b>${esc(title)}</b>${isNew ? " (yangi yaratiladi)" : ""}\nVideolar: <b>${count}</b> ta, forward qilingan tartibda.\n\nVideolar kimga ko‘rinsin?`, {
    inline_keyboard: [[{ text: "🌍 Hammaga (public)", callback_data: "vi:go:public" }], [{ text: "🔗 Havola orqali (unlisted)", callback_data: "vi:go:unlisted" }], [{ text: "🔒 Faqat men (private)", callback_data: "vi:go:private" }]],
  });
}

async function onCallback(chatId: number, data: string) {
  const [, action, value] = data.split(":");
  if (action === "noop") return;
  if (action === "clear") {
    const j = await job();
    if (j.state === "running") { await say(chatId, "Avval /toxtat qiling."); return; }
    const r = await pool.query("DELETE FROM tg_video_imports WHERE status<>'done' RETURNING id");
    await say(chatId, `🧹 ${r.rowCount} ta yuklanmagan video ro‘yxatdan olib tashlandi.`);
    return;
  }
  if (action === "pl") {
    const yt = await youtube();
    const p = (await listYouTubePlaylists(yt.token, yt.account.external_id)).find((x: any) => x.id === value);
    if (!p) { await say(chatId, "Playlist topilmadi."); return; }
    await setJob({ pending: JSON.stringify({ playlist_id: p.id, title: p.title }) });
    const left = (await ordered()).filter((r) => r.status !== "done").length;
    await askPrivacy(chatId, p.title, false, left, yt.account.name.trim());
    return;
  }
  if (action === "go" && ["public", "unlisted", "private"].includes(value)) {
    const j = await job();
    if (j.state === "running") { await say(chatId, "Yuklash allaqachon ketmoqda."); return; }
    const pending = j.pending || {};
    if (!pending.title) { await say(chatId, "Avval /youtube yozing."); return; }
    const yt = await youtube();
    let playlistId = pending.playlist_id;
    if (!playlistId) {
      const p = await createYouTubePlaylist(yt.token, yt.account.external_id, { title: pending.title, description: SITE_LINE, privacy: value as any });
      playlistId = p.id;
    }
    // Freeze titles now so the list and YouTube use the same numbering.
    const rows = await ordered();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.title) await pool.query("UPDATE tg_video_imports SET title=$2 WHERE id=$1", [r.id, titleFrom(r.caption, r.file_name, pending.title, i + 1)]);
    }
    await setJob({ state: "running", chat_id: chatId, account_id: yt.account.id, playlist_id: playlistId, playlist_title: pending.title, privacy: value, pending: "{}", resume_at: null, status_message_id: null });
    const left = rows.filter((r) => r.status !== "done").length;
    await say(chatId, `🚀 <b>Boshlandi.</b> ${left} ta video navbat bilan yuklanadi.\nPlaylist: https://www.youtube.com/playlist?list=${playlistId}\n\nHar video tayyor bo‘lganda yozaman. /holat — jarayon, /toxtat — to‘xtatish.`);
    kick();
  }
}

async function status(chatId: number) {
  const j = await job();
  const rows = await ordered();
  const done = rows.filter((r) => r.status === "done").length;
  const cur = rows.find((r) => r.status !== "done");
  const state: Record<string, string> = { idle: "kutmoqda", running: "yuklanmoqda", paused: "to‘xtatilgan", done: "tugagan" };
  await say(chatId, `Holat: <b>${state[j.state] || j.state}</b>\nYouTube’da: <b>${done}/${rows.length}</b>${cur ? `\nNavbatda: ${esc(cur.title || "—")}${cur.error ? `\nOxirgi xato: ${esc(cur.error)}` : ""}` : ""}${j.resume_at && new Date(j.resume_at) > new Date() ? `\nDavom etadi: ${new Date(j.resume_at).toLocaleString("uz-UZ", { timeZone: "Asia/Tashkent" })}` : ""}${j.playlist_id ? `\nPlaylist: https://www.youtube.com/playlist?list=${j.playlist_id}` : ""}`);
}

async function resume(chatId: number) {
  const j = await job();
  if (!j.playlist_id) { await say(chatId, "Avval /youtube bilan boshlang."); return; }
  await pool.query("UPDATE tg_video_imports SET status='new', attempts=0, error=NULL WHERE status='failed'");
  await setJob({ state: "running", resume_at: null, chat_id: chatId, limit_left: null });
  await say(chatId, "▶️ Davom etmoqda.");
  kick();
}

async function skip(chatId: number, arg: string) {
  const n = Number(arg);
  const rows = await ordered();
  const r = rows[n - 1];
  if (!n || !r) { await say(chatId, "Raqamni yozing: /otkaz 5"); return; }
  if (r.status === "done") { await say(chatId, "Bu video allaqachon YouTube’da."); return; }
  await pool.query("UPDATE tg_video_imports SET status='skipped' WHERE id=$1", [r.id]);
  await say(chatId, `⏭ ${n}. ${esc(r.title || "")} — o‘tkazib yuborildi. /davom — davom ettirish`);
}

// ---------------------------------------------------------------- MTProto download
let tgClient: Promise<any> | null = null;
async function telegramClient() {
  tgClient ||= (async () => {
    const apiId = Number(process.env.TG_API_ID), apiHash = process.env.TG_API_HASH;
    if (!apiId || !apiHash) throw new UserError("TG_API_ID / TG_API_HASH o‘rnatilmagan.");
    const saved = (await pool.query("SELECT session FROM tg_video_session WHERE id=1")).rows[0]?.session;
    let session = "";
    try { if (saved) session = unseal<{ s: string }>(saved).s; } catch { session = ""; }
    const client = new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 5, autoReconnect: true });
    client.setLogLevel(LogLevel.ERROR);
    await client.start({ botAuthToken: BOT_TOKEN! });
    const s = (client.session as any).save();
    await pool.query("INSERT INTO tg_video_session(id,session) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET session=EXCLUDED.session", [seal({ s })]);
    return client;
  })().catch((e) => { tgClient = null; throw e; });
  return tgClient;
}

async function downloadVideo(row: any, dest: string, progress: (pct: number) => void) {
  const client = await telegramClient();
  let location: any, dcId: number | undefined, size = Number(row.file_size || 0);
  try {
    const src = row.meta?.source;
    const res: any = src?.channel
      ? await client.invoke(new Api.channels.GetMessages({ channel: await client.getInputEntity(src.channel), id: [new Api.InputMessageID({ id: Number(src.post) })] }))
      : await client.invoke(new Api.messages.GetMessages({ id: [new Api.InputMessageID({ id: Number(row.message_id) })] }));
    const doc = res.messages?.[0]?.media?.document;
    if (doc instanceof Api.Document) {
      location = new Api.InputDocumentFileLocation({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: "" });
      dcId = doc.dcId;
      size = Number(doc.size.toString());
    }
  } catch (e) {
    console.warn("[tg-video] getMessages failed, using file_id", e instanceof Error ? e.message : e);
  }
  if (!location) {
    if (row.meta?.source?.channel) throw new Error(`Kanal posti topilmadi: ${row.meta.source.channel}/${row.meta.source.post}`);
    const f = decodeBotFileId(row.file_id);
    location = new Api.InputDocumentFileLocation({ id: returnBigInt(f.id.toString()), accessHash: returnBigInt(f.accessHash.toString()), fileReference: f.fileReference, thumbSize: "" });
    dcId = f.dcId;
  }
  const part = `${dest}.part`;
  let last = 0;
  await client.downloadFile(location, {
    dcId, fileSize: size ? returnBigInt(size) : undefined, outputFile: part,
    progressCallback: (done: any) => { const pct = size ? Math.floor((Number(done.toString()) / size) * 100) : 0; if (pct - last >= 5) { last = pct; progress(pct); } },
  } as any);
  const got = statSync(part).size;
  if (!got || (size && got !== size)) throw new Error(`Telegramdan to‘liq yuklanmadi (${fmtSize(got)} / ${fmtSize(size)})`);
  renameSync(part, dest);
  return got;
}

// ---------------------------------------------------------------- YouTube resumable upload
function ytReason(data: any): string {
  return data?.error?.errors?.[0]?.reason || data?.error?.status || "";
}
async function ytError(r: Response, where: string) {
  const data: any = await r.json().catch(() => ({}));
  const reason = ytReason(data);
  const e: any = new Error(`YouTube ${where}: ${data?.error?.message || r.status}${reason ? ` (${reason})` : ""}`);
  e.reason = reason; e.status = r.status;
  return e;
}
async function ytStart(token: string, size: number, mime: string, row: any, privacy: string) {
  const description = (row.meta?.description || [row.caption?.trim(), SITE_LINE].filter(Boolean).join("\n\n"))
    .replace(/\{playlist\}/g, row.playlist_url || "").replace(/[<>]/g, "").slice(0, 4900);
  const r = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=false", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Upload-Content-Length": String(size), "X-Upload-Content-Type": mime || "video/mp4" },
    body: JSON.stringify({
      snippet: { title: row.title, description, categoryId: "27" },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok || !r.headers.get("location")) throw await ytError(r, "sessiya");
  const u = new URL(r.headers.get("location")!);
  if (u.protocol !== "https:" || u.hostname !== "www.googleapis.com") throw new Error("YouTube sessiya manzili noto‘g‘ri");
  return u.href;
}
async function ytProbe(token: string, url: string, size: number): Promise<{ offset: number; video?: any; expired?: boolean }> {
  const r = await fetch(url, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Range": `bytes */${size}`, "Content-Length": "0" }, redirect: "manual", signal: AbortSignal.timeout(60000) });
  if (r.ok) return { offset: size, video: await r.json() };
  if (r.status === 308) { const range = r.headers.get("range"); return { offset: range ? Number(range.split("-")[1]) + 1 : 0 }; }
  if (r.status === 404 || r.status === 410) return { offset: 0, expired: true };
  throw await ytError(r, "sessiya holati");
}
async function ytUpload(token: string, url: string, file: string, size: number, progress: (pct: number) => void) {
  let { offset, video, expired } = await ytProbe(token, url, size);
  if (video) return video;
  if (expired) { const e: any = new Error("YouTube sessiyasi tugagan"); e.expired = true; throw e; }
  const fh = await open(file, "r");
  let lastPct = -1, retries = 0;
  try {
    while (offset < size) {
      const len = Math.min(CHUNK, size - offset), buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, offset);
      let r: Response;
      try {
        r = await fetch(url, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Range": `bytes ${offset}-${offset + len - 1}/${size}` }, body: buf, redirect: "manual", signal: AbortSignal.timeout(10 * 60000) });
      } catch (e) {
        if (++retries > 6) throw e;
        await new Promise((res) => setTimeout(res, 5000 * retries));
        ({ offset, video } = await ytProbe(token, url, size));
        if (video) return video;
        continue;
      }
      if (r.status === 308) {
        const range = r.headers.get("range");
        offset = range ? Number(range.split("-")[1]) + 1 : 0;
        retries = 0;
        const pct = Math.floor((offset / size) * 100);
        if (pct - lastPct >= 5) { lastPct = pct; progress(pct); }
        continue;
      }
      if (r.ok) return await r.json();
      if (r.status >= 500 || r.status === 429) {
        if (++retries > 6) throw await ytError(r, "yuklash");
        await new Promise((res) => setTimeout(res, 5000 * retries));
        ({ offset, video } = await ytProbe(token, url, size));
        if (video) return video;
        continue;
      }
      throw await ytError(r, "yuklash");
    }
    return (await ytProbe(token, url, size)).video;
  } finally {
    await fh.close();
  }
}

// ---------------------------------------------------------------- files, frames, covers
async function ensureFile(row: any, file: string, progress: (pct: number) => void): Promise<number> {
  mkdirSync(WORK_DIR, { recursive: true });
  if (existsSync(file)) return statSync(file).size;
  const free = await statfs("/tmp").then((s) => s.bavail * s.bsize).catch(() => Infinity);
  if (row.file_size && Number(row.file_size) + 300 * 1024 ** 2 > free) throw new UserError(`Serverda joy yetmaydi (${fmtSize(row.file_size)} kerak).`);
  await pool.query("UPDATE tg_video_imports SET status='downloading', updated_at=now() WHERE id=$1 AND status<>'done'", [row.id]);
  progress(0);
  return downloadVideo(row, file, progress);
}

async function saveFrame(row: any, file: string): Promise<Buffer> {
  const at = Number(row.meta?.cover?.frame_at ?? 4);
  const out = `${file}.frame.jpg`;
  await promisify(execFile)("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "3", out], { timeout: 60000 });
  const jpg = await readFile(out);
  unlinkSync(out);
  await pool.query("UPDATE tg_video_imports SET frame=$2 WHERE id=$1", [row.id, jpg]);
  return jpg;
}

async function renderCover(row: any): Promise<Buffer> {
  const c = row.meta?.cover;
  if (!c) throw new UserError("Muqova ma’lumoti yo‘q");
  return renderMiftahCover({
    level: c.level || "A1", section: c.section || "Tinglash va so‘zlashuv", bolim: Number(c.bolim) || 0, dars: String(c.dars),
    titleAr: c.title_ar || "", titleUz: c.title_uz || "", unitAr: c.unit_ar || "", frame: row.frame || undefined, color: c.color,
  });
}

// ---------------------------------------------------------------- admin api helpers
export async function adminItems() {
  await ensureVideoImportTables();
  const rows = (await pool.query(`SELECT id, sort, title, status, youtube_id, error, file_size, duration, meta, frame IS NOT NULL AS has_frame,
    left(caption, 300) AS caption, message_id FROM tg_video_imports WHERE status<>'skipped' ORDER BY sort NULLS LAST, chat_id, message_id`)).rows;
  return { job: await job(), items: rows };
}
export async function adminPatchItem(id: number, body: any) {
  await ensureVideoImportTables();
  const r = await pool.query(
    `UPDATE tg_video_imports SET title=COALESCE($2,title), sort=COALESCE($3,sort), meta = meta || COALESCE($4::jsonb,'{}'::jsonb), updated_at=now()
     WHERE id=$1 RETURNING id, sort, title, meta`,
    [id, typeof body.title === "string" ? body.title.replace(/[<>]/g, "").slice(0, 100) : null, Number.isInteger(body.sort) ? body.sort : null,
      body.meta && typeof body.meta === "object" ? JSON.stringify(body.meta) : null],
  );
  if (!r.rowCount) throw new UserError("Topilmadi");
  // Re-run the cover and playlist steps of an uploaded video; the video itself is never re-uploaded.
  if (body.requeue === true)
    await pool.query("UPDATE tg_video_imports SET status='new', attempts=0, error=NULL WHERE id=$1 AND status IN ('done','failed')", [id]);
  return r.rows[0];
}
const preparing = new Set<number>();
export async function adminPrepare(id: number) {
  await ensureVideoImportTables();
  const row = (await pool.query("SELECT * FROM tg_video_imports WHERE id=$1", [id])).rows[0];
  if (!row) throw new UserError("Topilmadi");
  if (preparing.has(id)) return { started: false, busy: true };
  preparing.add(id);
  void (async () => {
    try {
      const file = `${WORK_DIR}/${row.id}.bin`;
      await ensureFile(row, file, () => {});
      await pool.query("UPDATE tg_video_imports SET status='new' WHERE id=$1 AND status='downloading'", [id]);
      await saveFrame(row, file);
    } catch (e) {
      console.error("[tg-video] prepare", id, e);
      await pool.query("UPDATE tg_video_imports SET status='new', error=$2 WHERE id=$1", [id, e instanceof Error ? e.message : String(e)]);
    } finally {
      preparing.delete(id);
    }
  })();
  return { started: true };
}
export async function adminCover(id: number) {
  const row = (await pool.query("SELECT * FROM tg_video_imports WHERE id=$1", [id])).rows[0];
  if (!row) throw new UserError("Topilmadi");
  if (row.meta?.cover?.frame_at != null && row.frame && row.meta.cover.frame_at !== row.meta.frame_at_used) {
    /* frame_at changed: re-extract when the file is still on disk */
    const file = `${WORK_DIR}/${row.id}.bin`;
    if (existsSync(file)) {
      row.frame = await saveFrame(row, file);
      await pool.query("UPDATE tg_video_imports SET meta = meta || jsonb_build_object('frame_at_used', $2::numeric) WHERE id=$1", [id, row.meta.cover.frame_at]);
    }
  }
  return renderCover(row);
}
export async function adminFrame(id: number, at: number) {
  const file = `${WORK_DIR}/${id}.bin`;
  if (!existsSync(file)) {
    const row = (await pool.query("SELECT frame FROM tg_video_imports WHERE id=$1", [id])).rows[0];
    if (row?.frame) return row.frame as Buffer;
    throw new UserError("Video serverda yo‘q: avval /prepare");
  }
  const out = `${file}.peek.jpg`;
  await promisify(execFile)("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(Math.max(0, at)), "-i", file, "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "3", out], { timeout: 60000 });
  const jpg = await readFile(out);
  unlinkSync(out);
  return jpg;
}
// Imports video posts straight from a channel where this bot is an admin (no forwarding needed).
export async function adminImportChannel(body: { channel?: string; posts?: Array<{ post: number; sort?: number }> }) {
  await ensureVideoImportTables();
  const channel = String(body.channel || "").replace(/^@/, "");
  const posts = (body.posts || []).filter((p) => Number.isInteger(p.post) && p.post > 0).slice(0, 100);
  if (!/^[A-Za-z0-9_]{4,64}$/.test(channel) || !posts.length) throw new UserError("channel va posts kerak");
  const client = await telegramClient();
  const input: any = await client.getInputEntity(channel);
  const res: any = await client.invoke(new Api.channels.GetMessages({ channel: input, id: posts.map((p) => new Api.InputMessageID({ id: p.post })) }));
  const channelId = String(input.channelId ?? input.channel_id ?? "0");
  const out = [];
  for (const p of posts) {
    const msg = (res.messages || []).find((m: any) => Number(m.id) === p.post);
    const doc = msg?.media?.document;
    if (!doc || doc.className !== "Document" || !String(doc.mimeType || "").startsWith("video/")) {
      out.push({ post: p.post, ok: false, reason: msg ? `video emas (${msg.className}/${msg.media?.className || "-"}/${doc?.mimeType || "-"})` : "topilmadi" });
      continue;
    }
    const attr: any = doc.attributes.find((a: any) => a.className === "DocumentAttributeVideo");
    const r = await pool.query(
      `INSERT INTO tg_video_imports(chat_id,message_id,file_id,file_unique_id,file_size,duration,width,height,mime_type,file_name,caption,sort,meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,$10,$11,$12) ON CONFLICT (file_unique_id) DO UPDATE SET sort=COALESCE(EXCLUDED.sort, tg_video_imports.sort) RETURNING id`,
      [-Number(channelId), p.post, `channel:${channel}:${p.post}`, `channel:${channelId}:${p.post}`, Number(doc.size.toString()),
        attr ? Math.round(Number(attr.duration)) : null, attr?.w ?? null, attr?.h ?? null, doc.mimeType, msg.message || null,
        Number.isInteger(p.sort) ? p.sort : null, JSON.stringify({ source: { channel, post: p.post } })],
    );
    out.push({ post: p.post, ok: true, id: r.rows[0].id, mb: Math.round(Number(doc.size.toString()) / 1e6), sec: attr ? Math.round(Number(attr.duration)) : null,
      head: String(msg.message || "").replace(/\s+/g, " ").slice(0, 120) });
  }
  return out;
}

export async function adminCreatePlaylist(body: { title?: string; privacy?: string }) {
  const title = String(body.title || "").trim();
  if (!title) throw new UserError("title kerak");
  const privacy = ["public", "unlisted", "private"].includes(String(body.privacy)) ? String(body.privacy) : "unlisted";
  const yt = await youtube();
  const existing = (await listYouTubePlaylists(yt.token, yt.account.external_id)).find((p: any) => p.title.trim().toLowerCase() === title.toLowerCase());
  if (existing) return { playlist_id: existing.id, existed: true };
  try {
    return { playlist_id: (await createYouTubePlaylist(yt.token, yt.account.external_id, { title, description: SITE_LINE, privacy: privacy as any })).id };
  } catch (e: any) {
    const id = String(e?.message || "").match(/list=([A-Za-z0-9_-]+)/)?.[1];
    if (id) return { playlist_id: id, unconfirmed: true };
    throw e;
  }
}

export async function adminStart(body: { playlist_title?: string; playlist_id?: string; privacy?: string; limit?: number }) {
  await ensureVideoImportTables();
  const privacy = ["public", "unlisted", "private"].includes(String(body.privacy)) ? String(body.privacy) : "unlisted";
  if (!process.env.TG_API_ID || !process.env.TG_API_HASH) throw new UserError("TG_API_ID / TG_API_HASH o‘rnatilmagan");
  const yt = await youtube();
  let playlistId = body.playlist_id;
  let title = body.playlist_title?.trim() || "";
  if (!playlistId) {
    if (!title) throw new UserError("playlist_title kerak");
    const existing = (await listYouTubePlaylists(yt.token, yt.account.external_id)).find((p: any) => p.title.trim().toLowerCase() === title.toLowerCase());
    playlistId = existing ? existing.id : (await createYouTubePlaylist(yt.token, yt.account.external_id, { title, description: SITE_LINE, privacy: privacy as any })).id;
  }
  const admin = (await pool.query("SELECT telegram_id FROM tg_video_admins ORDER BY linked_at LIMIT 1")).rows[0];
  const rows = await ordered();
  for (let i = 0; i < rows.length; i++)
    if (!rows[i].title) await pool.query("UPDATE tg_video_imports SET title=$2 WHERE id=$1", [rows[i].id, titleFrom(rows[i].caption, rows[i].file_name, title, i + 1)]);
  await pool.query("UPDATE tg_video_imports SET status='new', attempts=0, error=NULL WHERE status='failed'");
  await setJob({ state: "running", chat_id: admin?.telegram_id ?? null, account_id: yt.account.id, playlist_id: playlistId, playlist_title: title || null,
    privacy, pending: "{}", resume_at: null, status_message_id: null, limit_left: body.limit && body.limit > 0 ? body.limit : null });
  kick();
  return { playlist_id: playlistId, privacy, limit: body.limit ?? null };
}

// ---------------------------------------------------------------- worker
let busy = false;
let statusEdit = { at: 0, text: "" };
async function progressMessage(text: string, force = false) {
  const j = await job();
  if (!j.chat_id) return;
  if (!force && (Date.now() - statusEdit.at < 15000 || text === statusEdit.text)) return;
  statusEdit = { at: Date.now(), text };
  try {
    if (j.status_message_id) {
      await bot("editMessageText", { chat_id: j.chat_id, message_id: Number(j.status_message_id), text, parse_mode: "HTML", disable_web_page_preview: true });
      return;
    }
  } catch { /* message too old or deleted: send a new one */ }
  const m = await say(j.chat_id, text);
  if (m?.message_id) await setJob({ status_message_id: m.message_id });
}

export function kick() { setTimeout(() => void tick(), 100); }

// ---------------------------------------------------------------- publishing (unlisted → public)
/** Miftahul Arobiyya levels that are published: their uploaded lessons become public on YouTube
 *  (videos and their playlists) and are listed for the Zamonaviy Ta'lim site. */
export const PUBLIC_LEVELS = ["A1", "A2", "B1"];
let publishResumeAt = 0;
let publishing = false;

/** Lessons of a published level, in book order, for the site. */
export async function publicMiftah(level: string) {
  await ensureVideoImportTables();
  if (!PUBLIC_LEVELS.includes(level)) return { level, lessons: [] };
  const rows = (await pool.query(
    `SELECT id, sort, title, youtube_id, duration, meta FROM tg_video_imports
      WHERE status='done' AND youtube_id IS NOT NULL AND meta->'cover'->>'level'=$1 ORDER BY sort NULLS LAST, chat_id, message_id`, [level])).rows;
  return {
    level,
    lessons: rows.map((r: any) => {
      const c = r.meta?.cover || {};
      return { youtube_id: r.youtube_id, title: r.title, duration: r.duration, playlist_id: r.meta?.playlist_id || null, section: c.section || "",
        bolim: Number(c.bolim) || 0, dars: String(c.dars ?? ""), title_ar: c.title_ar || "", title_uz: c.title_uz || "", unit_ar: c.unit_ar || "",
        public: !!r.meta?.public_at };
    }),
  };
}

async function ytJson(url: string, token: string, init: RequestInit = {}, where = "") {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw await ytError(r, where);
  return r.json();
}

/** Makes uploaded lessons of PUBLIC_LEVELS public (cheap: 50 units per video), then their playlists.
 *  Runs before uploads so the daily quota goes to publishing first; stops at the quota and resumes after the reset. */
export async function publishTick() {
  if (publishing || Date.now() < publishResumeAt) return;
  publishing = true;
  try {
    await ensureVideoImportTables();
    await pool.query("CREATE TABLE IF NOT EXISTS tg_video_public_playlists (playlist_id text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())");
    const rows = (await pool.query(
      `SELECT id, youtube_id, meta FROM tg_video_imports WHERE status='done' AND youtube_id IS NOT NULL
        AND meta->'cover'->>'level' = ANY($1) AND NOT (meta ? 'public_at') ORDER BY sort NULLS LAST, id`, [PUBLIC_LEVELS])).rows;
    const lists = (await pool.query(
      `SELECT DISTINCT meta->>'playlist_id' AS id FROM tg_video_imports WHERE meta->'cover'->>'level' = ANY($1) AND meta->>'playlist_id' IS NOT NULL
        AND meta->>'playlist_id' NOT IN (SELECT playlist_id FROM tg_video_public_playlists)`, [PUBLIC_LEVELS])).rows.map((r: any) => r.id as string);
    const account = await youtubeAccount();
    // Lessons uploaded under the job-wide playlist carry no playlist id: find the level's playlists by title.
    // Marker per set of levels: adding a level (A2) searches the playlists by title again.
    const named = (await pool.query("SELECT 1 FROM tg_video_public_playlists WHERE playlist_id = 'title:' || $1", [PUBLIC_LEVELS.join(",")])).rowCount === 0;
    if (named) {
      const all = await listYouTubePlaylists((await youtubeAccess(account)).token, account.external_id).catch(() => [] as any[]);
      for (const p of all as any[])
        if (/miftah/i.test(p.title || "") && PUBLIC_LEVELS.some((l) => new RegExp(`\\b${l}\\b`, "i").test(p.title || "")) && !lists.includes(p.id)) lists.push(p.id);
    }
    if (!rows.length && !lists.length) return;
    const token = (await youtubeAccess(account)).token;
    let made = 0;
    for (let i = 0; i < rows.length; i += 50) {
      const chunk = rows.slice(i, i + 50);
      const got = await ytJson(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${chunk.map((r: any) => r.youtube_id).join(",")}`, token, {}, "holat");
      const byId = new Map((got.items || []).map((v: any) => [v.id, v.status]));
      for (const row of chunk) {
        const st: any = byId.get(row.youtube_id);
        if (!st) continue; // deleted or not visible to this channel: left as is
        if (st.privacyStatus !== "public") {
          const { uploadStatus, failureReason, rejectionReason, madeForKids, ...keep } = st;
          await ytJson("https://www.googleapis.com/youtube/v3/videos?part=status", token, {
            method: "PUT", body: JSON.stringify({ id: row.youtube_id, status: { ...keep, privacyStatus: "public" } }) }, "ommaviy qilish");
          made++;
        }
        await pool.query(`UPDATE tg_video_imports SET meta = meta || jsonb_build_object('public_at', now()::text) WHERE id=$1`, [row.id]);
      }
    }
    // A playlist goes public once every lesson in it is public.
    // Only once no uploaded lesson of these levels is still unlisted.
    const pending = (await pool.query(
      `SELECT count(*)::int AS n FROM tg_video_imports WHERE meta->'cover'->>'level' = ANY($1) AND status='done' AND NOT (meta ? 'public_at')`,
      [PUBLIC_LEVELS])).rows[0].n;
    let madeLists = 0;
    for (const id of pending ? [] : lists) {
      const got = await ytJson(`https://www.googleapis.com/youtube/v3/playlists?part=snippet,status&id=${encodeURIComponent(id)}`, token, {}, "playlist");
      const p = got.items?.[0];
      if (p && p.status?.privacyStatus !== "public") {
        const { title, description, defaultLanguage } = p.snippet || {};
        await ytJson("https://www.googleapis.com/youtube/v3/playlists?part=snippet,status", token, {
          method: "PUT", body: JSON.stringify({ id, snippet: { title, description, ...(defaultLanguage ? { defaultLanguage } : {}) }, status: { privacyStatus: "public" } }) }, "playlist ommaviy");
        madeLists++;
      }
      await pool.query("INSERT INTO tg_video_public_playlists(playlist_id) VALUES ($1) ON CONFLICT DO NOTHING", [id]);
    }
    if (named && !pending) await pool.query("INSERT INTO tg_video_public_playlists(playlist_id) VALUES ('title:' || $1) ON CONFLICT DO NOTHING", [PUBLIC_LEVELS.join(",")]);
    if (made || madeLists) {
      const j = await job();
      await say(j.chat_id, `🌍 ${PUBLIC_LEVELS.join(", ")}: ${made} ta video${madeLists ? ` va ${madeLists} ta playlist` : ""} ommaviy qilindi.`);
    }
  } catch (e) {
    if (isQuotaError(e)) publishResumeAt = nextQuotaReset().getTime();
    else publishResumeAt = Date.now() + 30 * 60000;
    console.error("[tg-video] publish", e instanceof Error ? e.message : e);
  } finally {
    publishing = false;
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    await ensureVideoImportTables();
    await publishTick();
    for (;;) {
      const j = await job();
      if (j.state !== "running") return;
      if (j.resume_at && new Date(j.resume_at) > new Date()) return;
      const rows = await ordered();
      // Rows on hold (metadata not ready yet) wait; a row may carry its own playlist.
      const index = rows.findIndex((r) => r.status !== "done" && !r.meta?.hold);
      if (index < 0) {
        await setJob({ state: "done" });
        await say(j.chat_id, `🎉 <b>Tayyor!</b> ${rows.length} ta video YouTube’da.\nPlaylist: https://www.youtube.com/playlist?list=${j.playlist_id}`);
        return;
      }
      await processRow(j, rows[index], index + 1, rows.length);
    }
  } catch (e) {
    console.error("[tg-video] tick", e);
  } finally {
    busy = false;
  }
}

async function processRow(job: any, row: any, n: number, total: number) {
  const j = { ...job, playlist_id: row.meta?.playlist_id || job.playlist_id, privacy: row.meta?.privacy || job.privacy };
  const file = `${WORK_DIR}/${row.id}.bin`;
  const label = `<b>${n}/${total}</b> · ${esc(row.title || "")}`;
  try {
    mkdirSync(WORK_DIR, { recursive: true });
    const account = (await pool.query("SELECT * FROM media_accounts WHERE id=$1", [j.account_id])).rows[0];
    if (!account) throw new UserError("YouTube hisobi topilmadi. /youtube bilan qayta boshlang.");
    let videoId: string | null = row.youtube_id;
    row.playlist_url = `https://www.youtube.com/playlist?list=${j.playlist_id}`;
    row.frame = (await pool.query("SELECT frame FROM tg_video_imports WHERE id=$1", [row.id])).rows[0]?.frame || null;
    if (!videoId) {
      const size = await ensureFile(row, file, (p) => void progressMessage(`⬇️ ${label}\nTelegramdan olinmoqda… ${p}%`, p === 0));
      if (!row.frame && row.meta?.cover) row.frame = await saveFrame(row, file);
      let token = (await youtubeAccess(account)).token;
      let url = row.upload_url;
      if (!url) {
        url = await ytStart(token, size, row.mime_type, row, j.privacy || "unlisted");
        await pool.query("UPDATE tg_video_imports SET upload_url=$2, status='uploading', updated_at=now() WHERE id=$1", [row.id, url]);
      } else {
        await pool.query("UPDATE tg_video_imports SET status='uploading', updated_at=now() WHERE id=$1", [row.id]);
      }
      await progressMessage(`⬆️ ${label}\nYouTube’ga yuklanmoqda… 0%`, true);
      let video: any;
      try {
        video = await ytUpload(token, url, file, size, (p) => void progressMessage(`⬆️ ${label}\nYouTube’ga yuklanmoqda… ${p}%`));
      } catch (e: any) {
        if (!e.expired) throw e;
        token = (await youtubeAccess(account)).token;
        url = await ytStart(token, size, row.mime_type, row, j.privacy || "unlisted");
        await pool.query("UPDATE tg_video_imports SET upload_url=$2 WHERE id=$1", [row.id, url]);
        video = await ytUpload(token, url, file, size, (p) => void progressMessage(`⬆️ ${label}\nYouTube’ga yuklanmoqda… ${p}%`));
      }
      if (!video?.id) throw new Error("YouTube video identifikatorini qaytarmadi");
      videoId = video.id as string;
      await pool.query("UPDATE tg_video_imports SET youtube_id=$2, updated_at=now() WHERE id=$1", [row.id, videoId]);
    }
    // Cover: a failure never re-uploads the video; it is reported and the run goes on.
    let coverNote = "";
    if (row.meta?.cover && !row.meta?.thumb_set) {
      try {
        if (!row.frame && existsSync(file)) row.frame = await saveFrame(row, file);
        const jpg = await renderCover(row);
        const tk = (await youtubeAccess(account)).token;
        const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId!)}&uploadType=media`, {
          method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "image/jpeg" }, body: jpg, signal: AbortSignal.timeout(120000),
        });
        if (!r.ok) throw await ytError(r, "muqova");
        await pool.query("UPDATE tg_video_imports SET meta = meta || '{\"thumb_set\":true}'::jsonb WHERE id=$1", [row.id]);
      } catch (e) {
        // Out of API quota: keep the row (its video stays uploaded) and finish it after the reset.
        if (isQuotaError(e)) throw e;
        coverNote = `\n⚠️ Muqova qo‘yilmadi: ${esc(e instanceof Error ? e.message : String(e))}`;
        console.error("[tg-video] cover", row.id, e);
      }
    }
    // Playlist: appended in processing order.
    const token = (await youtubeAccess(account)).token;
    // YouTube shows a new playlist item a few seconds late: re-check before counting a failure.
    const state = row.pl_state || {};
    for (const delay of [0, 5000, 15000, 30000]) {
      if (delay) await new Promise((r) => setTimeout(r, delay));
      try {
        await attachYouTubePlaylist(token, { account_id: account.id, playlist_id: j.playlist_id }, account.external_id, videoId!, state,
          async (s) => { await pool.query("UPDATE tg_video_imports SET pl_state=$2 WHERE id=$1", [row.id, JSON.stringify(s)]); });
        break;
      } catch (e) {
        if (delay === 30000) throw e;
      }
    }
    await pool.query("UPDATE tg_video_imports SET status='done', error=NULL, upload_url=NULL, attempts=0, updated_at=now() WHERE id=$1", [row.id]);
    for (const f of [file, `${file}.part`]) if (existsSync(f)) unlinkSync(f);
    await progressMessage(`✅ ${label}\nhttps://youtu.be/${videoId}${coverNote}`, true);
    await setJob({ status_message_id: null });
    if (j.limit_left != null) {
      const left = Number(j.limit_left) - 1;
      await setJob(left > 0 ? { limit_left: left } : { limit_left: null, state: "paused" });
      if (left <= 0) await say(j.chat_id, "⏸ Sinov qismi tugadi. Tekshirib chiqing, so‘ng /davom — qolganlarini yuklash.");
    }
  } catch (e: any) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[tg-video] row", row.id, msg);
    const reason: string = e?.reason || "";
    if (isQuotaError(e)) {
      if (existsSync(file)) unlinkSync(file);
      await pool.query("UPDATE tg_video_imports SET status='new', upload_url=NULL, error=$2 WHERE id=$1", [row.id, msg]);
      // The channel upload cap is a rolling 24 h window; the API quota resets at midnight Pacific time.
      const at = /uploadLimitExceeded/i.test(reason + msg) ? new Date(Date.now() + 24 * 3600 * 1000 + 10 * 60000) : nextQuotaReset();
      await setJob({ resume_at: at, status_message_id: null });
      const done = (await pool.query("SELECT count(*)::int n FROM tg_video_imports WHERE status='done'")).rows[0].n;
      await say(j.chat_id, `⏸ YouTube kunlik limitiga yetildi (${done} ta yuklandi).\nErtaga ${at.toLocaleString("uz-UZ", { timeZone: "Asia/Tashkent", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })} da o‘zi davom etadi.`);
      return;
    }
    const flood = msg.match(/FLOOD_WAIT_?(\d+)|wait of (\d+) seconds/i);
    if (flood) {
      await setJob({ resume_at: new Date(Date.now() + (Number(flood[1] || flood[2]) + 5) * 1000) });
      return;
    }
    const attempts = row.attempts + 1;
    if (e instanceof UserError || attempts >= MAX_ATTEMPTS) {
      await pool.query("UPDATE tg_video_imports SET status='failed', attempts=$2, error=$3 WHERE id=$1", [row.id, attempts, msg]);
      await setJob({ state: "paused", status_message_id: null });
      await say(j.chat_id, `⚠️ ${label}\n${esc(msg)}\n\nYuklash to‘xtatildi (tartib buzilmasligi uchun).\n/davom — qayta urinish · /otkaz ${n} — shu videoni o‘tkazib yuborish`);
      return;
    }
    await pool.query("UPDATE tg_video_imports SET attempts=$2, error=$3 WHERE id=$1", [row.id, attempts, msg]);
    await setJob({ resume_at: new Date(Date.now() + 2 * 60000) });
  }
}

function isQuotaError(e: any) {
  const text = `${e?.reason || ""} ${e instanceof Error ? e.message : String(e)}`;
  return /uploadLimitExceeded|quotaExceeded|rateLimitExceeded|dailyLimitExceeded|YouTube limiti/i.test(text);
}
/** Next YouTube Data API quota reset (midnight America/Los_Angeles) plus a small margin. */
export function nextQuotaReset(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  const offset = Math.round((local - now.getTime()) / 3600000) * 3600000;
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day + 1) - offset + 15 * 60000);
}

export function startVideoImportWorker() {
  void ensureVideoImportTables()
    .then(() => pool.query("UPDATE tg_video_imports SET status='new' WHERE status IN ('downloading','uploading')"))
    .then(() => kick())
    .catch((e) => console.error("[tg-video] start", e));
  // Publishing also runs when no upload job is active.
  setTimeout(() => void publishTick(), 20000);
  setInterval(() => void publishTick(), 20 * 60000);
  setInterval(() => void tick(), 60000).unref();
}
