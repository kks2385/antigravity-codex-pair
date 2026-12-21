import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { checkModels, issueBody, syncIssue } from "../scripts/check-reverse-models.mjs";

const baseline = JSON.parse(fs.readFileSync(new URL("../catalog/reverse-models.json",import.meta.url),"utf8"));
const fence = "`".repeat(3);
function fixture(overrides = {}) {
  const data = {
    "/api/releases.json": JSON.stringify({latest:{models:{version:"gemini-helium"}}}),
    "/docs/models.md": [
      "| Model | Free & Google AI Plus | Google AI Pro | Google AI Ultra | Enterprise |",
      "| --- | --- | --- | --- | --- |",
      "| ![](/assets/icon.png)[Gemini Helium](/blog/helium) | ✅ | ✅ | ✅ | ✅ |",
      "| ![](/assets/icon.png)[Gemini Neon](/blog/neon) | ❌ | ✅† | ✅ | ✅ |",
      "| Gemini Carbon | ❌ | ✅ | ✅ | ✅ |",
      "| Gemini Hydrogen | ✅ | ✅ | ✅ | ✅ |",
      "| Gemini Argon | ❌ | ❌ | ❌ | ✅ |",
      "| ![](/assets/icon.png)Claude Opus 5.5 (thinking)** | ❌ | ✅ | ✅ | ✅ |",
      "| [Orchestrator](/models) | ❌ | ✅ | ✅ | ✅ |",
      "", "This is a partial list.",
    ].join("\r\n"),
    "/docs/cli/headless.md": [
      fence+"bash","agy models",fence,fence+"plaintext","gemini-helium-high   Helium (High)",
      "gemini-4-neon-xhigh   Neon (XHigh)",
      "gemini-pro-orchestrator    Orchestrator (Carbon)","...",fence,"unrelated-123   Elsewhere"
    ].join("\n"),
    "/docs/business/models/": [
      "<script>fake</script><table><tr><td><code>gemini-4-carbon</code></td></tr>",
      "<tr><td><code>gemini-helium</code></td></tr>",
      "<tr><td><code>claude-opus-5-5-&lt;level&gt;</code></td></tr></table>",
      "<p>Available at three thinking levels (&lt;level&gt;): low, medium (default), high.</p>",
    ].join(""),
  };
  const read = url => {
    const parsed = new URL(url);
    assert.equal(parsed.origin,"https://antigravity.google");
    return data[parsed.pathname];
  };
  Object.assign(data,overrides);
  return {data,read};
}
const empty = {new_family:[],new_variant:[],metadata_changed:[],possibly_removed:[],source_error:[]};

test("inspection handles official table shapes and truncated CLI examples without inferring removals", async () => {
  const {read} = fixture();
  assert.deepEqual(await checkModels(baseline,read),empty);
  const calls = [];
  await syncIssue(empty,(method)=>{calls.push(method);return [];});
  assert.deepEqual(calls,["GET"]);
});

test("a documented Max level is a review signal and does not change the Desktop catalog", async () => {
  const {data,read} = fixture();
  data["/docs/business/models/"] = data["/docs/business/models/"]
    .replace("</table>","<tr><td><code>claude-sonnet-5-5-&lt;level&gt;</code></td></tr></table>")
    .replace("three thinking levels","four thinking levels").replace("high.","high, and max.");
  const result = await checkModels(baseline,read);
  assert.deepEqual(result,{...empty,new_variant:["business · claude-opus-5-5-max","business · claude-sonnet-5-5-max"]});
  for (const id of ["claude-opus-5-5","claude-sonnet-5-5"]) {
    const family = baseline.families.find(f=>f.family===id);
    assert.equal(family.default_effort,"medium");
    assert.deepEqual(family.variants.map(v=>v.effort),["low","medium","high"]);
  }
});

test("inspection flags family, variant, plan, default and explicit removal signals, suppresses removals on source errors", async () => {
  const {data,read} = fixture();
  data["/api/releases.json"] = JSON.stringify({latest:{models:{version:"gemini-5-nova"}}});
  data["/docs/cli/headless.md"] = data["/docs/cli/headless.md"].replace("gemini-4-neon-xhigh","gemini-4-carbon-xhigh");
  data["/docs/business/models/"] = data["/docs/business/models/"].replace("medium (default), high", "medium, high (default)");
  data["/docs/models.md"] = data["/docs/models.md"].replace("❌","✅") + "\n`gemini-4-argon` is deprecated.";
  const result = await checkModels(baseline,read);
  assert.deepEqual(result.new_family,["releases · gemini-5-nova"]);
  assert.deepEqual(result.new_variant,["headless · gemini-4-carbon-xhigh"]);
  assert.equal(result.metadata_changed.length,2);
  assert.deepEqual(result.possibly_removed,["models · gemini-4-argon"]);
  data["/docs/cli/headless.md"] = "<html>not documentation</html>";
  data["/docs/business/models/"] = "<table><code>claude-opus-5-5-&lt;level&gt;</code></table>";
  const broken = await checkModels(baseline,read);
  assert.deepEqual(broken.source_error,["business","headless"]);
  assert.deepEqual(broken.possibly_removed,[]);
  const offline = await checkModels(baseline,()=>{throw new Error("secret network details");});
  assert.equal(offline.source_error.length,4);
  assert(!issueBody(offline).includes("secret"));
});

test("only one marked bot issue is created or patched, with pagination, safe text and preserved maintainer notes",async () => {
  const changed = {...empty, new_family:["new-id @all <script>"]};
  const calls = [];
  const bot = {login:"github-actions[bot]"};
  const fake = {number:1,body:issueBody(changed),user:{login:"someone"}};
  const api = async (method,url,payload) => {
    if (method==="GET") return [fake,{...fake,user:bot,pull_request:{}}];
    calls.push({method,url,payload});
  };
  await syncIssue(changed,api);
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,"POST");
  const body = calls[0].payload.body;
  assert(body.startsWith("<!-- antigravity-codex-pair:reverse-models -->\n"));
  assert(body.endsWith("\n<!-- /antigravity-codex-pair:reverse-models -->"));
  assert.doesNotMatch(body,/@|<script>/);
  const issue = {number:15,user:bot,state:"closed",body:"retained\n"+body+"\nhuman note"};
  const paged = async (method,url,payload) => method === "GET"
    ? url.endsWith("page=1") ? Array(100).fill(fake) : [issue] : api(method,url,payload);
  await syncIssue(changed,paged);
  assert.equal(calls.length,1);
  await syncIssue({...empty,source_error:["headless"]},paged);
  assert.equal(calls.length,2);
  assert.equal(calls[1].method,"PATCH");
  assert.equal(calls[1].url,"/15");
  assert.equal(calls[1].payload.state,"open");
  assert.match(calls[1].payload.body,/^retained[\s\S]*source_error[\s\S]*human note$/);
  issue.body += body;
  await assert.rejects(syncIssue(changed,paged),/Invalid issue markers/);
  assert.equal(calls.length,2);
});
