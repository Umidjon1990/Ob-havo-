import { openai } from "./openai";
import { TEXT_MODEL } from "./ai-model";

export interface DailyNews {
  topic: string;
  topicUz: string;
  arabicText: string;
  uzbekText: string;
  vocabulary: Array<{ arabic: string; uzbek: string }>;
  imagePrompt: string;
  source: string;
}

// ─── RSS Fetch ────────────────────────────────────────────────────────────────

interface RssItem {
  title: string;
  description: string;
  source: string;
}

const RSS_SOURCES = [
  { url: "https://feeds.bbci.co.uk/arabic/science_and_technology/rss.xml", name: "BBC Arabic" },
  { url: "https://www.aljazeera.net/rss/science.xml", name: "Al Jazeera" },
];

// Allowed topic areas: education, medicine, history, culture, science, environment
const ALLOWED_KEYWORDS = [
  "علم", "تعليم", "صحة", "طب", "دواء", "تاريخ", "ثقافة", "حضارة", "اكتشاف",
  "بحث", "دراسة", "فضاء", "طبيعة", "بيئة", "تكنولوجيا", "ذكاء", "نبات", "حيوان",
  "جامعة", "مدرسة", "علاج", "مرض", "لغة", "أثر", "تراث", "رياضيات", "فيزياء",
  "كيمياء", "أحياء", "هندسة", "كمبيوتر", "فلك", "جغرافيا", "اقتصاد",
];

// Blocked: political, religious, sports scandal topics
const BLOCKED_KEYWORDS = [
  // Political
  "سياس", "حكوم", "رئيس", "وزير", "برلمان", "انتخاب", "حزب", "ثور", "حرب",
  "عسكر", "جيش", "قوات", "هجوم", "اعتداء", "صراع", "أزمة", "احتجاج",
  "معارض", "ديمقراط", "جمهور", "ترامب", "بايدن", "بوتين", "نتنياهو",
  "trump", "biden", "putin", "election", "president", "minister", "war", "military",
  // Religious / sectarian
  "فتوى", "طائفة", "شيعة", "سنة", "صهيون", "إسرائيل", "فلسطين", "جهاد",
  "شيخ", "إمام", "تلاوة", "قرآن", "مسجد", "كنيسة",
  // Sports
  "كأس", "مباراة", "ملعب", "فضيحة", "هدف", "لاعب", "نادي", "تصفيات",
  "كرة", "بطولة", "مونديال", "دوري", "فيفا",
];

function isBlockedTopic(title: string, desc: string): boolean {
  const text = (title + " " + desc).toLowerCase();
  return BLOCKED_KEYWORDS.some(kw => text.toLowerCase().includes(kw.toLowerCase()));
}

function isAllowedTopic(title: string, desc: string): boolean {
  if (isBlockedTopic(title, desc)) return false;
  const text = (title + " " + desc).toLowerCase();
  return ALLOWED_KEYWORDS.some(kw => text.includes(kw));
}

