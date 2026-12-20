import OpenAI from "openai";
import { TEXT_MODEL, useTextModel } from "./ai-model";
import { isPredominantlyArabic, stripArabicDiacritics, validateQuizQuality } from "./quiz-quality";

const isReplit = !!process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
const openai = useTextModel(new OpenAI(
  isReplit
    ? { baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL, apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY }
    : { apiKey: process.env.OPENAI_API_KEY }
));

export type ListeningLevel = "A1A2" | "B1B2";

export interface DialogLine {
  speaker: "M" | "F";
  text: string;
}

export interface ListeningPassage {
  arabicText: string;
  dialog: DialogLine[];
  topicAr: string;
  topicUz: string;
  /** Mavzular ro'yxatidan tanlangan kalit (takrorni oldini olish uchun). */
  topicKey?: string;
}

export interface ListeningQuiz {
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
}

const LISTENING_PASSAGE_JSON_SCHEMA = {
  type: "object",
  properties: {
    dialog: {
      type: "array",
      minItems: 12,
      maxItems: 16,
      items: {
        type: "object",
        properties: {
          speaker: { type: "string", enum: ["M", "F"] },
          text: { type: "string" },
        },
        required: ["speaker", "text"],
        additionalProperties: false,
      },
    },
    topicAr: { type: "string" },
    topicUz: { type: "string" },
  },
  required: ["dialog", "topicAr", "topicUz"],
  additionalProperties: false,
} as const;

// ─── ElevenLabs Voices ────────────────────────────────────────────────────────
const ELEVENLABS_MODEL = "eleven_multilingual_v2";
const OPENAI_TTS_MODEL = "gpt-4o-mini-tts";
const OPENAI_MALE_VOICE = "onyx";
const OPENAI_FEMALE_VOICE = "coral";

export interface SpeakerVoices {
  maleVoiceId?: string | null;
  femaleVoiceId?: string | null;
}

// ─── MP3 helpers ──────────────────────────────────────────────────────────────

/** Strip ID3v2 header from the start of an MP3 buffer */
function stripId3v2(buf: Buffer): Buffer {
  if (buf.length > 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    // synchsafe integer: each byte uses only 7 bits
    const size =
      ((buf[6] & 0x7f) << 21) |
      ((buf[7] & 0x7f) << 14) |
      ((buf[8] & 0x7f) << 7) |
      (buf[9] & 0x7f);
    const headerLen = 10 + size;
    return buf.slice(headerLen);
  }
  return buf;
}

/** Strip ID3v1 tag from the end of an MP3 buffer (128 bytes, starts with "TAG") */
function stripId3v1(buf: Buffer): Buffer {
  if (
    buf.length >= 128 &&
    buf[buf.length - 128] === 0x54 && // T
    buf[buf.length - 127] === 0x41 && // A
    buf[buf.length - 126] === 0x47    // G
  ) {
    return buf.slice(0, buf.length - 128);
  }
  return buf;
}

/** Skip the Xing/Info/VBRI VBR header frame if present as the first audio frame.
 *  ElevenLabs embeds a Xing frame that reports only the first segment's duration. */
