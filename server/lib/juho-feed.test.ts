import { test } from "node:test";
import assert from "node:assert/strict";

import { SERIES, adventuresFeed, contentsBody, juhoCaption } from "./juho-feed";

const raw = {
  total: 30,
  items: [
    { n: 1, youtubeId: "vOeTuKmW0MI", title: "Juho yo‘lni kesib o‘tadi", topicAr: "جُحَا وَعُبُورُ الطَّرِيقِ", level: "A2", summary: "Qisqa mazmun", words: 97, questions: 12, published: true, publishAt: "2026-12-21T05:00:00.000Z" },
    { n: 2, youtubeId: "7KCRl-9gz1U", title: "Juho hayvonot bog‘ida", topicAr: "جُحَا", level: "A2", words: 80, questions: 10, published: true, publishAt: "2026-12-25T05:00:00.000Z" },
    { n: 3, youtubeId: "MDZFbSmIFRM", title: "Tayyor emas", topicAr: "جُحَا", level: "A2", published: false, publishAt: "2026-12-28T05:00:00.000Z" },
    { n: 4, youtubeId: "yomon", title: "Noto‘g‘ri", topicAr: "x", published: true, publishAt: "2026-12-28T05:00:00.000Z" },
  ],
};

test("Juho sarguzashtlari: sayt faylidan feed — faqat tayyor darslar, chiqqanlari sanaga qarab", () => {
  const f = adventuresFeed(raw, Date.parse("2026-12-21T06:00:00.000Z"));
  assert.deepEqual(f.items.map((i) => i.n), [1, 2]);
  assert.deepEqual(f.published.map((i) => i.n), [1]);
  assert.equal(f.items[0].url, "https://www.zamonaviytalim.uz/juho/sarguzasht/1");
  assert.equal(f.items[0].play, true);
  assert.equal(f.items[0].test, null);
  assert.deepEqual(adventuresFeed(null).items, []);
});

test("Juho: har seriyaning o‘z nomi va teglari; grammatika izohi o‘zgarmagan", () => {
  const [grammar, adventures] = SERIES;
  assert.equal(grammar.key, "");
  assert.equal(adventures.key, "sarguzasht");
  const it = adventuresFeed(raw, 0).items[0];
  const g = juhoCaption(it, false);
  assert.match(g, /^🎬 <b>JUHO BILAN ARAB TILI · 1-dars<\/b>/);
  assert.match(g, /#juho #multik_dars #arab_tili$/);
  assert.ok(!g.includes("PDF"));
  const a = juhoCaption(it, false, adventures);
  assert.match(a, /^🎬 <b>JUHO SARGUZASHTLARI · 1-dars<\/b>/);
  assert.match(a, /#juho_sarguzashtlari #multik_dars #arab_tili$/);
  assert.ok(a.length <= 1024);
  assert.match(juhoCaption(it, true, adventures), /^🎬 <b>SINOV · JUHO SARGUZASHTLARI/);
});

test("Juho mundarijasi: kanal posti bor dars postga, bo‘lmasa saytga havola qiladi", () => {
  const f = adventuresFeed(raw, Date.parse("2026-12-26T00:00:00.000Z"));
  const text = contentsBody(SERIES[1], [...f.published], new Map([[1, "https://t.me/zamonaviymedia/9000"]]));
  assert.match(text, /^📚 <b>JUHO SARGUZASHTLARI — darslar mundarijasi<\/b>/);
  assert.ok(text.includes('1. <a href="https://t.me/zamonaviymedia/9000">'));
  assert.ok(text.includes('2. <a href="https://www.zamonaviytalim.uz/juho/sarguzasht/2">'));
  assert.ok(text.endsWith("#juho_sarguzashtlari_mundarija"));
});
