import type OpenAI from "openai";

// One text model for every AI feature. Older names (gpt-5, gpt-4o, gpt-4.1 …)
// are retired or retiring, so they are mapped here instead of at each call.
export const TEXT_MODEL = "gpt-6.2-sol";

// Reasoning tokens count toward max_completion_tokens on GPT-6 models, so the
// visible-answer budget each call asks for gets this much extra room.
export const REASONING_ROOM = 12000;
const MAX_OUTPUT = 128000;

/** An explicit GPT-6 override (e.g. MEDIA_TEXT_MODEL) is kept; anything else becomes TEXT_MODEL. */
export function textModel(requested?: string | null): string {
  const v = String(requested || "").trim();
  return /^gpt-6/.test(v) ? v : TEXT_MODEL;
}

/** Rewrites a Chat Completions body so GPT-6.2 Sol accepts it. */
export function adaptChatBody<T extends Record<string, any>>(body: T): T {
  const b: Record<string, any> = { ...body, model: textModel(body.model) };
  // Sol rejects sampling controls.
  for (const k of ["temperature", "top_p", "logprobs", "top_logprobs"]) delete b[k];
  const want = b.max_completion_tokens ?? b.max_tokens;
  delete b.max_tokens;
  if (typeof want === "number" && want > 0) b.max_completion_tokens = Math.min(MAX_OUTPUT, want + REASONING_ROOM);
  // Sol cannot switch reasoning off.
  if (b.reasoning_effort === "none" || b.reasoning_effort === "minimal") b.reasoning_effort = "low";
  return b as T;
}

/** Makes every chat.completions.create call on this client go through adaptChatBody. */
export function useTextModel<C extends OpenAI>(client: C): C {
  const completions = client.chat.completions as any;
  if (completions.__textModel) return client;
  const raw = completions.create.bind(completions);
  completions.create = (body: any, options?: any) => raw(adaptChatBody(body), options);
  completions.__textModel = true;
  return client;
}

/** One tiny call after start-up so the deploy log shows whether the model answers. */
export function aiSelfTest(client: OpenAI, tag = "ai"): void {
  if (!process.env.OPENAI_API_KEY && !process.env.AI_INTEGRATIONS_OPENAI_API_KEY) return;
  setTimeout(async () => {
    try {
      const r = await client.chat.completions.create(
        { model: TEXT_MODEL, messages: [{ role: "user", content: "Reply with OK." }], max_completion_tokens: 20, reasoning_effort: "low" },
        { timeout: 60000, maxRetries: 0 },
      );
      console.log(`[${tag}] ${TEXT_MODEL} ishlayapti: ${(r.choices[0]?.message?.content || "").trim().slice(0, 20)}`);
    } catch (e: any) {
      console.error(`[${tag}] ${TEXT_MODEL} xato: ${e?.status || ""} ${e?.message || e}`);
    }
  }, 15000).unref?.();
}
