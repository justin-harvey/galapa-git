// Track A — optional WebGPU renderer (M6). Pure browser API, no server, no
// build step: this is the whole "backend" for the visual upgrade. It renders
// the SAME lean snapshot the worker already streams (field energy/info channels
// + per-particle x/y/energy/hue), so the simulation itself is untouched and
// still runs as CPU JS in the Web Worker. The only win here is visual (GPU
// instanced particles with additive glow, field sampled as a texture) plus
// headroom to draw far more points than Canvas 2D.
//
// createWebGPURenderer(canvas) resolves to a { render(frame), label } object,
// or to null on ANY failure (no navigator.gpu, adapter/device request fails,
// etc.). It requests the adapter + device BEFORE touching the canvas context,
// so a failed init never locks the canvas out of the Canvas-2D fallback.

const WGSL = /* wgsl */ `
struct Uniforms {
  resolution : vec2f,   // canvas pixels
  grid       : vec2f,   // field cells (W,H)
};

@group(0) @binding(0) var<uniform> U : Uniforms;

// ---- Field background pass ------------------------------------------------
@group(0) @binding(1) var<storage, read> energy : array<f32>;
@group(0) @binding(2) var<storage, read> info   : array<f32>;

struct FieldVSOut {
  @builtin(position) pos : vec4f,
  @location(0)       uv  : vec2f,   // 0,0 = top-left
};

@vertex
fn vfield(@builtin(vertex_index) vi : u32) -> FieldVSOut {
  // Fullscreen triangle; no vertex buffer needed.
  var corners = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let p = corners[vi];
  var o : FieldVSOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv  = vec2f((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
  return o;
}

@fragment
fn ffield(i : FieldVSOut) -> @location(0) vec4f {
  let gx = u32(clamp(i.uv.x, 0.0, 0.999) * U.grid.x);
  let gy = u32(clamp(i.uv.y, 0.0, 0.999) * U.grid.y);
  let idx = gy * u32(U.grid.x) + gx;
  // Same color law as the other two render paths: warm = energy, cool = info.
  // Squared so the diffuse low-level wash sinks to a dark backdrop (noise in the
  // background) while concentrated peaks — sources + strong trails — stay bright
  // and observable instead of covering the cells drawn on top.
  var e   = min(1.0, energy[idx] * 0.35); e = e * e;
  var inf = min(1.0, info[idx] * 0.12);   inf = inf * inf;
  let r = (10.0 + e * 170.0) / 255.0;
  let g = (8.0 + e * 120.0 + inf * 50.0) / 255.0;
  let b = (18.0 + inf * 160.0) / 255.0;
  return vec4f(r, g, b, 1.0);
}

// ---- Particle pass (instanced, additive glow) -----------------------------
fn hue2(p : f32, q : f32, t0 : f32) -> f32 {
  var t = t0;
  if (t < 0.0) { t = t + 1.0; }
  if (t > 1.0) { t = t - 1.0; }
  if (t < 1.0 / 6.0) { return p + (q - p) * 6.0 * t; }
  if (t < 0.5)       { return q; }
  if (t < 2.0 / 3.0) { return p + (q - p) * (2.0 / 3.0 - t) * 6.0; }
  return p;
}

fn hsl2rgb(hDeg : f32, s : f32, l : f32) -> vec3f {
  let h = hDeg / 360.0;
  let q = select(l + s - l * s, l * (1.0 + s), l < 0.5);
  let p = 2.0 * l - q;
  return vec3f(hue2(p, q, h + 1.0 / 3.0), hue2(p, q, h), hue2(p, q, h - 1.0 / 3.0));
}

struct PartVSOut {
  @builtin(position) pos   : vec4f,
  @location(0)       local : vec2f,   // [-1,1] within the sprite quad
  @location(1)       color : vec3f,
};

@vertex
fn vpart(@builtin(vertex_index) vi : u32,
         @location(0) inst : vec4f /* x, y, energy, hue */,
         @location(1) aux  : vec2f /* bodySize, role (M4) */) -> PartVSOut {
  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0),
                                vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let c  = corners[vi];
  let en = inst.z;
  let role = aux.y;                      // 0 = edge/singleton, 1 = deep interior
  let multi = select(1.0, 1.15, aux.x > 1.5); // multicell cells a touch fuller
  // Cell body radius; tighter than the old glow sprite (no big halo now).
  let rad = clamp(2.0 + en * 0.03, 2.0, 7.0) * 1.6 * multi;
  // Field-space position -> NDC (flip y so row 0 is at the top).
  let ndc = vec2f(inst.x / U.grid.x * 2.0 - 1.0, 1.0 - inst.y / U.grid.y * 2.0);
  let off = c * rad / U.resolution * 2.0;
  var o : PartVSOut;
  o.pos   = vec4f(ndc + off, 0.0, 1.0);
  o.local = c;
  // Muted, desaturated hue so cells look organic, not neon. Lineage still reads.
  // Interior body cells render denser/brighter (M4 role tint) so a body shows a
  // bright core fading to a pale rim — matching the Canvas-2D path.
  o.color = hsl2rgb(inst.w, 0.42 + role * 0.18, 0.58 + role * 0.1);
  return o;
}

@fragment
fn fpart(i : PartVSOut) -> @location(0) vec4f {
  let d = length(i.local);
  // Translucent cytoplasm with a soft rim (alpha-blended, no additive bloom):
  // a faint nucleus brighten toward the center and a slightly brighter membrane
  // band near the edge read as a cell rather than a glowing dot.
  let edge     = 1.0 - smoothstep(0.86, 1.0, d);          // body alpha, soft rim
  let nucleus  = smoothstep(0.42, 0.0, d);                // center
  let membrane = smoothstep(0.6, 0.92, d) * (1.0 - smoothstep(0.92, 1.0, d));
  var col = i.color * 0.55;
  col = col + i.color * nucleus * 0.5;
  col = mix(col, i.color * 1.25, membrane * 0.6);
  let a = edge * 0.72;
  return vec4f(col, a);
}
`;