function skipVbrFrame(buf: Buffer): Buffer {
  let offset = 0;
  // Find first MP3 frame sync (0xFF + high 3 bits of next byte = 0xE0)
  while (offset < buf.length - 4) {
    if (buf[offset] === 0xFF && (buf[offset + 1] & 0xE0) === 0xE0) break;
    offset++;
  }
  if (offset >= buf.length - 4) return buf;

  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  const b3 = buf[offset + 3];

  // Determine side-info size (MPEG version + channel mode)
  const mpegVersion = (b1 >> 3) & 0x3; // 3=MPEG1
  const channelMode = (b3 >> 6) & 0x3; // 3=Mono
  const isMpeg1 = mpegVersion === 3;
  const isMono  = channelMode === 3;
  const sideInfoSize = isMpeg1 ? (isMono ? 17 : 32) : (isMono ? 9 : 17);

  const tagOffset = offset + 4 + sideInfoSize;
  if (tagOffset + 4 > buf.length) return buf;

  const tag = buf.slice(tagOffset, tagOffset + 4).toString("ascii");
  if (tag !== "Xing" && tag !== "Info" && tag !== "VBRI") return buf;

  // Calculate this frame's byte length so we can skip it
  const BITRATES_MPEG1  = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320,0].map(x => x * 1000);
  const SAMPLERATES     = [44100, 48000, 32000, 0];
  const bitrateIdx  = (b2 >> 4) & 0xF;
  const srIdx       = (b2 >> 2) & 0x3;
  const padding     = (b2 >> 1) & 0x1;
  const bitrate     = BITRATES_MPEG1[bitrateIdx];
  const sampleRate  = SAMPLERATES[srIdx];

  if (!bitrate || !sampleRate) {
    // Fallback: scan for next sync
    for (let i = tagOffset + 4; i < buf.length - 4; i++) {
      if (buf[i] === 0xFF && (buf[i + 1] & 0xE0) === 0xE0) return buf.slice(i);
    }
    return buf;
  }

  const frameSize = Math.floor(144 * bitrate / sampleRate) + padding;
  const next = offset + frameSize;

  if (next < buf.length && buf[next] === 0xFF && (buf[next + 1] & 0xE0) === 0xE0) {
    return buf.slice(next);
  }
  // Fallback scan
  for (let i = next; i < buf.length - 4; i++) {
    if (buf[i] === 0xFF && (buf[i + 1] & 0xE0) === 0xE0) return buf.slice(i);
  }
  return buf;
}

/** Return clean MP3 frames: strip ID3 tags AND Xing/VBR info frame */
function stripAllId3(buf: Buffer): Buffer {
  return skipVbrFrame(stripId3v1(stripId3v2(buf)));
}

/** Concatenate MP3 chunks: strip all metadata so players calculate duration from frame count */
function concatMp3(parts: Buffer[]): Buffer {
  if (parts.length === 0) return Buffer.alloc(0);
  const cleanParts = parts.map(p => stripAllId3(p));
  return Buffer.concat(cleanParts);
}

/** Strip all Arabic diacritics (harakat) before sending to ElevenLabs.
 *  ElevenLabs reads Arabic correctly without them; wrong tashkeel causes mispronunciation. */
function stripHarakat(text: string): string {
  return stripArabicDiacritics(text);
}

/**
 * Convert a non-negative integer (0–9 999 999) to Arabic words.
 * Used so ElevenLabs reads numbers correctly in Arabic instead of switching to English.
 */
function numToAr(n: number): string {
  if (n === 0) return "صفر";

  const units  = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة"];
  const teens  = ["عشرة", "أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر",
                  "خمسة عشر", "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر"];
  const tens   = ["", "عشرة", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
  const hunds  = ["", "مائة", "مائتان", "ثلاثمائة", "أربعمائة", "خمسمائة",
                  "ستمائة", "سبعمائة", "ثمانمائة", "تسعمائة"];

  const parts: string[] = [];

  if (n >= 1_000_000) {
    const m = Math.floor(n / 1_000_000);
    parts.push(m === 1 ? "مليون" : m === 2 ? "مليونان" : numToAr(m) + " ملايين");
    n %= 1_000_000;
  }

  if (n >= 1_000) {
    const k = Math.floor(n / 1_000);
    if      (k === 1) parts.push("ألف");
    else if (k === 2) parts.push("ألفان");
    else if (k <= 10) parts.push(units[k] + " آلاف");
    else              parts.push(numToAr(k) + " ألف");
    n %= 1_000;
  }

  if (n >= 100) {
    parts.push(hunds[Math.floor(n / 100)]);
    n %= 100;
  }

  if (n >= 10) {
    if (n < 20) {
      parts.push(teens[n - 10]);
      n = 0;
    } else {
      const u = n % 10;
      parts.push(u > 0 ? units[u] + " و" + tens[Math.floor(n / 10)] : tens[Math.floor(n / 10)]);
      n = 0;
    }
  } else if (n > 0) {
    parts.push(units[n]);
  }

  return parts.join(" و");
}

/**
 * Replace all numerals in Arabic text with Arabic words so ElevenLabs
 * does not switch to English pronunciation.
 *  ١٨٧٦  →  ألف وثمانمائة وستة وسبعون
 *  75%   →  خمسة وسبعون بالمئة
 */
function replaceNumerals(text: string): string {
  // 1) Arabic-Indic digits → Western digits
  text = text.replace(/[٠١٢٣٤٥٦٧٨٩]/g,
    d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

  // 2) Percentages:  75%  →  خمسة وسبعون بالمئة
  text = text.replace(/(\d+)\s*%/g,
    (_, n) => numToAr(parseInt(n)) + " بالمئة");

  // 3) All remaining digit sequences
  text = text.replace(/\d+/g,
    n => numToAr(parseInt(n)));

  return text;
}

interface TtsAttempt {
  audio: Buffer | null;
  retryable: boolean;
}

function isRetryableTtsStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

async function elevenLabsTtsLine(text: string, voiceId: string, apiKey: string): Promise<TtsAttempt> {
  // 1. Strip harakat  2. Convert numerals to Arabic words  → clean text for ElevenLabs
  const cleanText = replaceNumerals(stripHarakat(text));
  try {
    const response = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: cleanText,
          model_id: ELEVENLABS_MODEL,
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.75,
            style: 0.3,
            use_speaker_boost: true,
          },
        }),
      }
    );
    if (!response.ok) {
      const errText = await response.text();
      console.warn(`ElevenLabs TTS error ${response.status} (voice ${voiceId}):`, errText);
      return { audio: null, retryable: isRetryableTtsStatus(response.status) };
    }
    return { audio: Buffer.from(await response.arrayBuffer()), retryable: false };
  } catch (err: any) {
    console.warn("ElevenLabs TTS line failed:", err?.message || err);
    return { audio: null, retryable: true };
  }
}

