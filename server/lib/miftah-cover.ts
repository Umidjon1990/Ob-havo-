// YouTube cover (1280x720) for «Miftahul Arobiyya» lesson videos imported from Telegram.
// Book look: royal-blue header band, white page, red arrow bullets, Naskh Arabic.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const runtimeRequire = createRequire(join(process.cwd(), "package.json"));
const b64 = (p: string) => readFileSync(p).toString("base64");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface MiftahCoverInput {
  level: string;      // "A1"
  section: string;    // "Tinglash va so‘zlashuv"
  bolim: number;      // unit number
  dars: number | string; // lesson number inside the unit ("3–4" for a combined video)
  titleAr: string;    // lesson title in Arabic (with harakat)
  titleUz: string;    // lesson title in Uzbek
  unitAr?: string;    // "الوَحْدَةُ الأُولَى"
  frame?: Buffer;     // a frame of the lesson video (book page)
  color?: string;     // unit colour of the book (header band), e.g. "#0F5FB3"
}

export function miftahCoverHtml(i: MiftahCoverInput): string {
  const naskh = (w: number) => b64(runtimeRequire.resolve(`@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-${w}-normal.woff2`));
  const sans = (w: number) => b64(runtimeRequire.resolve(`@fontsource/noto-sans/files/noto-sans-latin-ext-${w}-normal.woff2`));
  const sansL = (w: number) => b64(runtimeRequire.resolve(`@fontsource/noto-sans/files/noto-sans-latin-${w}-normal.woff2`));
  const logo = b64(join(process.cwd(), "server/assets/zt-logo.png"));
  const frame = i.frame
    ? `<img class="shot" src="data:image/jpeg;base64,${i.frame.toString("base64")}" alt="">`
    : `<div class="shot blank"></div>`;
  const longAr = i.titleAr.length > 18;
  const veryLongAr = i.titleAr.length > 28;
  const longUz = i.titleUz.length > 30;
  const color = /^#[0-9a-fA-F]{6}$/.test(i.color || "") ? i.color! : "#0F5FB3";
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>
@font-face{font-family:Nk;font-weight:700;src:url(data:font/woff2;base64,${naskh(700)})}
@font-face{font-family:Nk;font-weight:600;src:url(data:font/woff2;base64,${naskh(600)})}
${[600, 800, 900].map((w) => `@font-face{font-family:S;font-weight:${w};src:url(data:font/woff2;base64,${sansL(w)});unicode-range:U+0000-00FF,U+2018-201D}
@font-face{font-family:S;font-weight:${w};src:url(data:font/woff2;base64,${sans(w)});unicode-range:U+0100-024F,U+02BB-02BC,U+1E00-1EFF}`).join("\n")}
*{margin:0;padding:0;box-sizing:border-box}
:root{--c:${color}}
body{width:1280px;height:720px;overflow:hidden;position:relative;font-family:S,sans-serif;background:#F4F8FD;color:#0B2E5C}
.band{position:absolute;right:0;top:0;width:560px;height:720px;background:var(--c)}
.band:before{content:"";position:absolute;left:-120px;top:0;width:240px;height:720px;background:var(--c);transform:skewX(-9deg)}
.band:after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(135deg,rgba(255,255,255,.05) 0 2px,transparent 2px 26px)}
.page{position:absolute;right:58px;top:118px;width:610px;transform:rotate(-3.5deg);background:#fff;padding:12px;border-radius:10px;
 box-shadow:0 30px 60px rgba(6,26,56,.45),0 6px 14px rgba(6,26,56,.25)}
.shot{display:block;width:586px;height:390px;object-fit:cover;border-radius:4px}
.shot.blank{background:linear-gradient(var(--c) 0 16%,#EEF4FB 16%)}
.play{position:absolute;left:50%;top:50%;width:92px;height:92px;margin:-46px 0 0 -46px;border-radius:50%;background:rgba(232,69,44,.94);box-shadow:0 8px 22px rgba(0,0,0,.35)}
.play:after{content:"";position:absolute;left:36px;top:27px;border-left:30px solid #fff;border-top:19px solid transparent;border-bottom:19px solid transparent}
.unit{position:absolute;right:92px;top:40px;font-family:Nk;font-weight:700;font-size:44px;color:#fff;direction:rtl}
.brand{position:absolute;left:56px;top:44px;display:flex;align-items:center;gap:14px}
.brand img{width:58px;height:58px;border-radius:14px}
.brand b{display:block;font-weight:900;font-size:22px;letter-spacing:2px;color:var(--c)}
.brand span{display:block;font-weight:600;font-size:17px;color:#4A6488;margin-top:2px}
.kicker{position:absolute;left:56px;top:150px;font-weight:900;font-size:34px;letter-spacing:1px;color:#0B2E5C}
.kicker i{font-style:normal;background:#E8452C;color:#fff;border-radius:10px;padding:2px 14px;margin-left:10px}
.sec{position:absolute;left:56px;top:200px;font-weight:800;font-size:25px;color:var(--c);display:flex;align-items:center;gap:10px}
.sec:before{content:"";border-left:16px solid #E8452C;border-top:10px solid transparent;border-bottom:10px solid transparent}
.lesson{position:absolute;left:52px;top:250px;line-height:.9}
.lesson small{display:block;font-weight:800;font-size:40px;color:#4A6488;letter-spacing:1px;margin-left:4px}
.lesson b{display:block;font-weight:900;font-size:${String(i.dars).length > 2 ? 112 : 150}px;letter-spacing:-5px;color:#0B2E5C}
.lesson b em{font-style:normal;color:#E8452C}
.titles{position:absolute;left:56px;top:${longAr ? 474 : 468}px;width:580px}
.ar:empty{display:none}
.ar{display:inline-block;max-width:580px;font-family:Nk;font-weight:700;font-size:${veryLongAr ? 36 : longAr ? 46 : 56}px;line-height:1.35;direction:rtl;background:var(--c);color:#fff;border-radius:14px;padding:0 22px 6px}
.uz{margin-top:14px;font-weight:800;font-size:${longUz ? 24 : 30}px;color:#0B2E5C}
.foot{position:absolute;left:56px;bottom:34px;font-weight:600;font-size:19px;color:#4A6488}
</style></head><body>
<div class="band"></div>
<div class="unit">${esc(i.unitAr || "")}</div>
<div class="page">${frame}<div class="play"></div></div>
<div class="brand"><img src="data:image/png;base64,${logo}" alt=""><div><b>ZAMONAVIY TA’LIM</b><span>Umidjon Abdurayimov</span></div></div>
<div class="kicker">MIFTAHUL AROBIYYA<i>${esc(i.level)}</i></div>
<div class="sec">${esc(i.section)}</div>
<div class="lesson">${i.bolim ? `<small>${i.bolim}-BO‘LIM</small>` : `<small>&nbsp;</small>`}<b>${/\d/.test(String(i.dars)) ? `${i.dars}<em>-</em>DARS` : esc(String(i.dars))}</b></div>
<div class="titles"><div class="ar">${esc(i.titleAr)}</div><div class="uz">${esc(i.titleUz)}</div></div>
<div class="foot">zamonaviytalim.uz</div>
</body></html>`;
}

export async function renderMiftahCover(input: MiftahCoverInput): Promise<Buffer> {
  const chromium = (await import("@sparticuz/chromium")).default;
  const puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on("request", (r) => (/^(data:|about:)/.test(r.url()) ? void r.continue() : void r.abort()));
    await page.setContent(miftahCoverHtml(input), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    return Buffer.from(await page.screenshot({ type: "jpeg", quality: 90 }));
  } finally {
    await browser.close();
  }
}
