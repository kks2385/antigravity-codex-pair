import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import * as sdk from "sidecar_sdk";
import { liveSidecarFile, readJson, updateJsonFile } from "../../scripts/lib/common.mjs";
import { readLiveDiff, readLiveSnapshot } from "../../scripts/lib/live-trace.mjs";

const app = new sdk.SidecarApp();
const instance_id = randomUUID();
const health = JSON.stringify({ ok: true, instance_id });
app.page("/healthz", () => sdk.Response ? new sdk.Response(health, { contentType: "application/json" }) : health);
const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");
app.page("/", () => page);

// The SDK skips authentication for GET and when the host has supplied no token.
function liveApi(route, handler) {
  app.api(route, data => {
    if (!process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN) {
      return { status: 401, contentType: "application/json", body: '{"error":"unauthorized"}' };
    }
    const { job_id: jobId, etag, snapshot, conversationId: hostId = app.config?.conversationId || undefined,
      conversation_id: conversationId = hostId } = data;
    return handler({ jobId, conversationId, etag, snapshot });
  }, "POST");
}
liveApi("/api/live", ({ jobId, conversationId, etag }) => {
  const snapshot = readLiveSnapshot({ jobId, conversationId });
  return etag === snapshot.etag ? { unchanged: true, etag } : snapshot;
});
liveApi("/api/live/diff", readLiveDiff);

let registered = false, stopping = false;
function unregister() {
  if (!registered) return;
  try {
    updateJsonFile(liveSidecarFile, () =>
      readJson(liveSidecarFile, null)?.instance_id === instance_id ? null : undefined);
    registered = false;
  } catch { /* A stale registration cannot pass the instance check. */ }
}
function shutdown() {
  if (stopping) return;
  stopping = true;
  unregister();
  void app.close?.();
  if (process.connected) process.disconnect();
}
for (const signal of ["SIGINT", "SIGTERM", "disconnect"]) process.once(signal, shutdown);
process.once("exit", unregister);

const server = await app.run();
const port = server?.address?.()?.port;
if (!stopping && Number.isInteger(port) && port >= 1 && port <= 65535 && process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN) {
  try {
    updateJsonFile(liveSidecarFile, () => ({ pid: process.pid, port, instance_id, started_at: Date.now() }));
    registered = true;
  } catch { /* The pane can still serve authenticated requests without discovery. */ }
}