function getOpenAiSpeechConfig(): { apiKey: string; baseUrl: string } | null {
  const integrationKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY?.trim();
  const standardKey = process.env.OPENAI_API_KEY?.trim();
  const apiKey = integrationKey || standardKey;
  if (!apiKey) return null;

  const configuredBaseUrl = integrationKey
    ? process.env.AI_INTEGRATIONS_OPENAI_BASE_URL?.trim()
    : undefined;
  return {
    apiKey,
    baseUrl: (configuredBaseUrl || "https://api.openai.com/v1").replace(/\/$/, ""),
  };
}

async function openAiTtsLine(text: string, speaker: "M" | "F"): Promise<TtsAttempt> {
  const config = getOpenAiSpeechConfig();
  if (!config) {
    console.warn("OpenAI TTS skipped: OPENAI_API_KEY is not set");
    return { audio: null, retryable: false };
  }

  const cleanText = replaceNumerals(stripHarakat(text));
  const voice = speaker === "M" ? OPENAI_MALE_VOICE : OPENAI_FEMALE_VOICE;
  const voiceDescription = speaker === "M" ? "adult male teacher" : "adult female teacher";

  try {
    const response = await fetch(`${config.baseUrl}/audio/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        model: OPENAI_TTS_MODEL,
        input: cleanText,
        voice,
        instructions: `Speak in clear Modern Standard Arabic as a calm ${voiceDescription}. Use a natural conversational pace, pronounce every word accurately, and do not add any words.`,
        response_format: "mp3",
        speed: 0.95,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.warn(`OpenAI TTS error ${response.status} (voice ${voice}):`, errText);
      return { audio: null, retryable: isRetryableTtsStatus(response.status) };
    }

    return { audio: Buffer.from(await response.arrayBuffer()), retryable: false };
  } catch (err: any) {
    console.warn("OpenAI TTS line failed:", err?.message || err);
    return { audio: null, retryable: true };
  }
}

async function renderDialogAudio(
  passage: ListeningPassage,
  providerName: "ElevenLabs" | "OpenAI",
  synthesize: (line: DialogLine) => Promise<TtsAttempt>,
): Promise<Buffer | null> {
  const parts: Buffer[] = [];

  for (let i = 0; i < passage.dialog.length; i++) {
    const line = passage.dialog[i];
    let result = await synthesize(line);
    if (!result.audio && result.retryable) {
      console.warn(`${providerName} TTS line ${i + 1} failed, retrying...`);
      await new Promise(resolve => setTimeout(resolve, 1000));
      result = await synthesize(line);
    }
    if (!result.audio) {
      console.warn(`${providerName} TTS line ${i + 1} failed — aborting this provider`);
      return null;
    }

    parts.push(result.audio);
    console.log(`✓ ${providerName} TTS line ${i + 1}/${passage.dialog.length} (${line.speaker})`);
    if (i < passage.dialog.length - 1) {
      await new Promise(resolve => setTimeout(resolve, providerName === "ElevenLabs" ? 400 : 150));
    }
  }

  if (parts.length === 0) return null;
  const combined = concatMp3(parts);
  console.log(`✓ ${providerName} dialog audio ready: ${parts.length} lines, ${combined.length} bytes`);
  return combined;
}

// Generate dialog audio: each line with correct gendered voice, then properly concatenate
export async function generateVoicePreview(voiceId: string): Promise<Buffer | null> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error("ELEVENLABS_API_KEY not set");
  return (await elevenLabsTtsLine(
    "مرحباً، هذا نموذج قصير للاستماع إلى الصوت العربي.",
    voiceId,
    apiKey,
  )).audio;
}

export async function textToSpeechArabic(passage: ListeningPassage, voices: SpeakerVoices = {}): Promise<Buffer | null> {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const maleVoiceId = voices.maleVoiceId?.trim();
  const femaleVoiceId = voices.femaleVoiceId?.trim();
  const canUseElevenLabs = Boolean(
    apiKey && maleVoiceId && femaleVoiceId && maleVoiceId !== femaleVoiceId,
  );

  if (canUseElevenLabs) {
    console.log(`TTS selected ElevenLabs voices: M=${maleVoiceId}, F=${femaleVoiceId}`);
    const elevenLabsAudio = await renderDialogAudio(
      passage,
      "ElevenLabs",
      line => elevenLabsTtsLine(
        line.text,
        line.speaker === "M" ? maleVoiceId! : femaleVoiceId!,
        apiKey!,
      ),
    );
    if (elevenLabsAudio) return elevenLabsAudio;
    console.warn("ElevenLabs TTS unavailable — switching the full dialog to OpenAI TTS");
  } else {
    console.warn("ElevenLabs TTS is not configured correctly — using OpenAI TTS fallback");
  }

  return renderDialogAudio(
    passage,
    "OpenAI",
    line => openAiTtsLine(line.text, line.speaker),
  );
}

// ─── Listening Passage Generation ─────────────────────────────────────────────

// 30 diverse A1/A2 topics — selected by Uzbekistan day-of-month index
const TOPICS_A1A2 = [
  "التسوق في السوق الشعبي",
  "وصف المنزل والغرف",
  "الطقس والفصول الأربعة",
  "الطعام والمطبخ في المنزل",
  "الأسرة والعلاقات العائلية",
  "الوقت والمواعيد اليومية",
  "الهوايات وأوقات الفراغ",
  "المدرسة والفصل الدراسي",
  "زيارة الطبيب والصيدلية",
  "التخطيط لرحلة قصيرة",
  "احتفالات أعياد الميلاد",
  "الحديقة العامة والطبيعة",
  "البحث عن شقة للإيجار",
  "التسجيل في دورة تدريبية",
  "الطبخ ووصفة طعام جديدة",
  "شراء هدية لصديق",
  "المصرف وتحويل الأموال",
  "الاتصال بخدمة العملاء",
  "حجز موعد في المستشفى",
  "الحديث عن العمل الجديد",
  "وصف الحي السكني",
  "مقابلة جار جديد",
  "شراء ملابس في المحل",
  "التحدث عن الطفولة",
  "الاستفسار عن مسار الحافلة",
  "إرسال طرد بريدي",
  "تعلم هواية جديدة",
  "الحديث عن الكتب المفضلة",
  "الاستعداد لامتحان",
  "التحدث عن الأفلام والمسلسلات",
];

// 30 diverse B1/B2 topics — selected by Uzbekistan day-of-month index
const TOPICS_B1B2 = [
  "تأثير الذكاء الاصطناعي على سوق العمل",
  "البيئة والتغير المناخي وحلوله",
  "الصحة النفسية في العصر الرقمي",
  "ريادة الأعمال وتحديات الشركات الناشئة",
  "السياحة المستدامة وأثرها على الاقتصاد",
  "التعليم عن بُعد مقارنةً بالتعليم التقليدي",
  "الاقتصاد السلوكي وقرارات المستهلك",
  "الفضاء واستكشاف المريخ",
  "التغذية الصحية وعلم الأعصاب",
  "المدن الذكية والبنية التحتية المستدامة",
  "الهوية الثقافية في عصر العولمة",
  "الأبحاث الجينية ومستقبل الطب",
  "وسائل الإعلام الاجتماعية وتأثيرها على الرأي العام",
  "الاقتصاد الدائري وإعادة التدوير",
  "الروبوتات ومستقبل التصنيع",
  "الأمن السيبراني وحماية البيانات",
  "الهجرة والاندماج الثقافي",
  "الطاقة المتجددة وبدائل النفط",
  "علم الفلك والاكتشافات الحديثة",
  "الأخلاق في تطوير التكنولوجيا",
  "التنمية الشخصية وإدارة الوقت",
  "التنوع البيولوجي وانقراض الأنواع",
  "المستشفيات الذكية والطب عن بُعد",
  "الفن والإبداع في العصر الرقمي",
  "التمويل الجماعي ونماذج الأعمال الجديدة",
  "الدراسة في الخارج والتبادل الطلابي",
  "السيارات الكهربائية وبنية الشحن",
  "علم الاجتماع وتغير القيم الأسرية",
  "الأغذية المعدلة وراثياً وأثرها الصحي",
  "التاريخ الحضاري للعالم العربي",
];

export function getArabicWordCount(text: string): number {
  return text.match(/[\u0600-\u06FF]+/g)?.length || 0;
}

function hasEnoughArabic(text: string): boolean {
  return isPredominantlyArabic(text);
}

const LIKELY_PERSON_NAMES = [
  // Keep only unambiguous person names here. Common Arabic words such as نور,
  // أمل, حياة, سلام, سعيد, and كمال must not make a valid dialog fail.
  "أحمد", "سارة", "محمد", "فاطمة", "خالد", "يوسف", "إبراهيم", "إسماعيل",
  "موسى", "عيسى", "حمزة", "خديجة", "زينب", "عائشة", "مريم", "ليلى",
  "ياسمين", "دانيال", "آريا",
];

function containsPersonalName(text: string): boolean {
  const likelyNames = new Set(LIKELY_PERSON_NAMES);
  const tokens = text.match(/[\u0621-\u064A]+/g) || [];
  const namingCues = new Set(["اسمي", "اسمه", "اسمها", "يدعى", "تدعى"]);
  return tokens.some(token => likelyNames.has(token) || namingCues.has(token)) ||
    /يا\s+[\u0621-\u064A]+/.test(text);
}

function anonymizeKnownPersonalNames(text: string): string {
  return text.replace(new RegExp(LIKELY_PERSON_NAMES.join("|"), "g"), "المتحدث");
}

async function failsPersonalNameAudit(text: string): Promise<boolean> {
  try {
    const response = await openai.chat.completions.create({
      model: TEXT_MODEL,
      messages: [{
        role: "user",
        content: `Review this educational listening dialog. Does it contain any personal name, person reference by name, greeting addressed to a named person, or title that includes a person's name in Arabic or Uzbek? Speaker markers [M] and [F] are allowed. Reply with exactly YES if it contains any name; otherwise reply with exactly NO.\n\n${text}`,
      }],
      max_completion_tokens: 8,
    });
    const verdict = response.choices[0]?.message?.content?.trim().toUpperCase() || "";
    if (/^(YES|نعم)\b/.test(verdict)) return true;
    if (/^(NO|لا)\b/.test(verdict)) return false;
    console.warn(`Listening personal-name audit returned an unrecognized verdict: ${verdict}`);
    return false;
  } catch (error) {
    console.warn("Listening personal-name audit unavailable; continuing with local name validation:", (error as Error)?.message || error);
    return false;
  }
}

