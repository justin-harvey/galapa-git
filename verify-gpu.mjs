// Headless WebGPU verification harness for the Track B GPU engine.
//
// Launches a Chromium with WebGPU enabled (Vulkan: real GPU or llvmpipe
// software fallback), loads the sim, and checks that the GPU engine actually
// lives (adapter, ticking, births/deaths, export) AND that the default CPU path
// is untouched. This is a MANUAL verification tool, deliberately NOT a standing
// dependency of this zero-build project.
//
// To run:
//   1) serve the repo:   python3 -m http.server 8777   (from the repo root)
//   2) install the driver into a temp dir (not the repo manifest):
//        npm i -D playwright-core
//      and have a Chromium with WebGPU — any of:
//        - a Playwright-cached chromium (~/.cache/ms-playwright/chromium-*/…)
//        - $CHROME_BIN pointing at a Chrome/Chromium binary
//   3) node verify-gpu.mjs
//
// On Linux headless, WebGPU needs the flags in `args` below (Vulkan + unsafe
// webgpu; swiftshader guarantees a software adapter if no GPU is reachable).

import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Find a Chromium with WebGPU: $CHROME_BIN, else newest Playwright cache entry.
function findChrome() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN))
    return process.env.CHROME_BIN;
  const root = path.join(os.homedir(), ".cache/ms-playwright");
  const dirs = fs.existsSync(root)
    ? fs.readdirSync(root).filter((d) => d.startsWith("chromium-")).sort()
    : [];
  for (const d of dirs.reverse()) {
    const b = path.join(root, d, "chrome-linux/chrome");
    if (fs.existsSync(b)) return b;
  }
  throw new Error("no Chromium found (set CHROME_BIN or install a Playwright chromium)");
}

const CHROME = findChrome();
const BASE = process.env.FIELDSIM_BASE || "http://localhost:8777";

const args = [
  "--no-sandbox",
  "--disable-gpu-sandbox",
  "--enable-unsafe-webgpu",
  "--enable-features=Vulkan",
  "--enable-unsafe-swiftshader", // guarantees a software GPU if HW fails
  "--use-angle=vulkan",
];

const log = (...a) => console.log(...a);
const results = {};

function hookPage(page, tag) {
  page.on("console", (m) => {
    const t = m.text();
    if (/error|fail|invalid|warn|webgpu|wgsl|dawn|vulkan|adapter/i.test(t))
      log(`  [${tag} console.${m.type()}] ${t}`);
  });
  page.on("pageerror", (e) => log(`  [${tag} PAGEERROR] ${e.message}`));
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args });

try {
  // ---- GPU adapter sanity (independent of the app) ----
  {
    const page = await browser.newContext().then((c) => c.newPage());
    hookPage(page, "probe");
    await page.goto(BASE + "/index.html");
    const info = await page.evaluate(async () => {
      if (!("gpu" in navigator) || !navigator.gpu) return { gpu: false };
      try {
        const a = await navigator.gpu.requestAdapter();
        if (!a) return { gpu: true, adapter: false };
        const d = await a.requestDevice();
        return {
          gpu: true,
          adapter: true,
          device: !!d,
          info: a.info ? { vendor: a.info.vendor, architecture: a.info.architecture, description: a.info.description } : null,
        };
      } catch (e) {
        return { gpu: true, adapter: false, error: String(e) };
      }
    });
    results.adapter = info;
    log("ADAPTER PROBE:", JSON.stringify(info));
    await page.close();
  }

  // ---- GPU engine liveness ----
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    hookPage(page, "gpu");
    await page.goto(BASE + "/index.html?engine=gpu");
    await page.waitForTimeout(1500);
    const status1 = await page.locator("#status").innerText().catch(() => "");
    await page.waitForTimeout(5000); // let it run
    const status2 = await page.locator("#status").innerText().catch(() => "");
    const hud = await page.locator("#hud").innerText().catch(() => "");
    const parse = (s) => {
      const g = (re) => { const m = s.match(re); return m ? Number(m[1]) : null; };
      return {
        tick: g(/tick\s+([\d.]+)/i),
        pop: g(/pop\s+([\d.]+)/i),
        births: g(/births\s+([\d.]+)/i),
        deaths: g(/deaths\s+([\d.]+)/i),
        roi: g(/ROI\s+([\d.]+)/i),
      };
    };
    results.gpu = { status: status2, hud: parse(hud), rawHud: hud };
    log("GPU STATUS (t≈1.5s):", status1.replace(/\s+/g, " "));
    log("GPU STATUS (t≈6.5s):", status2.replace(/\s+/g, " "));
    log("GPU HUD:", hud.replace(/\s+/g, " "));

    // ---- Export genomes via the download path ----
    try {
      const dl = await Promise.all([
        page.waitForEvent("download", { timeout: 8000 }),
        page.click("#export"),
      ]).then(([d]) => d);
      const tmp = path.join(os.tmpdir(), "gpu-export.json");
      await dl.saveAs(tmp);
      const dump = JSON.parse(fs.readFileSync(tmp, "utf8"));
      const g0 = dump.genomes && dump.genomes[0];
      results.export = {
        count: dump.genomes ? dump.genomes.length : 0,
        tick: dump.tick,
        sampleShape: g0 ? { Wxh: g0.Wxh?.length, Woh: g0.Woh?.length, chemGain: g0.chemGain?.length, params: g0.params } : null,
      };
      log("GPU EXPORT:", JSON.stringify(results.export));
    } catch (e) {
      results.export = { error: String(e.message || e) };
      log("GPU EXPORT FAILED:", e.message || e);
    }
    await ctx.close();
  }

  // ---- CPU regression: default page untouched ----
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    hookPage(page, "cpu");
    await page.goto(BASE + "/index.html");
    await page.waitForTimeout(5000);
    const status = await page.locator("#status").innerText().catch(() => "");
    const hud = await page.locator("#hud").innerText().catch(() => "");
    const tick = (hud.match(/tick\s+(\d+)/i) || [])[1];
    const pop = (hud.match(/pop\s+(\d+)/i) || [])[1];
    results.cpu = { status: status.replace(/\s+/g, " "), tick: Number(tick), pop: Number(pop) };
    log("CPU STATUS:", results.cpu.status);
    log("CPU HUD:", hud.replace(/\s+/g, " "));
    await ctx.close();
  }
} finally {
  await browser.close();
}

// ---- verdict ----
log("\n=== VERDICT ===");
const g = results.gpu?.hud || {};
const gpuLive = g.pop > 0 && g.tick > 0;
const gpuTurnover = g.births > 0 || g.deaths > 0;
const exportOk = results.export?.count > 0;
const cpuLive = results.cpu?.pop > 0 && results.cpu?.tick > 0;
log("adapter:", results.adapter?.adapter ? "OK " + (results.adapter.info?.description || results.adapter.info?.vendor || "") : "FAIL");
log("gpu engine live (pop>0, tick>0):", gpuLive ? "PASS" : "FAIL", JSON.stringify(g));
log("gpu births/deaths nonzero:", gpuTurnover ? "PASS" : "FAIL");
log("gpu export genomes:", exportOk ? "PASS (" + results.export.count + ")" : "FAIL");
log("gpu status shows GPU engine:", /GPU compute/.test(results.gpu?.status || "") ? "PASS" : "FAIL");
log("cpu default still runs:", cpuLive ? "PASS" : "FAIL", JSON.stringify(results.cpu));
