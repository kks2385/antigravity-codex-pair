#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateCatalog } from "./lib/reverse-models.mjs";

const sources = {
  releases: "https://antigravity.google/api/releases.json",
  models: "https://antigravity.google/docs/models.md",
  headless: "https://antigravity.google/docs/cli/headless.md",
  business: "https://antigravity.google/docs/business/models/",
};
const start = "<!-- antigravity-codex-bridge:reverse-models -->";
const end = "<!-- /antigravity-codex-bridge:reverse-models -->";
const title = "Review Antigravity model catalog changes";
const slug = /^[a-z][a-z0-9_.-]{1,118}[a-z0-9]$/;
const split = /^(.+)-(low|medium|high|xhigh|max)$/;
const normalize = name => name.toLowerCase().replace(/[ ._-]/g,"");
const levels = text => [...new Set(text.toLowerCase().match(/\b(?:low|medium|high|xhigh|max)\b/g))];

function parse(name, raw) {
  const rows = [];
  if (name === "releases") {
    const id = JSON.parse(raw)?.latest?.models?.version;
    if (typeof id === "string" && slug.test(id)) rows.push({id});
  }
  if (name === "headless") {
    const block = /\x60{3}(?:bash|shell|console|sh)?\s*\$?\s*agy models\s*\x60{3}\s*\x60{3}(?:plaintext|text|txt|console)?\s*([\s\S]*?)\x60{3}/i.exec(raw)?.[1];
    for (const line of block?.split("\n") ?? []) {
      const id = line.trim().split(/\s+/)[0];
      if (slug.test(id) && id.includes("-")) rows.push({id, variant:true});
    }
  }
  if (name === "models") {
    const table = raw.replaceAll("\r","").match(/^\|\s*Model\s*\|[^\n]*Free[^\n]*Pro[^\n]*Ultra[^\n]*Enterprise[^\n]*\n((?:\|[^\n]+\n?)+)/im);
    for (const line of table?.[1].split("\n") ?? []) {
      const [, cell, ...checks] = line.split("|");
      if (!cell || !checks.slice(0,4).every(v=>/[✅❌]/u.test(v)) || checks.length < 4) continue;
      const label = cell.replace(/!\[.*?\]\(.*?\)/g,"").replace(/\[([^\]]+)\]\(.*?\)/g,"$1")
        .replace(/\(thinking\).*/i,"").trim();
      if (!/^[\w .()-]{2,100}$/.test(label)) continue;
      const plans = [["free","plus"],["pro"],["ultra"],["enterprise"]].flatMap((list,i)=>checks[i].includes("✅") ? list : []);
      rows.push({label,plans});
    }
    // A missing row in a plan table or example does not establish removal.
    for (const [, id] of raw.matchAll(/(?:^|\s)\x60([a-z][a-z0-9_.-]{1,118})\x60 (?:is deprecated|has been (?:removed|retired)|is no longer available)\b/gi)) {
      rows.push({id, retired:true});
    }
  }
  if (name === "business") {
    // Only inspect code cells in model tables. Keep the level placeholder
    // distinct from HTML and read its legend, not arbitrary CLI examples.
    const html = raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace(/&lt;level&gt;/gi,"LEVELTOKEN");
    const legend = html.replace(/<[^>]+>/g," ").replace(/\s+/g," ")
      .match(/available at [^.:]{0,40}thinking levels[^:]{0,40}:([^.;]{1,160})/i)?.[1];
    const defaults = legend?.match(/(low|medium|high|xhigh|max)\s*\(default\)/i)?.[1]?.toLowerCase();
    for (const table of html.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? []) {
      for (const [,id,variable] of table.matchAll(/<code\b[^>]*>\s*([a-z][a-z0-9_.-]+?)(-LEVELTOKEN)?\s*<\/code>/g)) {
        if (!slug.test(id) || !id.includes("-")) continue;
        if (variable && !levels(legend ?? "").length) throw new Error("Unrecognized thinking level legend");
        rows.push({id, levels:variable ? levels(legend) : undefined, default_effort:variable ? defaults : undefined});
      }
    }
  }
  if (!rows.some(r=>!r.retired)) throw new Error("Unrecognized model source");
  return rows;
}