function extractRssItems(xml: string, sourceName: string): RssItem[] {
  const items: RssItem[] = [];
  const itemMatches = xml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/gi);
  for (const match of Array.from(itemMatches)) {
    const block = match[1];
    const titleMatch = block.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const descMatch = block.match(/<description[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
    const title = titleMatch?.[1]?.replace(/<[^>]+>/g, "").trim() || "";
    const desc = descMatch?.[1]?.replace(/<[^>]+>/g, "").trim() || "";
    if (title && title.length > 10) {
      items.push({ title, description: desc.slice(0, 200), source: sourceName });
    }
  }
  return items;
}

async function fetchRealNewsHeadline(): Promise<RssItem | null> {
  const shuffled = [...RSS_SOURCES].sort(() => Math.random() - 0.5);

  for (const src of shuffled) {
    try {
      const res = await fetch(src.url, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; NewsBot/1.0)" },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) continue;
      const xml = await res.text();
      const items = extractRssItems(xml, src.name);

      // Filter to allowed topic areas only
      const filtered = items.filter(it => isAllowedTopic(it.title, it.description));
      const pool = filtered.length > 0 ? filtered : items;

      if (pool.length > 0) {
        const pick = pool[Math.floor(Math.random() * Math.min(10, pool.length))];
        console.log(`✓ RSS: "${pick.title.slice(0, 60)}..." from ${src.name}`);
        return pick;
      }
    } catch (e: any) {
      console.warn(`RSS ${src.name} failed:`, e?.message || e);
    }
  }
  return null;
}

// ─── News Generation ──────────────────────────────────────────────────────────

export async function generateDailyNews(): Promise<DailyNews | null> {
  const rss = await fetchRealNewsHeadline();

  let contextLine = "";
  let sourceName = "Texnologiya yangiliklari";

  // 30 invention topics — one per day of the month, selected by day-of-month index
  const inventionTopics = [
    { ar: "اختراع الهاتف — غراهام بيل ١٨٧٦",                  uz: "Telefon ixtirosi — Graham Bell 1876" },
    { ar: "اختراع الكهرباء — توماس إديسون ١٨٧٩",              uz: "Elektr lampasi ixtirosi — Thomas Edison 1879" },
    { ar: "اختراع الطيران — أخوان رايت ١٩٠٣",                 uz: "Uchish ixtirosi — Wright birodarlar 1903" },
    { ar: "اختراع الحاسوب الأول — آلان تورينج ١٩٣٦",          uz: "Birinchi kompyuter ixtirosi — Alan Turing 1936" },
    { ar: "اختراع الإنترنت وكيف غيّر العالم",                  uz: "Internet ixtirosi va u dunyoni qanday o'zgartirdi" },
    { ar: "اختراع الطباعة — غوتنبرغ ١٤٤٠",                    uz: "Bosma mashina ixtirosi — Gutenberg 1440" },
    { ar: "اختراع السيارة — كارل بنز ١٨٨٥",                   uz: "Avtomobil ixtirosi — Karl Benz 1885" },
    { ar: "اختراع البنسلين — فليمنج ١٩٢٨",                    uz: "Penitsillin kashfiyoti — Fleming 1928" },
    { ar: "اختراع التلفاز وتأثيره على البشرية",                uz: "Televizor ixtirosi va insoniyatga ta'siri" },
    { ar: "اختراع البخار والثورة الصناعية — واط ١٧٦٩",        uz: "Bug' mashinasi va sanoat inqilobi — Watt 1769" },
    { ar: "اختراع الراديو — ماركوني ١٨٩٥",                    uz: "Radio ixtirosi — Marconi 1895" },
    { ar: "اختراع الكاميرا وتاريخ التصوير",                   uz: "Kamera ixtirosi va fotografiya tarixi" },
    { ar: "اختراع الثلاجة وكيف أنقذت الملايين",               uz: "Muzlatgich ixtirosi va u qanday millionlarni qutqargan" },
    { ar: "اختراع الورق قديماً في الصين — تساي لون ١٠٥م",    uz: "Qog'oz ixtirosi — Tsai Lun, Xitoy 105 m." },
    { ar: "اختراع المصعد — إليشا أوتيس ١٨٥٢",                uz: "Lift ixtirosi — Elisha Otis 1852" },
    { ar: "اختراع الساعة الميكانيكية وتأثيرها على الحضارة",   uz: "Mexanik soat ixtirosi va sivilizatsiyaga ta'siri" },
    { ar: "اختراع اللقاحات — جينر وباستور",                   uz: "Emlash ixtirosi — Jenner va Paster" },
    { ar: "اختراع الليزر وتطبيقاته الحديثة",                  uz: "Lazer ixtirosi va zamonaviy qo'llanilishi" },
    { ar: "اختراع الهاتف الذكي — كيف بدأت القصة ٢٠٠٧",       uz: "Smartfon ixtirosi — qissa qanday boshlandi 2007" },
    { ar: "اختراع الطابعة ثلاثية الأبعاد — هال ١٩٨٣",         uz: "3D printer ixtirosi — Chuck Hull 1983" },
    { ar: "اختراع الميكروسكوب — ليفنهوك ١٦٧٤",               uz: "Mikroskop ixtirosi — Leeuwenhoek 1674" },
    { ar: "اختراع الأسبرين وقصة الدواء العجيب",               uz: "Aspirin ixtirosi va mo'jizaviy dori hikoyasi" },
    { ar: "اختراع البطارية — أليساندرو فولتا ١٨٠٠",           uz: "Batareya ixtirosi — Alessandro Volta 1800" },
    { ar: "اختراع التلغراف — صموئيل مورس ١٨٣٧",              uz: "Telegraf ixtirosi — Samuel Morse 1837" },
    { ar: "اختراع المضاد الحيوي — الستربتومايسين ١٩٤٣",       uz: "Antibiotik ixtirosi — Streptomisin 1943" },
    { ar: "اختراع الفضاء — أول قمر صناعي سبوتنيك ١٩٥٧",      uz: "Birinchi sun'iy yo'ldosh Sputnik 1957" },
    { ar: "اختراع الطاقة الشمسية والخلايا الكهروضوئية",       uz: "Quyosh energiyasi va fotoelektrik hujayralar ixtirosi" },
    { ar: "اختراع الذكاء الاصطناعي — من الفكرة إلى الواقع",  uz: "Sun'iy intellekt ixtirosi — fikrdan voqelikka" },
    { ar: "اختراع الكمبيوتر الشخصي — آبل وآي بي إم ١٩٧٠",    uz: "Shaxsiy kompyuter ixtirosi — Apple va IBM 1970" },
    { ar: "اختراع الطائرة بدون طيار وتطبيقاتها المدنية",      uz: "Dron ixtirosi va fuqarolik sohasidagi qo'llanilishi" },
  ];

  // Pick by Uzbekistan calendar day-of-month (1-indexed → 0-indexed), wraps for months > 30
  const now = new Date();
  const uzDay = new Date(now.getTime() + 5 * 60 * 60 * 1000).getUTCDate();
  const inv = inventionTopics[(uzDay - 1) % inventionTopics.length];

  // RSS used only for logging; invention topic is always the sole theme
  if (rss) {
    sourceName = rss.source;
  }
  contextLine = `الاختراع: ${inv.ar}`;

  const prompt = `أنت كاتب محتوى تعليمي متخصص في تاريخ الاختراعات للطلاب. مهمتك كتابة قصة مذهلة وموثوقة عن اختراع بناءً على وقائع تاريخية مثبتة فقط.

الاختراع: ${contextLine}

⚠️ قواعد صارمة للمصداقية والتوثيق:
- استخدم فقط المعلومات الموثقة تاريخياً بشكل قاطع: السنة الصحيحة، الاسم الحقيقي للمخترع، الحقيقة المثبتة
- إذا لم تكن متأكداً 100٪ من تاريخ أو اسم أو رقم — لا تكتبه أبداً واستخدم معلومة عامة مثبتة بدلاً منه
- لا تخترع حقائق أو تكمّل ما لا تعرفه — الدقة أهم من الإثارة
- أمثلة على المعلومات الموثقة المقبولة:
  * "اخْتَرَعَ غراهام بيل الهاتف عام ١٨٧٦" ✓ (تاريخ مثبت)
  * "صنع إديسون أكثر من ألف براءة اختراع في حياته" ✓ (رقم مثبت)
  * "أُطلق سبوتنيك عام ١٩٥٧ من الاتحاد السوفيتي" ✓ (حدث موثق)
- أمثلة على ما هو ممنوع:
  * نسب قول لم يُثبَت تاريخياً للمخترع ✗
  * اختراع تفصيل درامي لتجميل القصة ✗
  * خلط تواريخ أو نسب اختراع لشخص خطأ ✗

المطلوب منك:
1. اكتب فقرة قصيرة ومثيرة بالعربية الفصحى مع الحركات الكاملة (التشكيل) عن هذا الاختراع.
   - الطول: 50-70 كلمة تحديداً (لا أقل ولا أكثر)
   - يجب أن تتضمن: سنة الاختراع الصحيحة، اسم المخترع الحقيقي، حقيقة مفاجئة موثقة
   - الأسلوب: قصصي مثير، يثير الدهشة، يجعل الطالب يرغب في مشاركته مع أصدقائه
   - ⚠️ ممنوع تماماً: سياسة، دين طائفي، رياضة، معلومات غير موثقة
2. اكتب ترجمة كاملة ودقيقة إلى الأوزبكية — كل جملة عربية تُترجم بدقة، لا تختصر ولا تضف
3. اختر 10 مفردات مهمة من النص مع معناها بالأوزبكية (بحركات كاملة)
4. أعطِ وصفاً بالإنجليزية لصورة فنية جميلة تعبر عن الاختراع في سياقه التاريخي (بدون نص في الصورة)
5. حدد الموضوع باختصار بالعربية والأوزبكية

أجب بـ JSON فقط:
{
  "topic": "موضوع قصير بالعربية",
  "topicUz": "Mavzu o'zbekcha",
  "arabicText": "النص العربي القصير مع الحركات",
  "uzbekText": "Ikki jumladan iborat o'zbekcha tarjima.",
  "vocabulary": [
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"},
    {"arabic": "كَلِمَة", "uzbek": "ma'no"}
  ],
  "imagePrompt": "Vivid description for image generation, no text"
}`;

  const models = [TEXT_MODEL, TEXT_MODEL];

  for (const model of models) {
    try {
      console.log(`Trying text model: ${model}`);
      const response = await openai.chat.completions.create({
        model,
        messages: [{ role: "user", content: prompt }],
        max_completion_tokens: 1200,
      });

      const content = response.choices[0]?.message?.content || "";
      if (!content) {
        console.warn(`Model ${model} empty content`);
        continue;
      }

      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          topic: parsed.topic || "",
          topicUz: parsed.topicUz || "",
          arabicText: parsed.arabicText || "",
          uzbekText: parsed.uzbekText || "",
          vocabulary: parsed.vocabulary || [],
          imagePrompt: parsed.imagePrompt || "",
          source: sourceName,
        } as DailyNews;
      }
      console.warn(`Could not parse JSON from ${model}`);
    } catch (e: any) {
      console.warn(`Model ${model} failed:`, e?.message || e);
    }
  }

  console.error("All text models failed");
  return null;
}

