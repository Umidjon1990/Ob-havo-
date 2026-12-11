import { pool } from "../../db";
import { assetSignature, seal, unseal } from "./security";
import type { MediaPost } from "../../../shared/media";
import { PublishError } from "./publish-error";
import { attachYouTubePlaylist, ownedYouTubePlaylist, playlistWriteGranted } from "./youtube-playlists";
import { nativeCarouselPublicationMessage } from "../../../shared/carousel-native";
import { hydrateAssets } from "./asset-store";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Telegram video o'lchamini bilmasa, vertikal videoni kvadratga yaqin qilib siqib ko'rsatadi.
async function probeVideo(data: Buffer): Promise<{ width?: number; height?: number; duration?: number }> {
  const dir = await mkdtemp(join(tmpdir(), "tg-video-"));
  try {
    const file = join(dir, "v.mp4");
    await writeFile(file, data);
    const r = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file], { timeout: 20000 });
    const j = JSON.parse(r.stdout);
    return { width: j.streams?.[0]?.width, height: j.streams?.[0]?.height, duration: Math.round(Number(j.format?.duration) || 0) || undefined };
  } catch {
    return {};
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export { PublishError } from "./publish-error";
type Account = {
  id: string;
  platform: string;
  external_id: string;
  credentials: string | null;
};
type Asset = { id: string; mime_type: string; data: Buffer; size: number };
type State = Record<string, any>;
export function appBaseUrl() {
  const v =
    process.env.APP_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
      : "");
  if (!v) throw new PublishError("APP_URL sozlamasi kerak.");
  const u = new URL(v.startsWith("http") ? v : `https://${v}`);
  if (u.protocol !== "https:" && process.env.NODE_ENV === "production")
    throw new PublishError("Saytning HTTPS manzili kerak.");
  return u.origin;
}
function publicAsset(id: string) {
  const expires = String(Date.now() + 7 * 86400000);
  return `${appBaseUrl()}/api/media/assets/${id}/public?expires=${expires}&sig=${assetSignature(id, expires)}`;
}
async function api(
  url: string,
  init: RequestInit = {},
  unsafe = false,
): Promise<any> {
  let res: globalThis.Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(120000) });
  } catch {
    throw new PublishError(
      "Platforma javobi olinmadi. Nashr holatini tekshiring.",
      !unsafe,
      unsafe,
    );
  }
  let data: any;
  try {
    data = await res.json();
  } catch {
    throw new PublishError(
      "Platformadan kutilmagan javob. Nashr holatini tekshiring.",
      !unsafe,
      unsafe,
    );
  }
  if (!res.ok || data.ok === false || data.error) {
    const code = data.error?.code ?? data.error_code ?? res.status;
    if (code === 429 || res.status === 429)
      throw new PublishError(
        "Platforma limiti. Keyinroq qayta uriniladi.",
        true,
      );
    if (res.status >= 500)
      throw new PublishError(
        "Platforma vaqtincha ishlamayapti. Nashr holatini tekshiring.",
        !unsafe,
        unsafe,
      );
    throw new PublishError(
      `Platforma ruxsati yoki materialni tekshiring (kod: ${Number(code) || res.status}).`,
    );
  }
  return data;
}
async function telegram(method: string, body: any, unsafe = false) {
  if (!process.env.TELEGRAM_BOT_TOKEN)
    throw new PublishError("Telegram bot kaliti sozlanmagan.");
  return api(
    `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    unsafe,
  );
}
function igCredentials(account: Account) {
  if (!account.credentials) throw new PublishError("Instagram kaliti kerak.");
  return unseal<{ access_token: string }>(account.credentials);
}
const igBase = () =>
  `https://graph.instagram.com/${process.env.INSTAGRAM_API_VERSION || "v23.0"}`;
async function ig(
  account: Account,
  path: string,
  body?: Record<string, string>,
  unsafe = false,
) {
  const { access_token } = igCredentials(account);
  return api(
    `${igBase()}/${path}`,
    {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${access_token}`,
        ...(body
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
      },
      ...(body ? { body: new URLSearchParams(body) } : {}),
    },
    unsafe,
  );
}
export async function youtubeAccess(account: Account) {
  const expectedChannelId = process.env.YOUTUBE_CHANNEL_ID?.trim();
  if (expectedChannelId && account.external_id !== expectedChannelId)
    throw new PublishError("Bu YouTube kanali asosiy kanal emas. Umidjon Abdurayimov kanalini Google orqali ulang.");
  if (
    !account.credentials ||
    !process.env.GOOGLE_CLIENT_ID ||
    !process.env.GOOGLE_CLIENT_SECRET
  )
    throw new PublishError("YouTube OAuth sozlamalari kerak.");
  const c = unseal<{ refresh_token: string; scope?: string }>(account.credentials);
  const r = await api("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: c.refresh_token,
      grant_type: "refresh_token",
    }),
  });
  if (!r.access_token) throw new PublishError("YouTube kirish ruxsatini yangilang.");
  return { token: r.access_token as string, playlist_write: playlistWriteGranted(r.scope ?? c.scope) };
}
export async function youtubeToken(account: Account) {
  return (await youtubeAccess(account)).token;
}
export async function verifyAccount(account: Account) {
  if (account.platform === "telegram") {
    const [chat, me] = await Promise.all([
      telegram("getChat", { chat_id: account.external_id }),
      telegram("getMe", {}),
    ]);
    const member = await telegram("getChatMember", {
      chat_id: account.external_id,
      user_id: me.result.id,
    });
    if (
      chat.result.type === "channel" &&
      !(
        member.result.status === "creator" ||
        (member.result.status === "administrator" &&
          member.result.can_post_messages)
      )
    )
      throw new PublishError(
        "Botni kanalga post yubora oladigan admin qiling.",
      );
    if (["left", "kicked", "restricted"].includes(member.result.status))
      throw new PublishError("Botda xabar yuborish huquqi yo‘q.");
    return {
      external_id: String(chat.result.id),
      name: chat.result.title || account.external_id,
    };
  }
  if (account.platform === "instagram") {
    const r = await ig(account, `${account.external_id}?fields=id,username`);
    return { external_id: r.id, name: r.username || account.external_id };
  }
  const token = await youtubeToken(account);
  const r = await api(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!r.items?.[0]) throw new PublishError("YouTube kanali topilmadi.");
  return { external_id: r.items[0].id, name: r.items[0].snippet.title };
}
// {{prev:POST_ID|zaxira_havola}} — o'sha postning shu kanaldagi havolasi (seriya mundarijasi uchun).
async function resolvePrevLinks(text: string, accountId: string) {
  const refs = Array.from(text.matchAll(/\{\{prev:([0-9a-f-]{36})(?:\|([^}]*))?\}\}/g));
  for (const m of refs) {
    const row = (await pool.query(
      "SELECT external_url FROM media_deliveries WHERE post_id=$1 AND account_id=$2 AND status='published' AND external_url IS NOT NULL",
      [m[1], accountId],
    )).rows[0];
    text = text.replace(m[0], row?.external_url || m[2] || "https://t.me/zamonaviymedia");
  }
  return text;
}
// «So'z farqlari» seriyasi: har yangi post oxiriga shu sahifaning (21–40, 41–60 ...) to'liq mundarijasi qo'shiladi.
// Oldingi sahifaga (1–20) havola: https://t.me/zamonaviymedia/8152.
const FARQ_PAGE = 20;
const FARQ_FIRST_PAGE_URL = "https://t.me/zamonaviymedia/8152";
const htmlEsc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
async function withFarqContents(html: string, post: MediaPost, accountId: string) {
  const num = Number(/FARQLARI\s*№\s*(\d+)/.exec(post.title)?.[1]);
  const marker = '<h2 dir="ltr">📚 Mundarija</h2>';
  if (!num || num <= FARQ_PAGE || !html.includes(marker)) return html;
  const start = Math.floor((num - 1) / FARQ_PAGE) * FARQ_PAGE + 1;
  const end = start + FARQ_PAGE - 1;
  const rows = (await pool.query(
    "SELECT p.title,p.caption,d.external_url,d.published_at FROM media_deliveries d JOIN media_posts p ON p.id=d.post_id WHERE d.account_id=$1 AND d.status='published' AND d.external_url IS NOT NULL AND p.format='article' AND p.title ~ 'FARQLARI\\s*№\\s*[0-9]+'",
    [accountId],
  )).rows;
  const byNum = new Map<number, { title: string; url: string; at: number }>();
  for (const r of rows) {
    const n = Number(/FARQLARI\s*№\s*(\d+)/.exec(r.title)?.[1]);
    if (!n || n >= num) continue;
    const h1 = /<h1[^>]*>\s*(?:🔎\s*)?([^<]+)<\/h1>/.exec(r.caption)?.[1]?.trim() || r.title.split("·").pop()?.trim() || `№${n}`;
    const at = new Date(r.published_at).getTime();
    if (!byNum.has(n) || at > byNum.get(n)!.at) byNum.set(n, { title: h1, url: r.external_url, at });
  }
  let prevUrl = "";
  let prevLabel = "";
  if (start === FARQ_PAGE + 1) { prevUrl = FARQ_FIRST_PAGE_URL; prevLabel = `MUNDARIJA 1–${FARQ_PAGE}`; }
  else {
    const last = [...byNum.entries()].filter(([n]) => n < start).sort((a, b) => b[0] - a[0])[0];
    if (last) { prevUrl = last[1].url; prevLabel = `MUNDARIJA ${start - FARQ_PAGE}–${start - 1}`; }
  }
  const myTitle = /<h1[^>]*>\s*(?:🔎\s*)?([^<]+)<\/h1>/.exec(html)?.[1]?.trim() || post.title;
  const lines = [`<h2 dir="ltr">📚 MUNDARIJA ${start}–${end}</h2>`];
  for (const [n, v] of [...byNum.entries()].filter(([n]) => n >= start).sort((a, b) => a[0] - b[0]))
    lines.push(`<p dir="ltr">${n} — <a href="${htmlEsc(v.url)}">${htmlEsc(v.title)}</a></p>`);
  lines.push(`<p dir="ltr"><b>${num} — ${htmlEsc(myTitle)}</b> 🆕</p>`);
  if (prevUrl) lines.push(`<p dir="ltr">⬅️ <a href="${htmlEsc(prevUrl)}">${prevLabel}</a> (oldingi darslar shu yerda)</p>`);
  return html.replace(marker, lines.join("\n"));
}
export async function publish(
  post: MediaPost,
  account: Account,
  assets: Asset[],
  state: State,
  save: (state: State) => Promise<void>,
) {
  const raw =
    post.variants[account.platform as "telegram" | "instagram" | "youtube"] ??
    post.caption;
  let caption = await resolvePrevLinks(raw, account.id);
  if (account.platform === "telegram" && post.format === "article") caption = await withFarqContents(caption, post, account.id);
  if (account.platform === "telegram") {
    const common = { chat_id: account.external_id };
    let r: any;
    if (post.format === "article")
      r = await telegram("sendRichMessage", {
        ...common,
        rich_message: { html: caption.replace(/\{\{asset:([a-f0-9-]+)\}\}/g, (_match, id) => {
          if (!assets.some(a => a.id === id)) throw new PublishError("Article media fayli topilmadi.");
          return publicAsset(id).replace(/&/g, "&amp;");
        }) },
      }, true);
    else if (!assets.length)
      r = await telegram("sendMessage", { ...common, text: caption }, true);
    else if (assets.length > 1)
      r = await telegram(
        "sendMediaGroup",
        {
          ...common,
          media: assets.map((a, i) => ({
            type: a.mime_type.startsWith("video/") ? "video" : "photo",
            media: publicAsset(a.id),
            ...(a.mime_type.startsWith("video/") ? { supports_streaming: true } : {}),
            ...(i === 0 ? { caption } : {}),
          })),
        },
        true,
      );
    else {
      // Bitta faylni Telegram'ga to'g'ridan-to'g'ri yuklaymiz: URL orqali katta videoni Telegram
      // ba'zan vaqtida yuklab ololmaydi va javob kelmay qoladi.
      const video = assets[0].mime_type.startsWith("video/");
      const form = new FormData();
      form.append("chat_id", account.external_id);
      if (caption) form.append("caption", caption);
      const bytes = assets[0].data;
      if (!bytes?.length) throw new PublishError("Media fayl o‘qilmadi.");
      if (video) {
        form.append("supports_streaming", "true");
        const meta = await probeVideo(bytes);
        if (meta.width) form.append("width", String(meta.width));
        if (meta.height) form.append("height", String(meta.height));
        if (meta.duration) form.append("duration", String(meta.duration));
      }
      form.append(video ? "video" : "photo", new Blob([bytes], { type: assets[0].mime_type }), video ? "video.mp4" : assets[0].mime_type === "image/png" ? "image.png" : "image.jpg");
      if (!process.env.TELEGRAM_BOT_TOKEN) throw new PublishError("Telegram bot kaliti sozlanmagan.");
      r = await api(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${video ? "sendVideo" : "sendPhoto"}`, { method: "POST", body: form }, true);
    }
    const result = Array.isArray(r.result) ? r.result[0] : r.result;
    const external_id = String(result.message_id),
      handle = result.chat?.username;
    return {
      external_id,
      external_url: handle ? `https://t.me/${handle}/${external_id}` : null,
    };
  }
  if (account.platform === "instagram") {
    if (post.variants.carousel_native) throw new PublishError(nativeCarouselPublicationMessage);
    if (!state.container_id) {
      let payload: Record<string, string> = { caption };
      if (assets.length > 1) {
        state.children = state.children || [];
        for (let i = state.children.length; i < assets.length; i++) {
          const video = assets[i].mime_type.startsWith("video/");
          const r = await ig(account, `${account.external_id}/media`, {
            ...(video ? {video_url: publicAsset(assets[i].id), media_type:"VIDEO"} : {image_url: publicAsset(assets[i].id)}),
            is_carousel_item: "true",
          });
          state.children.push(r.id);
          await save(state);
        }
        // Video children must finish processing before their parent is created.
        // Saved IDs are reused on retry, so an IN_PROGRESS slide is never uploaded twice.
        for (let i = 0; i < assets.length; i++) {
          if (!assets[i].mime_type.startsWith("video/")) continue;
          const child = await ig(account, `${state.children[i]}?fields=status_code`);
          if (child.status_code === "IN_PROGRESS")
            throw new PublishError("Instagram karusel slaydini tayyorlamoqda.", true);
          if (child.status_code !== "FINISHED")
            throw new PublishError("Instagram karusel slaydini qabul qilmadi. Videoni tekshiring.");
        }
        payload = {
          ...payload,
          media_type: "CAROUSEL",
          children: state.children.join(","),
        };
      } else if (assets[0].mime_type.startsWith("video/"))
        payload = {
          ...payload,
          media_type: "REELS",
          video_url: publicAsset(assets[0].id),
          share_to_feed: "true",
          ...(post.variants.instagram_cover_id
            ? { cover_url: publicAsset(post.variants.instagram_cover_id) }
            : {}),
        };
      else payload = { ...payload, image_url: publicAsset(assets[0].id) };
      state.container_id = (
        await ig(account, `${account.external_id}/media`, payload)
      ).id;
      await save(state);
    }
    const status = await ig(
      account,
      `${state.container_id}?fields=status_code`,
    );
    if (status.status_code === "IN_PROGRESS")
      throw new PublishError("Instagram videoni tayyorlamoqda.", true);
    if (status.status_code === "PUBLISHED")
      throw new PublishError(
        "Instagram konteyneri allaqachon nashr qilingan. Natijani tekshiring.",
        false,
        true,
      );
    if (status.status_code !== "FINISHED")
      throw new PublishError(
        "Instagram materialni qabul qilmadi. Format va sifatni tekshiring.",
      );
    const r = await ig(
      account,
      `${account.external_id}/media_publish`,
      { creation_id: state.container_id },
      true,
    );
    let url: string | null = null;
    try {
      url = (await ig(account, `${r.id}?fields=permalink`)).permalink || null;
    } catch {
      /* Published id is sufficient; do not resend. */
    }
    return { external_id: r.id, external_url: url };
  }
  const access = await youtubeAccess(account), token = access.token,
    asset = assets[0];
  const playlist = post.variants.youtube_playlist;
  if (playlist) {
    if (playlist.account_id !== account.id)
      throw new PublishError("Tanlangan playlist boshqa YouTube hisobiga tegishli.");
    if (access.playlist_write === false)
      throw new PublishError("Playlist boshqaruvi uchun Platformalar bo‘limida YouTube’ni Google orqali qayta ulang va playlist ruxsatini bering.");
    await ownedYouTubePlaylist(token, playlist.playlist_id, account.external_id);
  }
  const cover: Asset | undefined = post.variants.youtube_cover_id
    ? (await hydrateAssets((await pool.query("SELECT id,mime_type,size,data,storage_key FROM media_assets WHERE id=$1", [post.variants.youtube_cover_id])).rows))[0]
    : undefined;
  if (post.variants.youtube_cover_id && (!cover || !["image/jpeg", "image/png"].includes(cover.mime_type) || cover.size > 50 * 1024 * 1024))
    throw new PublishError("YouTube muqovasi topilmadi yoki JPG/PNG formati noto‘g‘ri.");
  async function finishYouTubeUpload(r: any) {
    // Keep the video identity before setting its thumbnail. A thumbnail failure
    // must never cause the already uploaded video to be submitted again.
    state.youtube_video_id = r.id;
    state.youtube_privacy = r.status?.privacyStatus || state.youtube_privacy;
    await save(state);
    const notes: string[] = [];
    if (state.youtube_privacy === "private")
      notes.push("YouTube yuklandi, lekin private. Ilova auditi va video holatini tekshiring.");
    if (cover && state.youtube_thumbnail_asset_id !== cover.id) {
      try {
        const thumbnail = await api(
          `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(r.id)}&uploadType=media`,
          { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": cover.mime_type }, body: new Uint8Array(cover.data) },
        );
        if (!thumbnail.items?.length) throw new PublishError("YouTube muqova javobini tekshiring.");
        state.youtube_thumbnail_asset_id = cover.id;
        await save(state);
      } catch (e) {
        notes.push(`Video yuklandi, lekin muqova tasdiqlanmadi. ${e instanceof PublishError ? e.message : "Muqova holatini YouTube Studio’da tekshiring."}`);
      }
    }
    if (playlist) {
      try {
        await attachYouTubePlaylist(token, playlist, account.external_id, r.id, state, save);
      } catch (e) {
        if (e instanceof PublishError)
          throw new PublishError(`Video yuklandi: https://youtu.be/${r.id}. Playlist: ${e.message}`, e.retryable, e.ambiguous);
        throw e;
      }
    }
    return { external_id: r.id, external_url: `https://youtu.be/${r.id}`, note: notes.length ? notes.join(" ") : undefined };
  }
  if (state.youtube_video_id)
    return finishYouTubeUpload({ id: state.youtube_video_id });
  if (!state.upload_url) {
    let r: globalThis.Response;
    try {
      r = await fetch(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "X-Upload-Content-Length": String(asset.size),
            "X-Upload-Content-Type": asset.mime_type,
          },
          body: JSON.stringify({
            snippet: {
              title: post.title,
              description: caption,
              categoryId: "27",
            },
            status: {
              privacyStatus: post.variants.youtube_privacy || "public",
              selfDeclaredMadeForKids:
                post.variants.youtube_made_for_kids || false,
              containsSyntheticMedia:
                post.variants.youtube_synthetic_media || false,
            },
          }),
          signal: AbortSignal.timeout(30000),
        },
      );
    } catch {
      throw new PublishError("YouTube yuklash sessiyasi ochilmadi.", true);
    }
    if (!r.ok || !r.headers.get("location"))
      throw new PublishError("YouTube yuklash ruxsatini tekshiring.");
    const u = new URL(r.headers.get("location")!);
    if (u.protocol !== "https:" || u.hostname !== "www.googleapis.com")
      throw new PublishError("YouTube sessiya manzili noto‘g‘ri.");
    state.upload_url = u.href;
    await save(state);
  }
  let offset = 0;
  if (state.started) {
    let probe: globalThis.Response;
    try {
      probe = await fetch(state.upload_url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Range": `bytes */${asset.size}`,
          "Content-Length": "0",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new PublishError("YouTube sessiyasini tekshirib bo‘lmadi.", true);
    }
    if (probe.ok) {
      const r = await probe.json();
      if (!r.id) throw new PublishError("YouTube javobini tekshiring.", false, true);
      return finishYouTubeUpload(r);
    }
    if (probe.status !== 308)
      throw new PublishError(
        "YouTube sessiyasi tugagan. Avval kanalni tekshiring.",
        false,
        true,
      );
    offset =
      Number(probe.headers.get("range")?.match(/-(\d+)$/)?.[1] || "-1") + 1;
  }
  state.started = true;
  await save(state);
  const r = await api(
    state.upload_url,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": asset.mime_type,
        "Content-Length": String(asset.size - offset),
        "Content-Range": `bytes ${offset}-${asset.size - 1}/${asset.size}`,
      },
      body: new Uint8Array(asset.data.subarray(offset)),
    },
    false,
  );
  if (!r.id)
    throw new PublishError("YouTube javobini tekshiring.", false, true);
  return finishYouTubeUpload(r);
}
export { seal };