function pickFreshTopic(topics: string[], excludedTopics: string[]): string {
  const excluded = new Set(excludedTopics.map(topic => topic.trim()));
  const available = topics.filter(topic => !excluded.has(topic));
  const pool = available.length > 0 ? available : topics;
  return pool[Math.floor(Math.random() * pool.length)];
}

function getProfessionalDialogValidationError(dialog: unknown, level: ListeningLevel): string | null {
  if (!Array.isArray(dialog)) return "dialog is not an array";
  if (dialog.length < 12 || dialog.length > 16) return `expected 12–16 lines, got ${dialog.length}`;
  const [minWords, maxWords, minTotal, maxTotal] = level === "A1A2"
    ? [4, 18, 80, 205]
    : [6, 26, 110, 330];
  const maleLines = dialog.filter(line => line?.speaker === "M").length;
  const femaleLines = dialog.filter(line => line?.speaker === "F").length;
  const totalWords = dialog.reduce((total, line) => total + getArabicWordCount(String(line?.text || "")), 0);

  if (maleLines < 4 || femaleLines < 4) return `speaker balance M=${maleLines}, F=${femaleLines}`;
  if (totalWords < minTotal || totalWords > maxTotal) return `expected ${minTotal}–${maxTotal} words, got ${totalWords}`;

  for (let index = 0; index < dialog.length; index++) {
    const line = dialog[index];
    const text = typeof line?.text === "string" ? line.text.trim() : "";
    const words = getArabicWordCount(text);
    if (line?.speaker !== "M" && line?.speaker !== "F") return `line ${index + 1} has invalid speaker`;
    if (words < minWords || words > maxWords) return `line ${index + 1} has ${words} words (expected ${minWords}–${maxWords})`;
    if (!hasEnoughArabic(text)) return `line ${index + 1} is not predominantly Arabic`;
  }
  return null;
}

