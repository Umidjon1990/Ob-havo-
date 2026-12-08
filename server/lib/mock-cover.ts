// Mock test posti uchun muqova rasmi (1080×1350, kod bilan chiziladi — har mockda bir xil uslub, faqat raqam va sana o'zgaradi).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const runtimeRequire = createRequire(join(process.cwd(), "package.json"));
const b64 = (p: string) => readFileSync(p).toString("base64");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const arabicDigits = (n: number) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);

export interface CoverInput {
  number: number;
  dateText: string; // masalan: "12-dekabr, shanba"
  listeningCount?: number;
  readingCount?: number;
}

export function mockCoverHtml(input: CoverInput): string {
  const arabic = b64(join(process.cwd(), "server/assets/fonts/NotoNaskhArabic-Regular.ttf"));
  const f = (w: number) => b64(runtimeRequire.resolve(`@fontsource/noto-sans/files/noto-sans-latin-ext-${w}-normal.woff2`));
  const logo = b64(join(process.cwd(), "server/assets/zt-logo.png"));
  const n = input.number;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>
@font-face{font-family:Ar;src:url(data:font/ttf;base64,${arabic})}
@font-face{font-family:L;font-weight:600;src:url(data:font/woff2;base64,${f(600)})}
@font-face{font-family:L;font-weight:800;src:url(data:font/woff2;base64,${f(800)})}
@font-face{font-family:L;font-weight:900;src:url(data:font/woff2;base64,${f(900)})}
*{box-sizing:border-box;margin:0}
body{width:1080px;height:1350px;overflow:hidden;font-family:L,sans-serif;color:#F4EFE6;
 background:
  radial-gradient(circle at 85% 12%, rgba(232,176,75,.20), transparent 36%),
  radial-gradient(circle at 8% 92%, rgba(42,157,143,.28), transparent 40%),
  #0E2233;position:relative}
.grid{position:absolute;inset:0;opacity:.07;background-image:
  repeating-linear-gradient(45deg,#F4EFE6 0 2px,transparent 2px 46px),
  repeating-linear-gradient(-45deg,#F4EFE6 0 2px,transparent 2px 46px)}
.ghost{position:absolute;right:-40px;top:330px;font-family:Ar;font-size:420px;line-height:1;color:rgba(244,239,230,.045);direction:rtl}
.wrap{position:relative;height:100%;padding:70px 78px;display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:22px}
header img{width:96px;height:96px;border-radius:50%;background:#F4EFE6;padding:4px}
header b{display:block;font-weight:900;font-size:34px;letter-spacing:1px}
header span{display:block;font-weight:600;font-size:23px;color:#9FC9C1;margin-top:4px}
.kicker{margin-top:96px;font-weight:800;font-size:30px;color:#E8B04B;letter-spacing:6px}
.title{display:flex;align-items:flex-end;gap:34px;margin-top:14px}
.title h1{font-weight:900;font-size:150px;line-height:.92;letter-spacing:-3px}
.num{flex:none;width:230px;height:230px;border-radius:50%;background:#E8B04B;color:#0E2233;display:flex;align-items:center;justify-content:center;
 font-weight:900;font-size:${n >= 100 ? 104 : n >= 10 ? 132 : 150}px;box-shadow:0 0 0 14px rgba(232,176,75,.18)}
.ar{margin-top:40px;font-family:Ar;font-size:60px;direction:rtl;text-align:right;color:#F4EFE6}
.ar2{margin-top:6px;font-family:Ar;font-size:38px;direction:rtl;text-align:right;color:#9FC9C1}
.cards{margin-top:auto;display:grid;grid-template-columns:1fr 1fr;gap:26px}
.card{border:2px solid rgba(244,239,230,.16);background:rgba(244,239,230,.06);border-radius:28px;padding:30px 32px}
.card svg{width:54px;height:54px}
.card b{display:block;font-weight:900;font-size:40px;margin-top:14px}
.card span{display:block;font-weight:600;font-size:25px;color:#BFD8D3;margin-top:6px}
footer{margin-top:34px;display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:27px}
footer .date{background:#2A9D8F;color:#fff;border-radius:999px;padding:14px 28px}
footer .tags{color:#9FC9C1;font-weight:600}
</style></head><body><div class="grid"></div><div class="ghost">اختبار</div>
<div class="wrap">
 <header><img src="data:image/png;base64,${logo}" alt=""><div><b>ZAMONAVIY TA’LIM</b><span>Arab tili · Milliy sertifikat (CEFR)</span></div></header>
 <div class="kicker">TO‘LIQ SINOV IMTIHONI</div>
 <div class="title"><h1>MOCK<br>TEST</h1><div class="num">${n}</div></div>
 <div class="ar">الاختبار التجريبي رقم ${arabicDigits(n)}</div><div class="ar2">الاستماع · القراءة</div>
 <div class="cards">
  <div class="card"><svg viewBox="0 0 24 24" fill="none" stroke="#E8B04B" stroke-width="2" stroke-linecap="round"><path d="M3 14v-2a9 9 0 0 1 18 0v2"/><rect x="2.5" y="14" width="5" height="7" rx="2"/><rect x="16.5" y="14" width="5" height="7" rx="2"/></svg>
   <b>Tinglash</b><span>6 qism · ${input.listeningCount ?? 35} savol</span></div>
  <div class="card"><svg viewBox="0 0 24 24" fill="none" stroke="#E8B04B" stroke-width="2" stroke-linecap="round"><path d="M2 5h7a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H2z"/><path d="M22 5h-7a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h8z"/></svg>
   <b>O‘qish</b><span>5 qism · ${input.readingCount ?? 35} savol</span></div>
 </div>
 <footer><span class="date">${esc(input.dateText)}</span><span class="tags">Online · PDF · Audio</span></footer>
</div></body></html>`;
}

export async function renderMockCover(input: CoverInput): Promise<Buffer> {
  const chromium = (await import("@sparticuz/chromium")).default;
  const puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1350, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on("request", (r) => (/^(data:|about:)/.test(r.url()) ? void r.continue() : void r.abort()));
    await page.setContent(mockCoverHtml(input), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    return Buffer.from(await page.screenshot({ type: "jpeg", quality: 92 }));
  } finally {
    await browser.close();
  }
}
