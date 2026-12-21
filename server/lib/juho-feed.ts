// «Juho» multik darslari: seriyalar, feed va post matnlari (bazasiz, Telegram'siz — alohida sinaladi).
// Yuborish va jadval — juho-posts.ts da.
const TUBE = (process.env.TUBE_MENTOR_URL || "https://tube-mentor-production.up.railway.app").replace(/\/$/, "");
const SITE = "https://www.zamonaviytalim.uz";
const ADVENTURES_FEED = process.env.JUHO_ADVENTURES_FEED || `${SITE}/juho-yangi/index.json`;

export interface FeedItem {
  n: number; lessonId: number; youtubeId: string; title: string; topicAr: string; level: string; summary: string;
  publishAt: string; url: string; words: number; questions: number; test: { chat: string; request: string } | null;
  /** Sodda format (Ko'r → Qoida → O'yin): words — so'z boyligi, questions — o'yinlar soni. */
  play?: boolean;
}
export interface Feed { now: string; items: FeedItem[]; published: { n: number; title: string; topicAr: string; url: string }[] }

export interface JuhoSeries {
  /** Bazadagi belgi: "" — grammatika (eski yozuvlar o'zgarmaydi). */
  key: string;
  label: string;
  list: string;
  listText: string;
  theme: "night" | "sunset";
  contentsLead: string;
  tags: string;
  contentsTag: string;
  feed: () => Promise<Feed | null>;
}

/** «Juho sarguzashtlari» mundarijasi — saytdagi fayl; chiqqan darslar sanasiga qarab shu yerda hisoblanadi. */
export function adventuresFeed(raw: any, now = Date.now()): Feed {
  const items: FeedItem[] = (Array.isArray(raw?.items) ? raw.items : [])
    .filter((x: any) => x && x.published && Number.isInteger(x.n) && typeof x.publishAt === "string" && /^[\w-]{11}$/.test(String(x.youtubeId)))
    .map((x: any) => ({
      n: x.n, lessonId: 0, youtubeId: x.youtubeId, title: String(x.title), topicAr: String(x.topicAr), level: String(x.level || ""), summary: String(x.summary || ""),
      publishAt: x.publishAt, url: `${SITE}/juho/sarguzasht/${x.n}`, words: Number(x.words) || 0, questions: Number(x.questions) || 0, play: true,
      test: x.test?.chat && x.test?.request ? { chat: String(x.test.chat), request: String(x.test.request) } : null,
    }));
  return {
    now: new Date(now).toISOString(),
    items,
    published: items.filter((i) => new Date(i.publishAt).getTime() <= now).map((i) => ({ n: i.n, title: i.title, topicAr: i.topicAr, url: i.url })),
  };
}

async function getJson(url: string): Promise<any | null> {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { "Cache-Control": "no-cache" } });
  return r.ok ? r.json() : null;
}

export const SERIES: JuhoSeries[] = [
  {
    key: "", label: "JUHO BILAN ARAB TILI", list: `${SITE}/juho`, listText: "zamonaviytalim.uz/juho", theme: "night",
    contentsLead: "Har yakshanba yangi multik dars: Juho va Huma bilan arab tili grammatikasi.",
    tags: "#juho #multik_dars #arab_tili", contentsTag: "#juho_mundarija",
    feed: () => getJson(`${TUBE}/api/public/juho-feed`),
  },
  {
    key: "sarguzasht", label: "JUHO SARGUZASHTLARI", list: `${SITE}/multiklar/juho-sarguzashtlari`, listText: "zamonaviytalim.uz/multiklar", theme: "sunset",
    contentsLead: "Har dushanba va juma yangi multik dars: Juho va eshagi bizning zamonda.",
    tags: "#juho_sarguzashtlari #multik_dars #arab_tili", contentsTag: "#juho_sarguzashtlari_mundarija",
    // Fayl saytda uzoq muddat keshlanishi mumkin — har daqiqa yangi manzil bilan so'raladi.
    feed: async () => {
      const raw = await getJson(`${ADVENTURES_FEED}?t=${Math.floor(Date.now() / 60000)}`);
      return raw ? adventuresFeed(raw) : null;
    },
  },
];
export const kindOf = (s: JuhoSeries, kind: string) => (s.key ? `${s.key}:${kind}` : kind);
export const contentsKey = (s: JuhoSeries, chat: string) => (s.key ? `${chat}#${s.key}` : chat);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function juhoCaption(it: FeedItem, test: boolean, s: JuhoSeries = SERIES[0]) {
  return [
    `🎬 <b>${test ? "SINOV · " : ""}${s.label} · ${it.n}-dars</b>`,
    `<b>${esc(it.title)}</b> — ${esc(it.topicAr)}`,
    "",
    esc(it.summary),
    "",
    "▶️ Multik — arabcha subtitr va o‘zbekcha tarjima bilan",
    ...(it.play
      ? ["📘 Bugungi qoida — multikdan misollar bilan", `🎮 ${it.questions} ta tez o‘yin · 📖 So‘z boyligi: ${it.words} ta so‘z${s.key ? " (PDF bilan)" : ""}`, `Daraja: ${esc(it.level)} · telefonda ham qulay`]
      : [`🔤 ${it.words} ta so‘z · ✍️ ${it.questions} ta mashq · Daraja: ${esc(it.level)}`]),
    "Ro‘yxatdan o‘tish shart emas — tugmani bosing va o‘rganing.",
    "",
    s.tags,
  ].join("\n").slice(0, 1024);
}

/** Kanal mundarijasi matni: har dars — shu kanaldagi postiga (posts), bo'lmasa — saytdagi darsga havola. */
export function contentsBody(s: JuhoSeries, entries: { n: number; title: string; topicAr: string; url: string }[], posts: Map<number, string>) {
  const lines = entries
    .sort((a, b) => a.n - b.n)
    .map((e) => `${e.n}. <a href="${posts.get(e.n) || e.url}">${esc(e.title)}</a> — ${esc(e.topicAr)}`);
  return [
    `📚 <b>${s.label} — darslar mundarijasi</b>`,
    s.contentsLead,
    "",
    ...lines,
    "",
    `🌐 Barcha darslar saytda: <a href="${s.list}">${s.listText}</a>`,
    s.contentsTag,
  ].join("\n").slice(0, 4000);
}

