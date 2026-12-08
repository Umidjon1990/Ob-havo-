// Kontent ishlab chiqarish yordamchilari: AI rasm yaratish, agent uchun qisqa muddatli kalit,
// kanallarda bot huquqini tekshirish. Hammasi faqat admin uchun.
import { randomBytes } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import OpenAI, { toFile } from "openai";
import { hydrateAssets } from "./asset-store";
import { pool } from "../../db";
import { requireAdmin, hashToken } from "./security";
import { mediaLibraryLimit } from "./storage-quota";

const openai = () =>
  new OpenAI(
    process.env.AI_INTEGRATIONS_OPENAI_API_KEY
      ? { baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL, apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY }
      : { apiKey: process.env.OPENAI_API_KEY },
  );

const imageInput = z.object({
  name: z.string().trim().min(1).max(160),
  prompt: z.string().trim().min(10).max(4000),
  size: z.enum(["1024x1024", "1024x1536", "1536x1024"]).default("1024x1536"),
  quality: z.enum(["low", "medium", "high"]).default("high"),
});

let imageBusy = 0;
let workingModel: string | null = null;
const IMAGE_MODELS = ["gpt-image-2", "gpt-image-1.5", "gpt-image-1", "gpt-image-1-mini", "dall-e-3"];

// Hisobda qaysi rasm modeli ochiq bo'lsa, o'shani topib eslab qoladi.
async function generateImageB64(input: z.infer<typeof imageInput>): Promise<string> {
  const models = process.env.MEDIA_IMAGE_MODEL ? [process.env.MEDIA_IMAGE_MODEL] : workingModel ? [workingModel] : IMAGE_MODELS;
  let lastError: any;
  for (const model of models) {
    const dalle = model === "dall-e-3";
    try {
      const result: any = await openai().images.generate({
        model,
        prompt: input.prompt,
        n: 1,
        ...(dalle
          ? { size: input.size === "1024x1536" ? "1024x1792" : input.size === "1536x1024" ? "1792x1024" : "1024x1024", quality: input.quality === "high" ? "hd" : "standard", response_format: "b64_json" }
          : { size: input.size, quality: input.quality }),
      } as any);
      const b64 = result?.data?.[0]?.b64_json;
      if (!b64) throw new Error("Rasm qaytmadi.");
      workingModel = model;
      return b64;
    } catch (error: any) {
      lastError = error;
      const notAvailable = error?.status === 404 || /does not exist|not found|model|verified|access/i.test(String(error?.message));
      if (!notAvailable) throw error;
    }
  }
  throw Object.assign(new Error(String(lastError?.message || "Rasm modeli topilmadi")), { status: 502 });
}