// ─── Image Generation ─────────────────────────────────────────────────────────

export type ImageResult =
  | { type: "buffer"; data: Buffer }
  | { type: "url"; data: string };

async function downloadImageAsBuffer(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch (e: any) {
    console.warn("Image download error:", e?.message || e);
    return null;
  }
}

export async function generateNewsImage(prompt: string): Promise<ImageResult | null> {
  const fullPrompt = `High quality editorial illustration: ${prompt}. Style: modern, professional, vibrant. No text, no letters, no writing anywhere.`;

  const imageModels = [
    { model: "gpt-image-1", size: "1024x1024" as const },
    { model: "dall-e-3", size: "1024x1024" as const },
    { model: "dall-e-2", size: "512x512" as const },
  ];

  for (const cfg of imageModels) {
    try {
      console.log(`Trying image model: ${cfg.model}`);
      const response = await openai.images.generate({
        model: cfg.model as any,
        prompt: fullPrompt,
        n: 1,
        size: cfg.size as any,
      } as any);

      const b64 = (response.data?.[0] as any)?.b64_json;
      if (b64) {
        console.log(`✓ Image ready (${cfg.model}, base64)`);
        return { type: "buffer", data: Buffer.from(b64, "base64") };
      }

      const url = response.data?.[0]?.url;
      if (url) {
        console.log(`✓ Downloading image from ${cfg.model}...`);
        const buf = await downloadImageAsBuffer(url);
        if (buf) {
          console.log(`✓ Image downloaded (${buf.length} bytes)`);
          return { type: "buffer", data: buf };
        }
        return { type: "url", data: url };
      }
    } catch (e: any) {
      console.warn(`✗ ${cfg.model}:`, e?.message || e);
    }
  }

  console.warn("All image models failed");
  return null;
}