export function isProfessionalDialog(dialog: unknown, level: ListeningLevel): dialog is DialogLine[] {
  return getProfessionalDialogValidationError(dialog, level) === null;
}

export function validateListeningQuizzes(
  parsed: unknown,
  level: ListeningLevel = "B1B2",
): ListeningQuiz[] | null {
  if (!Array.isArray(parsed) || parsed.length !== 3) return null;

  const valid = parsed.map((q: any) => {
    const rules = { level, minOptions: 4, maxOptions: 4 } as const;
    const quality = validateQuizQuality(q, rules);
    if (!quality) return null;
    return {
      question: quality.question,
      options: quality.options as [string, string, string, string],
      correctIndex: quality.correctIndex as 0 | 1 | 2 | 3,
      explanation: quality.explanation,
    };
  });

  return valid.every(Boolean) && new Set(valid.map(quiz => quiz!.question)).size === 3
    ? valid as ListeningQuiz[]
    : null;
}

/**
 * The JSON response mode returns an object, while older model responses used a
 * top-level array. Accept both shapes so existing retries remain compatible.
 */
export function parseListeningQuizResponse(content: string): unknown {
  const sanitized = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ");
  const parsed = JSON.parse(sanitized);
  return Array.isArray(parsed) ? parsed : parsed?.quizzes;
}

