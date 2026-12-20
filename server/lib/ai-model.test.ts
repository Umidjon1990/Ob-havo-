import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptChatBody, textModel, TEXT_MODEL, REASONING_ROOM } from "./ai-model";

test("retired model names become GPT-6.2 Sol, GPT-6 overrides stay", () => {
  for (const m of ["gpt-5", "gpt-4o", "gpt-4.1", "gpt-4o-mini", "", undefined]) assert.equal(textModel(m as any), TEXT_MODEL);
  assert.equal(textModel("gpt-6.3-astra"), "gpt-6.3-astra");
});

test("chat body loses sampling controls and gains reasoning room", () => {
  const b = adaptChatBody({ model: "gpt-4o", temperature: 0.3, top_p: 1, max_tokens: 500, reasoning_effort: "none", messages: [] });
  assert.equal(b.model, TEXT_MODEL);
  assert.equal("temperature" in b, false);
  assert.equal("top_p" in b, false);
  assert.equal("max_tokens" in b, false);
  assert.equal(b.max_completion_tokens, 500 + REASONING_ROOM);
  assert.equal(b.reasoning_effort, "low");
  assert.equal(adaptChatBody({ model: "x", max_completion_tokens: 127000, messages: [] }).max_completion_tokens, 128000);
});