// ─── Caption Formatting ───────────────────────────────────────────────────────

function getDateString() {
  const now = new Date();
  const t = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const day = t.getUTCDate();
  const year = t.getUTCFullYear();
  const monthsUz = ["Yanvar","Fevral","Mart","Aprel","May","Iyun","Iyul","Avgust","Sentabr","Oktabr","Noyabr","Dekabr"];
  const monthsAr = ["يَنَايِر","فِبْرَايِر","مَارِس","أَبْرِيل","مَايُو","يُونِيُو","يُولِيُو","أَغُسْطُس","سِبْتَمْبَر","أُكْتُوبَر","نُوفَمْبَر","دِيسَمْبَر"];
  return `${day} ${monthsAr[t.getUTCMonth()]} ${year} | ${day} ${monthsUz[t.getUTCMonth()]} ${year}`;
}

// Photo caption — only Arabic fact + Uzbek translation (vocab sent separately)
export function formatSingleCaption(news: DailyNews): string {
  const date = getDateString();
  return `🌟 <b>هَلْ تَعْلَمُ؟ | Bilasizmi?</b>
📅 ${date}
🏷 <b>${news.topicUz}</b> | ${news.topic}

${news.arabicText}

🇺🇿 ${news.uzbekText}`;
}

// Vocabulary — sent as a separate text message after the photo
export function formatVocabMessage(news: DailyNews): string {
  const lines = news.vocabulary
    .slice(0, 10)
    .map((v, i) => `${i + 1}. ${v.arabic} — ${v.uzbek}`)
    .join("\n");
  return `📖 <b>Foydali so'zlar | كَلِمَات مُفِيدَة</b>\n\n${lines}`;
}

