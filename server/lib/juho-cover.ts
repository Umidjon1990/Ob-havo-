// «Juho bilan arab tili» posti uchun muqova (1080×1350, kod bilan chiziladi — har darsda bir xil uslub,
// faqat raqam, mavzu, multik kadri va sana o'zgaradi). Multik kadri — YouTube muqovasi (havola bilan birga beriladi).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const runtimeRequire = createRequire(join(process.cwd(), "package.json"));
const b64 = (p: string) => readFileSync(p).toString("base64");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface JuhoCoverInput {
  n: number;
  title: string; // o'zbekcha mavzu
  topicAr: string;
  level: string;
  words: number;
  questions: number;
  /** Sodda format: questions — o'yinlar soni. */
  play?: boolean;
  dateText: string;
  thumb?: Buffer | null; // YouTube kadri (jpeg)
  /** Seriya nomi (muqovadagi katta yozuv). Berilmasa — «JUHO BILAN ARAB TILI». */
  kicker?: string;
  /** Seriya rangi: night — binafsha tun (grammatika), sunset — to'q sariq (sarguzashtlar). */
  theme?: "night" | "sunset";
}

export function juhoCoverHtml(i: JuhoCoverInput): string {
  const arabic = b64(join(process.cwd(), "server/assets/fonts/NotoNaskhArabic-Regular.ttf"));
  const f = (w: number) => b64(runtimeRequire.resolve(`@fontsource/noto-sans/files/noto-sans-latin-ext-${w}-normal.woff2`));
  const logo = b64(join(process.cwd(), "server/assets/zt-logo.png"));
  const thumb = i.thumb ? `<img class="shot" src="data:image/jpeg;base64,${i.thumb.toString("base64")}" alt="">` : `<div class="shot empty"></div>`;
  const long = i.title.length > 26;
  const kicker = i.kicker || "JUHO BILAN ARAB TILI";
  // Rang to'plami: fon, urg'u (yozuv va raqam), to'q rang (raqam matni, tugmalar foni).
  const c = i.theme === "sunset"
    ? { bg: "radial-gradient(120% 70% at 50% 108%,#FFD27A 0,#F08A2C 36%,transparent 64%),linear-gradient(180deg,#4A1B05 0,#8C3A0A 55%,#C2570F 100%)", dune: "#FFC56B", accent: "#FFD9A0", deep: "#4A1B05", chip: "rgba(58,20,3,.55)", play: "rgba(74,27,5,.72)" }
    : { bg: "radial-gradient(120% 70% at 50% 108%,#F2A65A 0,#C2566B 34%,transparent 62%),linear-gradient(180deg,#1C1440 0,#33205E 58%,#5A2A6B 100%)", dune: "#E9A15D", accent: "#F6C98B", deep: "#2A1A4F", chip: "rgba(28,20,64,.55)", play: "rgba(28,20,64,.72)" };
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>
@font-face{font-family:Ar;src:url(data:font/ttf;base64,${arabic})}
@font-face{font-family:L;font-weight:600;src:url(data:font/woff2;base64,${f(600)})}
@font-face{font-family:L;font-weight:800;src:url(data:font/woff2;base64,${f(800)})}
@font-face{font-family:L;font-weight:900;src:url(data:font/woff2;base64,${f(900)})}
*{box-sizing:border-box;margin:0}
body{width:1080px;height:1350px;overflow:hidden;font-family:L,sans-serif;color:#FFF6E5;position:relative;
 background:${c.bg}}
.stars{position:absolute;inset:0;opacity:.55;background-image:
 radial-gradient(2px 2px at 12% 14%,#fff,transparent),radial-gradient(2px 2px at 78% 9%,#fff,transparent),radial-gradient(1.5px 1.5px at 40% 22%,#fff,transparent),
 radial-gradient(1.5px 1.5px at 88% 30%,#fff,transparent),radial-gradient(2px 2px at 25% 35%,#fff,transparent),radial-gradient(1.5px 1.5px at 62% 6%,#fff,transparent)}
.dune{position:absolute;left:-10%;right:-10%;bottom:-120px;height:360px;border-radius:50% 50% 0 0;background:${c.dune};opacity:.35}
.wrap{position:relative;height:100%;padding:64px 72px;display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:20px}
header img{width:88px;height:88px;border-radius:50%;background:#FFF6E5;padding:4px}
header b{display:block;font-weight:900;font-size:31px;letter-spacing:1px}
header span{display:block;font-weight:600;font-size:22px;color:${c.accent};margin-top:3px}
.kicker{margin-top:54px;display:flex;align-items:center;justify-content:space-between}
.kicker b{font-weight:900;font-size:34px;letter-spacing:${kicker.length > 20 ? 3 : 5}px;color:${c.accent}}
.num{background:${c.accent};color:${c.deep};border-radius:999px;padding:12px 30px;font-weight:900;font-size:40px}
.frame{margin-top:30px;position:relative;border-radius:34px;padding:12px;background:rgba(255,246,229,.12);box-shadow:0 30px 60px -20px rgba(10,5,30,.7)}
.shot{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:26px;background:${c.deep}}
.play{position:absolute;left:50%;top:50%;width:140px;height:140px;margin:-70px 0 0 -70px;border-radius:50%;background:${c.play};display:grid;place-items:center;border:5px solid #FFF6E5}
.play i{display:block;width:0;height:0;border-left:46px solid #FFF6E5;border-top:29px solid transparent;border-bottom:29px solid transparent;margin-left:12px}
h1{margin-top:44px;font-weight:900;font-size:${long ? 64 : 80}px;line-height:1.02;letter-spacing:-1px}
.ar{margin-top:16px;font-family:Ar;font-size:62px;direction:rtl;text-align:right;color:#FFF6E5}
footer{margin-top:auto;display:flex;gap:16px;flex-wrap:wrap;align-items:center}
footer span{border-radius:999px;padding:14px 26px;font-weight:800;font-size:27px;background:${c.chip};border:2px solid rgba(255,246,229,.25)}
footer .date{background:#FFF6E5;color:${c.deep};border-color:#FFF6E5;margin-left:auto}
</style></head><body><div class="stars"></div><div class="dune"></div>
<div class="wrap">
 <header><img src="data:image/png;base64,${logo}" alt=""><div><b>ZAMONAVIY TA’LIM</b><span>Arab tili · multik darslar</span></div></header>
 <div class="kicker"><b>${esc(kicker)}</b><span class="num">${i.n}-dars</span></div>
 <div class="frame">${thumb}<div class="play"><i></i></div></div>
 <h1>${esc(i.title)}</h1>
 <div class="ar">${esc(i.topicAr)}</div>
 <footer><span>${esc(i.level)}</span><span>${i.words} so‘z</span><span>${i.questions} ${i.play ? "o‘yin" : "mashq"}</span><span class="date">${esc(i.dateText)}</span></footer>
</div></body></html>`;
}

export async function renderJuhoCover(input: JuhoCoverInput): Promise<Buffer> {
  const chromium = (await import("@sparticuz/chromium")).default;
  const puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1350, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on("request", (r) => (/^(data:|about:)/.test(r.url()) ? void r.continue() : void r.abort()));
    await page.setContent(juhoCoverHtml(input), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    return Buffer.from(await page.screenshot({ type: "jpeg", quality: 92 }));
  } finally {
    await browser.close();
  }
}
