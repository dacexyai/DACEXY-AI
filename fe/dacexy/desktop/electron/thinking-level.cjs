"use strict";

// Thinking-level compatibility helper.
//
// DACEXY requests thinking="low" by default because most providers accept it.
// Some models (e.g. the custom DeepSeek provider custom-api-deepseek-com/
// deepseek-chat) only support "off" and reject anything else with:
//   Thinking level "low" is not supported for <provider>/<model>.
//   Supported value: off.
// or:
//   ... Use one of: off.
//
// parseSuggestedThinking extracts the server-suggested level so DACEXY can
// retry once with a compatible value instead of failing the whole task. Other
// providers are unaffected: the default stays "low" and the fallback only
// engages when the runtime itself reports the requested level unsupported.

const DEFAULT_THINKING_LEVEL = "low";

const SUGGESTED_PATTERNS = [
  /thinking level[^\n]*not supported[^\n]*?(?:supported value|use one of)\s*:?\s*"?([a-zA-Z][a-zA-Z0-9_-]*)/i,
  /supported (?:thinking )?values?\s*:?\s*"?([a-zA-Z][a-zA-Z0-9_-]*)/i,
];

function parseSuggestedThinking(error) {
  const msg = String(error?.message || error || "");
  if (!/thinking level/i.test(msg) || !/not supported/i.test(msg)) return null;
  for (const re of SUGGESTED_PATTERNS) {
    const m = msg.match(re);
    if (m?.[1]) {
      const level = m[1].toLowerCase();
      if (level !== DEFAULT_THINKING_LEVEL) return level;
    }
  }
  return null;
}

module.exports = { DEFAULT_THINKING_LEVEL, parseSuggestedThinking };