// ─── Quiz Generation ──────────────────────────────────────────────────────────

export interface NewsQuiz {
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
}

export async function generateNewsQuiz(news: DailyNews): Promise<NewsQuiz | null> {
  const prompt = `Siz arabcha til o'qituvchisisiz. Quyidagi yangilik asosida Telegram quiz yarating.

Yangilik mavzusi: ${news.topic} (${news.topicUz})
Arabcha matn: ${news.arabicText}
O'zbekcha tarjima: ${news.uzbekText}

Quiz talablari:
- Savol IKKI TILDA bo'lsin: avval arabcha (harakatlar bilan), keyin o'zbekcha
  Format: "❓ [arabcha savol]\n🇺🇿 [o'zbekcha savol]"
- 4 ta javob varianti: bittasi to'g'ri, uchtasi chalg'ituvchi lekin mantiqiy
- Javoblar o'zbek tilida, qisqa (max 80 belgi)
- Savol OSON bo'lmasin — mazmunni tushunishni yoki arabcha so'zlarni bilishni sinasin
- Explanation (izohlash) o'zbek tilida, qisqacha

Faqat JSON qaytaring:
{
  "question": "❓ هَلْ تَعْرِفُ...؟\n🇺🇿 Savol o'zbekcha?",
  "options": ["Variant A", "Variant B", "Variant C", "Variant D"],
  "correctIndex": 0,
  "explanation": "Nima uchun bu to'g'ri javob (qisqacha)"
}`;

  const models = [TEXT_MODEL, TEXT_MODEL];
  for (const model of models) {
    try {
      const response = await openai.chat.completions.create({
        model,
        messages: [{ role: "user", content: prompt }],
        max_completion_tokens: 500,
      });
      const content = response.choices[0]?.message?.content || "";
      if (!content) continue;
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        // Sanitize control characters that break JSON.parse
        const sanitized = jsonMatch[0].replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ");
        const parsed = JSON.parse(sanitized);
        if (
          parsed.question &&
          Array.isArray(parsed.options) &&
          parsed.options.length === 4 &&
          parsed.options.every((o: unknown) => typeof o === "string" && o.trim()) &&
          typeof parsed.correctIndex === "number" &&
          parsed.correctIndex >= 0 && parsed.correctIndex <= 3
        ) {
          return {
            question: parsed.question.trim(),
            options: parsed.options.map((o: string) => o.trim().slice(0, 100)) as [string, string, string, string],
            correctIndex: parsed.correctIndex as 0 | 1 | 2 | 3,
            explanation: (parsed.explanation || "").trim().slice(0, 200),
          };
        }
      }
      console.warn(`Quiz JSON parse failed for ${model}`);
    } catch (e: any) {
      console.warn(`Quiz model ${model} failed:`, e?.message || e);
    }
  }
  console.warn("All quiz models failed");
  return null;
}

// Backwards-compatible aliases
export function formatPhotoCaption(news: DailyNews): string {
  return formatSingleCaption(news);
}
export function formatNewsText(_news: DailyNews): string {
  return "";
}
export function formatNewsCaption(news: DailyNews): string {
  return formatSingleCaption(news);
}
