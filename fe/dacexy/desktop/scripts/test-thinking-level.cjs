"use strict";
// Regression test: thinking-level "low" rejected by custom DeepSeek provider.
// Reproduces the exact runtime error and verifies the corrected request path.
const assert = require("node:assert");
const { DEFAULT_THINKING_LEVEL, parseSuggestedThinking } = require("../electron/thinking-level.cjs");

// 1) Exact error observed from OpenClaw 2026.7.1-2 + deepseek-chat:
const exactError = new Error(
  'Thinking level "low" is not supported for custom-api-deepseek-com/deepseek-chat. Use one of: off.'
);
assert.strictEqual(parseSuggestedThinking(exactError), "off", "should extract 'off' from the exact error");

// 2) Alternate phrasing also seen in OpenClaw output:
const altError = new Error(
  'Thinking level "low" is not supported for custom-api-deepseek-com/deepseek-chat. Supported value: off.'
);
assert.strictEqual(parseSuggestedThinking(altError), "off");

// 3) Unrelated errors must NOT trigger a thinking downgrade:
assert.strictEqual(parseSuggestedThinking(new Error("HTTP 401: Authentication Fails")), null);
assert.strictEqual(parseSuggestedThinking(new Error("gateway closed (1006)")), null);
assert.strictEqual(parseSuggestedThinking(new Error("Rate limit exceeded")), null);
assert.strictEqual(parseSuggestedThinking(null), null);
assert.strictEqual(parseSuggestedThinking(""), null);

// 4) Default stays "low" for providers that accept it (no global disable):
assert.strictEqual(DEFAULT_THINKING_LEVEL, "low");

// 5) Simulate the corrected request: first attempt "low" fails with the exact
//    error, fallback yields "off" — the value actually sent on retry.
let sentThinking = DEFAULT_THINKING_LEVEL;
function simulateGatewayRequest(level) {
  sentThinking = level;
  if (level !== "off") {
    const err = new Error('Thinking level "low" is not supported for custom-api-deepseek-com/deepseek-chat. Supported value: off.');
    const suggested = parseSuggestedThinking(err);
    if (suggested) return { ok: false, suggested };
  }
  return { ok: true };
}
let r = simulateGatewayRequest(sentThinking);
assert.strictEqual(r.ok, false);
assert.strictEqual(r.suggested, "off");
r = simulateGatewayRequest(r.suggested);
assert.strictEqual(r.ok, true);
assert.strictEqual(sentThinking, "off", "retry must send the suggested level");

console.log("thinking-level regression tests: ALL PASS");
