// M4 legibility: per-frame body annotation. Derives each particle's body size
// and an interior/edge role from organismId + positions, so the renderers can
// outline bodies and tint cells by role WITHOUT widening the stride-5 parts
// payload the frozen GPU compute path depends on. Pure + side-effect free on the
// input (writes bodySize/bodyRole onto the frame), so it's unit-testable in Node.
//
// Cheap: clusters are small and the pairwise role scan is bounded by cluster
// size, not population. Torus wrap is ignored (a body straddling the seam just
// under-counts a few interior links) — the same simplification the M1 tether
// renderer makes.

export const ROLE_R2 = 25; // (5 grid units)^2 — "touching" body-mates define interior

// parts: stride-5 Float32Array [x, y, energy, hue, organismId] per particle.
// Returns { size, role } typed arrays (length = particle count) and attaches
// them to `frame` as bodySize / bodyRole when a frame is given.
export function annotateBodies(frame) {
  const parts = frame.parts;
  const n = parts.length / 5;
  const size = new Float32Array(n); // size of the body this cell belongs to
  const role = new Float32Array(n); // 0 = edge/singleton, 1 = deep interior
  const groups = new Map();
  for (let p = 0; p < n; p++) {
    const org = parts[p * 5 + 4];
    let arr = groups.get(org);
    if (!arr) { arr = []; groups.set(org, arr); }
    arr.push(p);
  }
  for (const arr of groups.values()) {
    const k = arr.length;
    for (const p of arr) size[p] = k;
    if (k < 2) continue; // singleton stays role 0 / size 1
    for (let a = 0; a < k; a++) {
      const pa = arr[a] * 5;
      let close = 0;
      for (let b = 0; b < k; b++) {
        if (b === a) continue;
        const pb = arr[b] * 5;
        const dx = parts[pa] - parts[pb], dy = parts[pa + 1] - parts[pb + 1];
        if (dx * dx + dy * dy <= ROLE_R2) close++;
      }
      role[arr[a]] = Math.min(1, close / 3); // 3+ touching mates reads as interior
    }
  }
  frame.bodySize = size;
  frame.bodyRole = role;
  return { size, role };
}
