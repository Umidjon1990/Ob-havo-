// «Juho bilan arab tili» — har yakshanba multik dars posti. Darslar TUBE-MENTOR'da tayyorlanadi (juho_series);
// bu modul har daqiqa uning ochiq feed'ini o'qiydi va vaqti kelgan darsni kanalga chiqaradi:
// muqova (multik kadri, raqam, mavzu) + izoh + «▶️ Darsni boshlash» / «📚 Mundarija» tugmalari,
// so'ng kanaldagi bitta mundarija xabarini yangi dars bilan tahrirlaydi. Sinov so'rovi bo'lsa — sinov kanaliga bir marta.
// Ikki nusxa (instance) ishlasa ham post bir marta chiqadi: juho_posts dagi noyob (n, chat, kind) yozuvi «egallash» vazifasini bajaradi.
import { pool } from "../db";
import { tg, messageUrl } from "./weekly-tests";
import { renderJuhoCover } from "./juho-cover";

const TUBE = (process.env.TUBE_MENTOR_URL || "https://tube-mentor-production.up.railway.app").replace(/\/$/, "");
const CHANNEL = process.env.JUHO_CHANNEL || "@zamonaviymedia";
const SITE_LIST = "https://www.zamonaviytalim.uz/juho";

interface FeedItem {
  n: number; lessonId: number; youtubeId: string; title: string; topicAr: string; level: string; summary: string;
  publishAt: string; url: string; words: number; questions: number; test: { chat: string; request: string } | null;
  /** Sodda format (Ko'r → Qoida → O'yin): words — so'z boyligi, questions — o'yinlar soni. */
  play?: boolean;
}
interface Feed { now: string; items: FeedItem[]; published: { n: number; title: string; topicAr: string; url: string }[] }