export async function generateListeningPassage(
  level: ListeningLevel,
  excludedTopics: string[] = [],
): Promise<ListeningPassage | null> {
  const topics = level === "A1A2" ? TOPICS_A1A2 : TOPICS_B1B2;
  const topic = pickFreshTopic(topics, excludedTopics);
  const levelDesc = level === "A1A2"
    ? "A1/A2: حوار عملي واضح، مفردات عالية التكرار، معلومات صريحة وتسلسل بسيط"
    : "B1/B2: نقاش شبه رسمي، مفردات أدق، إعادة صياغة، موقف شخصي واستنتاج محدود";

  const prompt = `أنت مؤلف محترف لاختبارات الاستماع العربية وفق CEFR، ومراجع جودة صارم.
اكتب حواراً أصلياً وطبيعياً باللغة العربية الفصحى فقط.

الموضوع: ${topic}
المستوى: ${levelDesc}

شروط لا تقبل الاستثناء:
- الحوار موقف واقعي مكتمل، وليس درساً أو قائمة معلومات.
- المتحدثان رجل [M] وامرأة [F]. لا تذكر أي اسم شخص داخل الحوار أو العنوان.
- اكتب 14 مداخلة متوازنة (المسموح فقط 12 إلى 16)؛ لكل متحدث أربع مداخلات على الأقل.
- ${level === "A1A2" ? "استهدف 8 إلى 14 كلمة في كل مداخلة، وتُقبل المداخلة الطبيعية القصيرة من 4 كلمات على الأقل." : "استهدف 14 إلى 20 كلمة في كل مداخلة."}
- ${level === "A1A2" ? "استهدف 90 إلى 145 كلمة عربية في الحوار كاملاً." : "استهدف 140 إلى 280 كلمة عربية في الحوار كاملاً."}
- اجعل الحقائق الداخلية متسقة تماماً. لا تخترع أخباراً أو إحصاءات واقعية حديثة؛ استخدم سيناريو تعليمياً واضحاً عند الحاجة إلى أرقام.
- تضمّن تفاصيل قابلة للاختبار: وقتاً أو رقماً، مكاناً أو خدمة، ترتيباً زمنياً، مقارنة، ورأياً منسوباً بوضوح لأحد المتحدثين.
- الحوار عفوي: سؤال، توضيح، تردد أو تصحيح، اتفاق أو اختلاف مهذب.
- ممنوع: السياسة، الطائفية، الرياضة، الأسماء الشخصية، الإنجليزية، والمعلومات المتناقضة.

أجب بـ JSON صالح فقط:
{
  "dialog": [
    {"speaker": "M", "text": "نص عربي طبيعي بلا اسم شخص"},
    {"speaker": "F", "text": "نص عربي طبيعي بلا اسم شخص"}
  ],
  "topicAr": "عنوان عربي قصير بلا اسم شخص",
  "topicUz": "Mavzu o‘zbekcha qisqa"
}`;

  const models = [TEXT_MODEL, TEXT_MODEL, TEXT_MODEL];
  let retryFeedback = "";
  for (let attempt = 0; attempt < models.length; attempt++) {
    const model = models[attempt];
    try {
      console.log(`Listening passage model: ${model} (attempt ${attempt + 1}/${models.length})`);
      const response = await openai.chat.completions.create({
        model,
        messages: [
          {
            role: "system",
            content: "أعد كائن JSON واحداً يطابق المخطط بدقة. لا تضف Markdown أو أي نص خارج JSON.",
          },
          { role: "user", content: `${prompt}${retryFeedback}` },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "listening_passage",
            strict: true,
            schema: LISTENING_PASSAGE_JSON_SCHEMA,
          },
        },
        max_completion_tokens: 2500,
      });
      const content = response.choices[0]?.message?.content || "";
      if (!content) {
        retryFeedback = "\n\nالمحاولة السابقة لم تُرجع محتوى. أعد إنشاء الحوار كاملاً مع 14 مداخلة.";
        continue;
      }

      const sanitized = content.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ");
      const parsed = JSON.parse(sanitized);
      const dialogError = getProfessionalDialogValidationError(parsed.dialog, level);
      const topicIsValid = typeof parsed.topicAr === "string" && hasEnoughArabic(parsed.topicAr) &&
        typeof parsed.topicUz === "string" && parsed.topicUz.trim().length >= 3;
      if (!dialogError && topicIsValid) {
        const dialog: DialogLine[] = parsed.dialog.map((l: any) => ({
          speaker: l.speaker as "M" | "F",
          text: anonymizeKnownPersonalNames(l.text.trim()),
        }));
        const arabicText = dialog.map(l => `[${l.speaker}] ${l.text}`).join("\n");
        const topicAr = anonymizeKnownPersonalNames(parsed.topicAr.trim());
        if (await failsPersonalNameAudit(`${arabicText}\n${topicAr}\n${parsed.topicUz}`)) {
          const reason = "personal name or failed name audit";
          console.warn(`Listening passage model ${model} rejected: ${reason}`);
          retryFeedback = `\n\nرفض المدقق المحاولة السابقة بسبب: ${reason}. لا تستخدم أي اسم شخص، وأنشئ حواراً جديداً كاملاً.`;
          continue;
        }
        console.log(`✓ Dialog generated (${model}), ${dialog.length} lines`);
        return {
          arabicText,
          dialog,
          topicAr,
          topicUz: parsed.topicUz.trim(),
          topicKey: topic,
        };
      }

      const reason = dialogError || "invalid topic fields";
      console.warn(`Listening passage model ${model} rejected: ${reason}`);
      retryFeedback = `\n\nرفض المدقق المحاولة السابقة بسبب: ${reason}. أصلح هذا الخطأ تحديداً، وأنشئ الحوار كاملاً من جديد مع 14 مداخلة.`;
    } catch (e: any) {
      console.warn(`Listening passage model ${model} failed:`, e?.message || e);
    }
  }
  console.warn("All listening passage models failed");
  return null;
}

