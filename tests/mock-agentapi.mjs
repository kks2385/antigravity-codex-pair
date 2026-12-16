// This executable only speaks to the in-process mock on loopback.
import assert from "node:assert/strict";
const [command, flag, conversationId, prompt, ...extra] = process.argv.slice(2);
assert.equal(command, "send-message");
assert.equal(flag, "--as-user");
assert.equal(extra.length, 0);
assert.match(prompt, /^\[Codex Reverse Delegation\]/);
assert.match(process.env.ANTIGRAVITY_LS_ADDRESS, /^127\.0\.0\.1:\d+$/);
const response = await fetch("http://" + process.env.ANTIGRAVITY_LS_ADDRESS + "/mock-user", {
  method: "POST", headers: { "x-antigravity-csrf-token": process.env.ANTIGRAVITY_CSRF_TOKEN },
  body: JSON.stringify({ conversationId, prompt, project: process.env.ANTIGRAVITY_PROJECT_ID ?? null }), redirect: "error",
});
if (!response.ok) {
  // Error text after launch cannot prove a spawn failure and must stay out of MCP results.
  console.error("mock agentapi ENOENT after launch", prompt);
  process.exitCode = 1;
}