export async function ensureJuhoTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS juho_posts (
      id SERIAL PRIMARY KEY, n INTEGER NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sending', message_id INTEGER, url TEXT, error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ, UNIQUE (n, chat, kind));
    CREATE TABLE IF NOT EXISTS juho_contents (chat TEXT PRIMARY KEY, message_id INTEGER NOT NULL, url TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"];
const DAYS = ["yakshanba", "dushanba", "seshanba", "chorshanba", "payshanba", "juma", "shanba"];
function dateText(at: Date) {
  const t = new Date(at.getTime() + 5 * 3600e3);
  return `${t.getUTCDate()}-${MONTHS[t.getUTCMonth()]}, ${DAYS[t.getUTCDay()]}`;
}

async function thumb(id: string): Promise<Buffer | null> {
  for (const q of ["maxresdefault", "sddefault", "hqdefault"]) {
    try {
      const r = await fetch(`https://i.ytimg.com/vi/${id}/${q}.jpg`, { signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        const b = Buffer.from(await r.arrayBuffer());
        if (b.length > 5000) return b;
      }
    } catch {}
  }
  return null;
}

export function juhoCaption(it: FeedItem, test: boolean) {
  return [
    `🎬 <b>${test ? "SINOV · " : ""}JUHO BILAN ARAB TILI · ${it.n}-dars</b>`,
    `<b>${esc(it.title)}</b> — ${esc(it.topicAr)}`,
    "",
    esc(it.summary),
    "",
    "▶️ Multik — arabcha subtitr va o‘zbekcha tarjima bilan",
    ...(it.play
      ? ["📘 Bugungi qoida — multikdan misollar bilan", `🎮 ${it.questions} ta tez o‘yin · 📖 So‘z boyligi: ${it.words} ta so‘z`, `Daraja: ${esc(it.level)} · telefonda ham qulay`]
      : [`🔤 ${it.words} ta so‘z · ✍️ ${it.questions} ta mashq · Daraja: ${esc(it.level)}`]),
    "Ro‘yxatdan o‘tish shart emas — tugmani bosing va o‘rganing.",
    "",
    "#juho #multik_dars #arab_tili",
  ].join("\n").slice(0, 1024);
}
const keyboard = (lessonUrl: string, contentsUrl: string) => ({
  inline_keyboard: [[{ text: "▶️ Darsni boshlash", url: lessonUrl }], [{ text: "📚 Mundarija", url: contentsUrl }]],
});

/** Kanal mundarijasi: har dars — shu kanaldagi postiga (bo'lmasa — saytdagi darsga) havola. */
async function contentsText(chat: string, entries: { n: number; title: string; topicAr: string; url: string }[]) {
  const posts = new Map<number, string>(
    (await pool.query("SELECT n, url FROM juho_posts WHERE chat=$1 AND status='sent' AND url IS NOT NULL ORDER BY sent_at", [chat])).rows.map((r: any) => [r.n, r.url]),
  );
  const lines = entries
    .sort((a, b) => a.n - b.n)
    .map((e) => `${e.n}. <a href="${posts.get(e.n) || e.url}">${esc(e.title)}</a> — ${esc(e.topicAr)}`);
  return [
    "📚 <b>JUHO BILAN ARAB TILI — darslar mundarijasi</b>",
    "Har yakshanba yangi multik dars: Juho va Huma bilan arab tili grammatikasi.",
    "",
    ...lines,
    "",
    `🌐 Barcha darslar saytda: <a href="${SITE_LIST}">zamonaviytalim.uz/juho</a>`,
    "#juho_mundarija",
  ].join("\n").slice(0, 4000);
}

async function upsertContents(chat: string, text: string): Promise<string> {
  const cur = (await pool.query("SELECT message_id, url FROM juho_contents WHERE chat=$1", [chat])).rows[0];
  if (cur) {
    try {
      await tg("editMessageText", { chat_id: chat, message_id: cur.message_id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
      await pool.query("UPDATE juho_contents SET updated_at=now() WHERE chat=$1", [chat]);
      return cur.url;
    } catch (e: any) {
      if (/not modified/i.test(String(e?.message))) return cur.url;
      // Xabar o'chirilgan bo'lsa — yangisi yuboriladi.
    }
  }
  const m = await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  const url = messageUrl(m.chat, m.message_id);
  await pool.query("INSERT INTO juho_contents(chat,message_id,url) VALUES($1,$2,$3) ON CONFLICT(chat) DO UPDATE SET message_id=EXCLUDED.message_id, url=EXCLUDED.url, updated_at=now()", [chat, m.message_id, url]);
  return url;
}

async function deliver(it: FeedItem, feed: Feed, chat: string, kind: string) {
  const claim = (await pool.query("INSERT INTO juho_posts(n,chat,kind) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [it.n, chat, kind])).rows[0];
  if (!claim) return;
  const test = kind !== "live";
  try {
    const cover = await renderJuhoCover({ n: it.n, title: it.title, topicAr: it.topicAr, level: it.level, words: it.words, questions: it.questions, play: !!it.play,
      dateText: dateText(test ? new Date() : new Date(it.publishAt)), thumb: await thumb(it.youtubeId) });
    const form = new FormData();
    form.set("chat_id", chat);
    form.set("caption", juhoCaption(it, test));
    form.set("parse_mode", "HTML");
    form.set("reply_markup", JSON.stringify(keyboard(it.url, SITE_LIST)));
    form.set("photo", new Blob([cover], { type: "image/jpeg" }), `juho-${it.n}.jpg`);
    const msg = await tg("sendPhoto", form);
    const url = messageUrl(msg.chat, msg.message_id);
    await pool.query("UPDATE juho_posts SET status='sent', message_id=$2, url=$3, sent_at=now() WHERE id=$1", [claim.id, msg.message_id, url]);
    // Mundarija: chiqqan darslar + shu dars (sinovda hali «chiqmagan» bo'lishi mumkin).
    const entries = [...feed.published.filter((e) => e.n !== it.n), { n: it.n, title: it.title, topicAr: it.topicAr, url: it.url }];
    const contentsUrl = await upsertContents(chat, await contentsText(chat, entries));
    await tg("editMessageReplyMarkup", { chat_id: chat, message_id: msg.message_id, reply_markup: keyboard(it.url, contentsUrl) }).catch(() => undefined);
    console.log(`✓ Juho ${it.n} (${kind}) → ${chat}`);
  } catch (e: any) {
    const sent = (await pool.query("SELECT message_id FROM juho_posts WHERE id=$1", [claim.id])).rows[0]?.message_id;
    if (sent) await pool.query("UPDATE juho_posts SET error=$2 WHERE id=$1", [claim.id, String(e?.message || e).slice(0, 500)]);
    // Post chiqmagan bo'lsa — keyingi daqiqada qayta urinish uchun egallash bekor qilinadi.
    else await pool.query("DELETE FROM juho_posts WHERE id=$1", [claim.id]);
    console.error(`✗ Juho ${it.n} (${kind}) yuborilmadi:`, e?.message || e);
  }
}

let running = false;
async function tick() {
  if (running || process.env.JUHO_ENABLED === "false") return;
  running = true;
  try {
    const r = await fetch(`${TUBE}/api/public/juho-feed`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return;
    const feed = (await r.json()) as Feed;
    const now = Date.now();
    for (const it of feed.items) {
      const at = new Date(it.publishAt).getTime();
      if (at <= now && at > now - 6 * 3600e3) await deliver(it, feed, CHANNEL, "live");
      if (it.test?.chat && it.test.request) await deliver(it, feed, it.test.chat, `test:${it.test.request}`);
    }
  } finally {
    running = false;
  }
}

export function startJuhoScheduler() {
  void ensureJuhoTables()
    .catch((e) => console.error("Juho jadvallari:", e?.message || e))
    .then(() => {
      setTimeout(() => tick().catch((e) => console.error("Juho tick:", e?.message || e)), 20000);
      setInterval(() => tick().catch((e) => console.error("Juho tick:", e?.message || e)), 60000);
    });
}
