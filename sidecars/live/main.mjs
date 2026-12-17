import { readFileSync } from "node:fs";
import { SidecarApp } from "sidecar_sdk";
import { readLiveDiff, readLiveSnapshot } from "../../scripts/lib/live-trace.mjs";

const app = new SidecarApp();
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
app.run();
