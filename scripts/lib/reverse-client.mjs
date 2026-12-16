import http from "node:http";
import { daemonFile, readJson } from "./common.mjs";

export const offline = "Open Antigravity Desktop and enable Codex Reverse Bridge in Automations / Sidecars (sidecar://dashboard).";
export function daemonRequest(method, args, timeout = 20000, signal) {
  return new Promise((resolve, reject) => {
    let info;
    try { info = readJson(daemonFile); } catch { return reject(new Error(offline)); }
    const { port, token } = info;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) return reject(new Error(offline));
    const req = http.request({ host: "127.0.0.1", port, path: "/" + method, method: "POST", signal,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" } }, res => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", chunk => {
        data += chunk;
        if (data.length > 2_000_000) req.destroy(new Error("Oversized sidecar response."));
      });
      res.on("error", () => reject(new Error(offline)));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(data);
          if (res.statusCode === 200) return resolve(parsed);
          const failure = new Error(parsed.error || offline);
          if (typeof parsed.error_code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(parsed.error_code)) {
            failure.details = { error_code: parsed.error_code };
            for (const key of ["candidates", "suggested_models", "supported_efforts"]) {
              if (Array.isArray(parsed[key])) failure.details[key] = parsed[key];
            }
            for (const key of ["conversation_id", "active_job_id"]) {
              if (typeof parsed[key] === "string" && /^[\w-]{1,160}$/.test(parsed[key])) failure.details[key] = parsed[key];
            }
            if (parsed.can_wait === true && failure.details.active_job_id) failure.details.can_wait = true;
            if (typeof parsed.next_action === "string" && parsed.next_action.length <= 512 &&
                !/[\p{Cc}\u2028\u2029]/u.test(parsed.next_action)) failure.details.next_action = parsed.next_action;
          }
          reject(failure);
        } catch { reject(new Error("Invalid Desktop sidecar response.")); }
      });
    });
    req.on("error", err => reject(new Error(err.name === "AbortError" ? "Request cancelled." : offline)));
    req.setTimeout(timeout, () => req.destroy());
    req.end(JSON.stringify(args));
  });
}