// ─── Listening Quiz Generation ─────────────────────────────────────────────────

export async function generateListeningQuizzes(
  passage: ListeningPassage,
  level: ListeningLevel
): Promise<ListeningQuiz[]> {
  const levelDesc = level === "A1A2"
    ? "A1/A2 — تفصيل صريح، ترتيب بسيط، ومعلومة مباشرة"
    : "B1/B2 — تفصيل دقيق، موقف، واستنتاج يربط معلومتين";

  const prompt = `أنت مراجع محترف لاختبارات الاستماع العربية وفق CEFR. أنشئ ثلاثة أسئلة عادلة وصعبة بقدر المستوى، ولا تخمّن أي معلومة خارج الحوار.

الحوار:
${passage.arabicText}

المستوى: ${levelDesc}

قواعد إلزامية:
- اكتب بالضبط 3 أسئلة بالترتيب: تفصيل، موقف/اختيار، ثم ${level === "A1A2" ? "تسلسل أو تفصيل صريح آخر" : "استنتاج يربط جملتين"}.
- كل سؤال له 4 خيارات عربية فقط، خيار صحيح واحد فقط.
- كل خيار خاطئ يجب أن يكون فخاً عادلاً: رقم قريب، أو حقيقة وردت في سياق آخر، أو نقل غير صحيح للموقف. لا تستخدم خياراً عبثياً.
- ${level === "A1A2"
    ? "اختبر تفصيلاً واضحاً أو ترتيباً مباشراً فقط، واستخدم مفردات عالية التكرار."
    : "اختبر تفصيلاً دقيقاً أو استنتاجاً عادلاً يحتاج إلى ربط معلومتين أو فهم إعادة صياغة."}
- لا تذكر أسماء المتحدثين؛ استخدم "المتحدث" أو "المتحدثة" فقط.
- اجعل البدائل متوازنة في الطول والبنية النحوية. لا تجعل الإجابة الصحيحة أطول بوضوح من البدائل، ولا تجعل أي بديل فقرة طويلة.
- السؤال قصير وواضح، وكل بديل جملة أو عبارة عربية قصيرة؛ لا تتجاوز 75 حرفاً للبديل أو 180 حرفاً للشرح.
- لا تستخدم "جميع ما سبق" أو "لا شيء مما سبق" أو تلميحاً يكشف الإجابة من طولها.
- اكتب شرحاً مختصراً يثبت الإجابة من الحوار ويكشف أقوى فخ.
- لا تعِد صياغة السؤال أو أي خيار. لا تستخدم الأوزبكية أو الإنجليزية.

أجب بكائن JSON صالح واحد فقط، بلا Markdown أو نص إضافي:
{
  "quizzes": [
    {
      "question": "سؤال عربي عن الحوار",
      "options": ["خيار أ", "خيار ب", "خيار ج", "خيار د"],
      "correctIndex": 2,
      "explanation": "دليل الإجابة من الحوار وسبب خطأ الفخ الأقوى."
    }
  ]
}`;

  const models = [TEXT_MODEL, TEXT_MODEL, TEXT_MODEL];
  for (const model of models) {
    try {
      console.log(`Listening quiz model: ${model}`);
      const response = await openai.chat.completions.create({
        model,
        messages: [{ role: "user", content: prompt }],
        response_format: { type: "json_object" },
        max_completion_tokens: 1800,
      });
      const content = response.choices[0]?.message?.content || "";
      if (!content) continue;
      const parsed = parseListeningQuizResponse(content);
      const valid = validateListeningQuizzes(parsed, level);
      if (valid) {
        console.log(`✓ 3 listening quizzes generated (${model})`);
        return valid;
      }
    } catch (e: any) {
      console.warn(`Listening quiz model ${model} failed:`, e?.message || e);
    }
  }
  console.warn("All listening quiz models failed");
  return [];
}
