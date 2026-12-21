// «Juho bilan arab tili» — har yakshanba multik dars posti. Darslar TUBE-MENTOR'da tayyorlanadi (juho_series);
// bu modul har daqiqa uning ochiq feed'ini o'qiydi va vaqti kelgan darsni kanalga chiqaradi:
// muqova (multik kadri, raqam, mavzu) + izoh + «▶️ Darsni boshlash» / «📚 Mundarija» tugmalari,
// so'ng kanaldagi bitta mundarija xabarini yangi dars bilan tahrirlaydi. Sinov so'rovi bo'lsa — sinov kanaliga bir marta.
// Ikki nusxa (instance) ishlasa ham post bir marta chiqadi: juho_posts dagi noyob (n, chat, kind) yozuvi «egallash» vazifasini bajaradi.
//
// Ikki seriya bor (SERIES): «Juho bilan arab tili» (grammatika, TUBE-MENTOR feed'i) va «Juho sarguzashtlari»
// (saytdagi fayl: zamonaviytalim.uz/juho-yangi/index.json). Har seriyaning o'z muqova rangi, izohi va mundarijasi bor.
// Bazada ajratish: grammatika yozuvlari avvalgidek (kind = live | test:…, mundarija kaliti = chat),
// boshqa seriya — kind = <seriya>:live | <seriya>:test:…, mundarija kaliti = chat#<seriya>.
import { pool } from "../db";
import { tg, messageUrl } from "./weekly-tests";
import { renderJuhoCover } from "./juho-cover";
import { SERIES, contentsBody, contentsKey, juhoCaption, kindOf, type Feed, type FeedItem, type JuhoSeries } from "./juho-feed";

const CHANNEL = process.env.JUHO_CHANNEL || "@zamonaviymedia";

export async function ensureJuhoTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS juho_posts (
      id SERIAL PRIMARY KEY, n INTEGER NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sending', message_id INTEGER, url TEXT, error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ, UNIQUE (n, chat, kind));
    CREATE TABLE IF NOT EXISTS juho_contents (chat TEXT PRIMARY KEY, message_id INTEGER NOT NULL, url TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
}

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

const keyboard = (lessonUrl: string, contentsUrl: string) => ({
  inline_keyboard: [[{ text: "▶️ Darsni boshlash", url: lessonUrl }], [{ text: "📚 Mundarija", url: contentsUrl }]],
});

/** Kanal mundarijasi: faqat shu seriyaning postlari (grammatika — kind = live | test:…, boshqa seriya — <seriya>:live | <seriya>:test:…). */
async function contentsText(s: JuhoSeries, chat: string, entries: { n: number; title: string; topicAr: string; url: string }[]) {
  const posts = new Map<number, string>(
    (await pool.query(
      "SELECT n, url FROM juho_posts WHERE chat=$1 AND status='sent' AND url IS NOT NULL AND (kind=$2 OR kind LIKE $3) ORDER BY sent_at",
      [chat, kindOf(s, "live"), kindOf(s, "test:") + "%"],
    )).rows.map((r: any) => [r.n, r.url]),
  );
  return contentsBody(s, entries, posts);
}

async function upsertContents(key: string, chat: string, text: string): Promise<string> {
  const cur = (await pool.query("SELECT message_id, url FROM juho_contents WHERE chat=$1", [key])).rows[0];
  if (cur) {
    try {
      await tg("editMessageText", { chat_id: chat, message_id: cur.message_id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
      await pool.query("UPDATE juho_contents SET updated_at=now() WHERE chat=$1", [key]);
      return cur.url;
    } catch (e: any) {
      if (/not modified/i.test(String(e?.message))) return cur.url;
      // Xabar o'chirilgan bo'lsa — yangisi yuboriladi.
    }
  }
  const m = await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  const url = messageUrl(m.chat, m.message_id);
  await pool.query("INSERT INTO juho_contents(chat,message_id,url) VALUES($1,$2,$3) ON CONFLICT(chat) DO UPDATE SET message_id=EXCLUDED.message_id, url=EXCLUDED.url, updated_at=now()", [key, m.message_id, url]);
  return url;
}

async function deliver(s: JuhoSeries, it: FeedItem, feed: Feed, chat: string, baseKind: string) {
  const kind = kindOf(s, baseKind);
  const claim = (await pool.query("INSERT INTO juho_posts(n,chat,kind) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [it.n, chat, kind])).rows[0];
  if (!claim) return;
  const test = baseKind !== "live";
  try {
    const cover = await renderJuhoCover({ n: it.n, title: it.title, topicAr: it.topicAr, level: it.level, words: it.words, questions: it.questions, play: !!it.play, kicker: s.label, theme: s.theme,
      dateText: dateText(test ? new Date() : new Date(it.publishAt)), thumb: await thumb(it.youtubeId) });
    const form = new FormData();
    form.set("chat_id", chat);
    form.set("caption", juhoCaption(it, test, s));
    form.set("parse_mode", "HTML");
    form.set("reply_markup", JSON.stringify(keyboard(it.url, s.list)));
    form.set("photo", new Blob([cover], { type: "image/jpeg" }), `juho-${s.key || "g"}-${it.n}.jpg`);
    const msg = await tg("sendPhoto", form);
    const url = messageUrl(msg.chat, msg.message_id);
    await pool.query("UPDATE juho_posts SET status='sent', message_id=$2, url=$3, sent_at=now() WHERE id=$1", [claim.id, msg.message_id, url]);
    // Mundarija: chiqqan darslar + shu dars (sinovda hali «chiqmagan» bo'lishi mumkin).
    const entries = [...feed.published.filter((e) => e.n !== it.n), { n: it.n, title: it.title, topicAr: it.topicAr, url: it.url }];
    const contentsUrl = await upsertContents(contentsKey(s, chat), chat, await contentsText(s, chat, entries));
    await tg("editMessageReplyMarkup", { chat_id: chat, message_id: msg.message_id, reply_markup: keyboard(it.url, contentsUrl) }).catch(() => undefined);
    console.log(`✓ Juho ${s.key || "grammatika"} ${it.n} (${kind}) → ${chat}`);
  } catch (e: any) {
    const sent = (await pool.query("SELECT message_id FROM juho_posts WHERE id=$1", [claim.id])).rows[0]?.message_id;
    if (sent) await pool.query("UPDATE juho_posts SET error=$2 WHERE id=$1", [claim.id, String(e?.message || e).slice(0, 500)]);
    // Post chiqmagan bo'lsa — keyingi daqiqada qayta urinish uchun egallash bekor qilinadi.
    else await pool.query("DELETE FROM juho_posts WHERE id=$1", [claim.id]);
    console.error(`✗ Juho ${s.key || "grammatika"} ${it.n} (${kind}) yuborilmadi:`, e?.message || e);
  }
}

let running = false;
async function tick() {
  if (running || process.env.JUHO_ENABLED === "false") return;
  running = true;
  try {
    // Seriyalar bir-biriga bog'liq emas: birining feed'i ochilmasa, ikkinchisi baribir chiqadi.
    for (const s of SERIES) {
      try {
        const feed = await s.feed();
        if (!feed) continue;
        const now = Date.now();
        for (const it of feed.items) {
          const at = new Date(it.publishAt).getTime();
          if (at <= now && at > now - 6 * 3600e3) await deliver(s, it, feed, CHANNEL, "live");
          if (it.test?.chat && it.test.request) await deliver(s, it, feed, it.test.chat, `test:${it.test.request}`);
        }
      } catch (e: any) {
        console.error(`Juho ${s.key || "grammatika"} feed:`, e?.message || e);
      }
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