async function readSource(url) {
  const res = await fetch(url, {signal:AbortSignal.timeout(15000),redirect:"error"});
  if (!res.ok) throw new Error("Unavailable source");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    if ((bytes += chunk.length) > 4*1024*1024) throw new Error("Oversized response");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function checkModels(catalog, read = readSource) {
  const {families} = validateCatalog(catalog);
  const report = {new_family:[], new_variant:[], metadata_changed:[], possibly_removed:[], source_error:[]};
  const byId = new Map(families.flatMap(f=>f.variants.map(v=>[v.id,f])));
  const byFamily = new Map(families.map(f=>[f.family,f]));
  const parsed = await Promise.all(Object.entries(sources).map(async ([name,url]) => {
    try { return [name,parse(name,await read(url))]; }
    catch { return [name,null]; }
  }));
  for (const [name,rows] of parsed) {
    if (!rows) { report.source_error.push(name); continue; }
    const add = (key,value) => report[key].push(name + " · " + value);
    for (const row of rows) {
      if (row.label) {
        if (row.label === "Orchestrator") continue;
        const f = families.find(f=>normalize(f.label)===normalize(row.label));
        if (!f) add("new_family",row.label);
        else if ([...f.plans].sort().join() !== row.plans.sort().join()) {
          add("metadata_changed",f.family + " plans → " + row.plans.join(", "));
        }
        continue;
      }
      const {id} = row;
      if (row.retired) {
        if (byId.has(id) || byFamily.has(id)) add("possibly_removed",id);
        continue;
      }
      const base = id.match(split)?.[1] ?? id;
      const f = byFamily.get(base) ?? byId.get(id);
      if (!f) {
        const preview = id.endsWith("-preview") && byFamily.has(id.slice(0,-8));
        add(preview ? "metadata_changed" : "new_family",preview ? "preview ID " + id : base);
      } else if (row.levels) {
        for (const effort of row.levels) {
          if (!f.variants.some(v=>v.effort===effort)) add("new_variant",id + "-" + effort);
        }
        if (row.default_effort && f.default_effort !== row.default_effort) {
          add("metadata_changed",id + " default → " + row.default_effort);
        }
      } else if (!byId.has(id) && (row.variant || base !== id)) add("new_variant",id);
    }
  }
  if (report.source_error.length) report.possibly_removed = [];
  for (const key in report) report[key] = [...new Set(report[key])].sort();
  return report;
}

export function issueBody(report) {
  const lines = [start, "Review these signals against the linked sources before editing the catalog. No changes were applied."];
  for (const [key,rows] of Object.entries(report)) {
    lines.push("", "### " + key + " (" + rows.length + ")");
    for (const row of rows.slice(0,50)) lines.push("- `" + row.replace(/[^\w .,()→·-]/g,"").slice(0,170) + "`");
    if (rows.length > 50) lines.push("- Showing the first 50 results.");
  }
  lines.push("", Object.entries(sources).map(([name,url]) => "[" + name + "](" + url + ")").join(" · "), end);
  return lines.join("\n");
}

// The only writable resource is the marked section of one bot-owned issue.
// Look through closed issues too, so a maintainer can acknowledge a known diff.
export async function syncIssue(report, api) {
  const body = issueBody(report);
  const changes = Object.values(report).some(rows=>rows.length);
  let issue;
  for (let page=1; ; page++) {
    const list = await api("GET","?state=all&creator=github-actions%5Bbot%5D&per_page=100&page=" + page);
    issue = list.find(i=>!i.pull_request && i.user?.login==="github-actions[bot]" && i.body?.includes(start));
    if (issue || list.length < 100) break;
  }
  if (!issue) return changes ? api("POST","",{title,body}) : undefined;
  const a = issue.body.indexOf(start), b = issue.body.indexOf(end);
  if (b < a || a !== issue.body.lastIndexOf(start) || b !== issue.body.lastIndexOf(end)) throw new Error("Invalid issue markers");
  const updated = issue.body.slice(0,a) + body + issue.body.slice(b + end.length);
  if (updated !== issue.body) await api("PATCH","/" + issue.number,{body:updated,
    ...(changes && issue.state === "closed" ? {state:"open"} : {})});
}

async function publish(report) {
  const {GITHUB_REPOSITORY:repo,GITHUB_TOKEN:token,GITHUB_ACTIONS} = process.env;
  if (!token || GITHUB_ACTIONS !== "true" || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Issue publishing requires GitHub Actions");
  await syncIssue(report, async (method,suffix,data) => {
    const res = await fetch("https://api.github.com/repos/" + repo + "/issues" + suffix, {
      method, redirect:"error", signal:AbortSignal.timeout(15000),
      headers:{Authorization:"Bearer " + token, Accept:"application/vnd.github+json","Content-Type":"application/json"},
      body: data && JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Issue API status " + res.status);
    return res.json();
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(fs.readFileSync(new URL("../catalog/reverse-models.json", import.meta.url),"utf8"));
  const report = await checkModels(catalog);
  console.log(JSON.stringify(report,null,2));
  if (process.argv[2] === "--issue") await publish(report);
}