export async function createWebGPURenderer(canvas) {
  try {
    if (!("gpu" in navigator) || !navigator.gpu) return null;

    // Request adapter + device BEFORE grabbing the canvas context, so a
    // failure here leaves the canvas free for the Canvas-2D fallback.
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    if (!device) return null;

    const ctx = canvas.getContext("webgpu");
    if (!ctx) return null;
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: "opaque" });

    const module = device.createShaderModule({ code: WGSL });

    const fieldPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vfield" },
      fragment: { module, entryPoint: "ffield", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });

    const partPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module,
        entryPoint: "vpart",
        buffers: [
          {
            arrayStride: 20, // x, y, energy, hue, organismId (last ignored by shader)
            stepMode: "instance",
            attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }],
          },
          {
            // M4 aux instance stream: [bodySize, role] derived main-thread each
            // frame (annotateBodies). Separate buffer so the frozen stride-5
            // parts payload is untouched.
            arrayStride: 8,
            stepMode: "instance",
            attributes: [{ shaderLocation: 1, offset: 0, format: "float32x2" }],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: "fpart",
        targets: [
          {
            format,
            // Standard alpha blend -> translucent cells, no blow-out-to-white
            // bloom where they overlap (that was the cartoony look).
            blend: {
              color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
              alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
            },
          },
        ],
      },
      primitive: { topology: "triangle-strip" },
    });

    const uniformBuf = device.createBuffer({
      size: 16, // vec2f resolution + vec2f grid
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Lazily (re)allocated when the field size or particle count changes.
    let gridW = 0, gridH = 0;
    let energyBuf = null, infoBuf = null;
    let fieldBind = null, partBind = null;
    let instBuf = null, instCap = 0;
    let auxBuf = null, auxCap = 0, auxData = null;
    let lastRes = [0, 0], lastGrid = [0, 0];

    function ensureField(W, H) {
      if (W === gridW && H === gridH && energyBuf) return;
      gridW = W; gridH = H;
      const bytes = W * H * 4;
      energyBuf?.destroy();
      infoBuf?.destroy();
      energyBuf = device.createBuffer({
        size: bytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      infoBuf = device.createBuffer({
        size: bytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      fieldBind = device.createBindGroup({
        layout: fieldPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuf } },
          { binding: 1, resource: { buffer: energyBuf } },
          { binding: 2, resource: { buffer: infoBuf } },
        ],
      });
    }

    function ensureInstances(nFloats) {
      if (nFloats <= instCap && instBuf) return;
      instCap = Math.max(nFloats, 2500 * 5); // grow with headroom (stride-5 parts)
      instBuf?.destroy();
      instBuf = device.createBuffer({
        size: instCap * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }

    // Aux stream holds 2 floats/instance: [bodySize, role]. Grows in lockstep.
    function ensureAux(n) {
      if (n * 2 <= auxCap && auxBuf) return;
      auxCap = Math.max(n * 2, 2500 * 2);
      auxBuf?.destroy();
      auxBuf = device.createBuffer({
        size: auxCap * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      auxData = new Float32Array(auxCap);
    }

    // Particle pass only needs the uniform block; its own bind group layout.
    partBind = device.createBindGroup({
      layout: partPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
    });

    function render(frame) {
      const { W, H, energy, info, parts } = frame;
      ensureField(W, H);

      const resW = canvas.width, resH = canvas.height;
      if (resW !== lastRes[0] || resH !== lastRes[1] || W !== lastGrid[0] || H !== lastGrid[1]) {
        device.queue.writeBuffer(uniformBuf, 0, new Float32Array([resW, resH, W, H]));
        lastRes = [resW, resH];
        lastGrid = [W, H];
      }

      device.queue.writeBuffer(energyBuf, 0, energy);
      device.queue.writeBuffer(infoBuf, 0, info);

      const n = parts.length / 5;
      if (n > 0) {
        ensureInstances(parts.length);
        device.queue.writeBuffer(instBuf, 0, parts, 0, parts.length);
        // Interleave the main-thread body annotation into [bodySize, role] pairs.
        // Falls back to neutral (size 1, role 0) if annotation is absent.
        ensureAux(n);
        const bs = frame.bodySize, br = frame.bodyRole;
        for (let p = 0; p < n; p++) {
          auxData[p * 2] = bs ? bs[p] : 1;
          auxData[p * 2 + 1] = br ? br[p] : 0;
        }
        device.queue.writeBuffer(auxBuf, 0, auxData, 0, n * 2);
      }

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            clearValue: { r: 0.043, g: 0.051, b: 0.07, a: 1 }, // #0b0d12
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });

      pass.setPipeline(fieldPipeline);
      pass.setBindGroup(0, fieldBind);
      pass.draw(3);

      if (n > 0) {
        pass.setPipeline(partPipeline);
        pass.setBindGroup(0, partBind);
        pass.setVertexBuffer(0, instBuf);
        pass.setVertexBuffer(1, auxBuf);
        pass.draw(4, n);
      }

      pass.end();
      device.queue.submit([encoder.finish()]);
    }

    return { render, label: `WebGPU (${adapter.info?.vendor || "gpu"})` };
  } catch (err) {
    // Any failure -> null, caller falls back to Canvas 2D.
    console.warn("WebGPU renderer unavailable, falling back to Canvas 2D:", err);
    return null;
  }
}