export function registerProductionRoutes(app: Express) {
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error: any) {
      if (error instanceof z.ZodError) return void res.status(400).json({ error: error.issues.map((i) => i.message).join("; ") });
      res.status(error?.status && error.status < 600 ? error.status : 500).json({ error: String(error?.message || "Xatolik").slice(0, 400) });
    }
  };

  // Agent (Claude) uchun 4 soatlik kalit: faqat shu admin sessiyasidan beriladi, bazada xesh holida saqlanadi.
  app.post("/api/admin/agent-token", requireAdmin, wrap(async (_req, res) => {
    const token = randomBytes(32).toString("base64url");
    await pool.query("INSERT INTO media_sessions(token_hash,expires_at) VALUES($1,now()+interval '4 hours')", [hashToken(token)]);
    res.setHeader("Cache-Control", "no-store");
    res.json({ token, expires_in: 4 * 3600 });
  }));

  // OpenAI rasm (matnsiz illyustratsiya) → media kutubxonasiga PNG.
  app.post("/api/media/images/generate", requireAdmin, wrap(async (req, res) => {
    const input = imageInput.parse(req.body);
    if (imageBusy >= 3) return void res.status(429).json({ error: "Bir vaqtda ko‘pi bilan 3 ta rasm yaratiladi." });
    const used = Number((await pool.query("SELECT COALESCE(SUM(size),0) AS used FROM media_assets")).rows[0].used);
    if (used > mediaLibraryLimit() - 30 * 1024 * 1024) return void res.status(413).json({ error: "Kutubxonada joy kam." });
    imageBusy++;
    try {
      const b64 = await generateImageB64(input);
      const data = Buffer.from(b64, "base64");
      const row = (await pool.query(
        "INSERT INTO media_assets(name,mime_type,size,data) VALUES($1,'image/png',$2,$3) RETURNING id,name,mime_type,size,created_at",
        [input.name.replace(/\.png$/i, "") + ".png", data.length, data],
      )).rows[0];
      res.status(201).json({ ...row, model: workingModel });
    } finally {
      imageBusy--;
    }
  }));

  // Namuna rasm(lar) asosida yaratish: bir xil qahramonni turli vaziyatlarda saqlash uchun.
  app.post("/api/media/images/edit", requireAdmin, wrap(async (req, res) => {
    const input = imageInput.extend({ reference_ids: z.array(z.string().uuid()).min(1).max(4) }).parse(req.body);
    if (imageBusy >= 3) return void res.status(429).json({ error: "Bir vaqtda ko‘pi bilan 3 ta rasm yaratiladi." });
    const rows = await hydrateAssets((await pool.query("SELECT id,name,mime_type,size,data,storage_key FROM media_assets WHERE id = ANY($1)", [input.reference_ids])).rows as any[]);
    if (rows.length !== input.reference_ids.length) return void res.status(404).json({ error: "Namuna rasm topilmadi." });
    imageBusy++;
    try {
      const images = await Promise.all(rows.map((r: any, i: number) => toFile(r.data, `ref${i}.${r.mime_type === "image/png" ? "png" : "jpg"}`, { type: r.mime_type })));
      const result: any = await openai().images.edit({
        model: process.env.MEDIA_IMAGE_MODEL || workingModel || "gpt-image-2",
        image: images,
        prompt: input.prompt,
        size: input.size,
        quality: input.quality,
      } as any);
      const b64 = result?.data?.[0]?.b64_json;
      if (!b64) throw Object.assign(new Error("Rasm qaytmadi."), { status: 502 });
      const data = Buffer.from(b64, "base64");
      const row = (await pool.query(
        "INSERT INTO media_assets(name,mime_type,size,data) VALUES($1,'image/png',$2,$3) RETURNING id,name,mime_type,size,created_at",
        [input.name.replace(/\.png$/i, "") + ".png", data.length, data],
      )).rows[0];
      res.status(201).json(row);
    } finally {
      imageBusy--;
    }
  }));

  // Bot kanallarda admin va post yozish huquqiga egami?
  app.post("/api/media/telegram/check-chats", requireAdmin, wrap(async (req, res) => {
    const chats = z.array(z.string().trim().regex(/^(@[A-Za-z0-9_]{4,64}|-?\d{5,20})$/)).min(1).max(6).parse(req.body?.chats);
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) return void res.status(503).json({ error: "Bot kaliti yo‘q." });
    const call = async (method: string, body: unknown) => {
      const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return r.json() as Promise<any>;
    };
    const me = await call("getMe", {});
    const out: any[] = [];
    for (const chat of chats) {
      const info = await call("getChat", { chat_id: chat });
      const member = await call("getChatMember", { chat_id: chat, user_id: me.result?.id });
      const m = member.result || {};
      out.push({
        chat,
        title: info.result?.title || null,
        type: info.result?.type || null,
        status: m.status || member.description || "noma’lum",
        can_post: m.status === "creator" || !!m.can_post_messages || (info.result?.type !== "channel" && m.status === "administrator"),
        can_edit: !!m.can_edit_messages,
        can_pin: !!m.can_pin_messages,
      });
    }
    res.json({ bot: me.result?.username, chats: out });
  }));
}
