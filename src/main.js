// Main thread: owns the worker, the canvas, and the controls. It never runs
// the simulation — it only renders the latest snapshot on requestAnimationFrame
// and forwards control messages. This keeps the page responsive no matter how
// heavy the sim gets in the worker.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const canvas = document.getElementById("view");
const ctx = canvas.getContext("2d");
const hud = document.getElementById("hud");
const status = document.getElementById("status");

// A stable island id per browser so a refresh restores the SAME island.
let islandId = localStorage.getItem("islandId");
if (!islandId) {
  islandId = "island-" + Math.random().toString(36).slice(2, 8);
  localStorage.setItem("islandId", islandId);
}

// Credentials: localStorage overrides the config.js constants.
const supa = {
  url: localStorage.getItem("SUPABASE_URL") || SUPABASE_URL,
  key: localStorage.getItem("SUPABASE_ANON_KEY") || SUPABASE_ANON_KEY,
};

const worker = new Worker(new URL("./worker.js", import.meta.url), {
  type: "module",
});
worker.postMessage({ type: "init", islandId, supa });

let frame = null;
let persist = false;
let lastSave = "";

function setStatus() {
  const mode = persist ? "persistent (Supabase)" : "in-memory only";
  status.innerHTML =
    `island <b>${islandId}</b> · ${mode}` + (lastSave ? ` · ${lastSave}` : "");
}
setStatus();

// Offscreen grid-sized buffer for the field, blitted scaled onto the canvas.
let buf, bufCtx, img;
function ensureBuffers(W, H) {
  if (buf && buf.width === W && buf.height === H) return;
  buf = document.createElement("canvas");
  buf.width = W;
  buf.height = H;
  bufCtx = buf.getContext("2d");
  img = bufCtx.createImageData(W, H);
}

worker.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === "frame") {
    frame = msg;
  } else if (msg.type === "ready") {
    persist = msg.persist;
    setStatus();
  } else if (msg.type === "side") {
    if (msg.saved) lastSave = "saved " + new Date(msg.at).toLocaleTimeString();
    else if (msg.error) lastSave = "save error: " + msg.error;
    setStatus();
  } else if (msg.type === "log") {
    lastSave = msg.msg;
    setStatus();
  }
};

function render() {
  if (frame) {
    const { W, H, energy, info, parts, metrics } = frame;
    ensureBuffers(W, H);

    const px = img.data;
    for (let i = 0; i < W * H; i++) {
      const e = Math.min(1, energy[i] * 0.35);
      const inf = Math.min(1, info[i] * 0.12);
      const o = i * 4;
      px[o] = 20 + e * 235; // warm = energy
      px[o + 1] = 15 + e * 160 + inf * 60;
      px[o + 2] = 30 + inf * 200; // cool = information
      px[o + 3] = 255;
    }
    bufCtx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(buf, 0, 0, canvas.width, canvas.height);

    const sx = canvas.width / W;
    const sy = canvas.height / H;
    for (let i = 0; i < parts.length; i += 4) {
      const en = parts[i + 2];
      const r = Math.max(1.2, Math.min(5, 1 + en * 0.03));
      ctx.beginPath();
      ctx.fillStyle = `hsl(${parts[i + 3] | 0} 85% 60%)`;
      ctx.arc(parts[i] * sx, parts[i + 1] * sy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    hud.innerHTML =
      `tick <b>${metrics.tick}</b> &nbsp; pop <b>${metrics.population}</b> &nbsp; ` +
      `avg&nbsp;energy <b>${metrics.avgEnergy.toFixed(1)}</b> &nbsp; ` +
      `avg&nbsp;age <b>${metrics.avgAge.toFixed(0)}</b><br>` +
      `births ${metrics.births} &nbsp; deaths ${metrics.deaths} &nbsp; ` +
      `ROI <b>${(metrics.efficiency ?? 0).toFixed(2)}×</b> &nbsp; ` +
      `lineages <b>${metrics.lineages ?? 0}</b> &nbsp; ` +
      `dominant <b>${((metrics.dominantShare ?? 0) * 100).toFixed(0)}%</b><br>` +
      `mutation <b>${(metrics.avgMutation ?? 0).toFixed(3)}</b> &nbsp; ` +
      `season <b>${(metrics.season ?? 1).toFixed(2)}×</b>`;
  }
  requestAnimationFrame(render);
}
render();

// --- Controls --------------------------------------------------------------
document.getElementById("pause").onclick = (e) => {
  const resume = e.target.textContent === "Resume";
  worker.postMessage({ type: "pause", value: resume });
  e.target.textContent = resume ? "Pause" : "Resume";
};
document.getElementById("reset").onclick = () =>
  worker.postMessage({ type: "reset" });
document.getElementById("save").onclick = () =>
  worker.postMessage({ type: "saveNow" });
document.getElementById("publish").onclick = () =>
  worker.postMessage({ type: "publishChampion" });
document.getElementById("seed").onclick = () =>
  worker.postMessage({ type: "seedFromPool" });
document.getElementById("speed").oninput = (e) =>
  worker.postMessage({ type: "speed", value: +e.target.value });
document.getElementById("mut").oninput = (e) => {
  worker.postMessage({ type: "mutation", value: +e.target.value });
  document.getElementById("mutval").textContent = (+e.target.value).toFixed(3);
};
canvas.onclick = (e) => {
  if (!frame) return;
  const rect = canvas.getBoundingClientRect();
  worker.postMessage({
    type: "splash",
    x: ((e.clientX - rect.left) / rect.width) * frame.W,
    y: ((e.clientY - rect.top) / rect.height) * frame.H,
  });
};
