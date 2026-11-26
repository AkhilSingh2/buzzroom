'use strict';

/* Dumps the structure of a GLB so the stage code knows what it is wiring up:
   node tree, mesh + material names, animation names, and the model's real size. */

const fs = require('fs');
const path = require('path');

function readGlb(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('utf8', 0, 4) !== 'glTF') throw new Error('not a GLB');
  let offset = 12;
  let json = null;
  while (offset < buf.length) {
    const length = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    if (type === 0x4e4f534a) json = JSON.parse(buf.toString('utf8', offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  return json;
}

for (const file of process.argv.slice(2)) {
  const gltf = readGlb(file);
  const name = path.basename(file);
  const meshes = gltf.meshes || [];
  const prims = meshes.reduce((n, m) => n + m.primitives.length, 0);
  let tris = 0;
  for (const mesh of meshes) {
    for (const prim of mesh.primitives) {
      if (prim.indices != null) tris += (gltf.accessors[prim.indices].count / 3);
    }
  }

  console.log(`\n=== ${name} (${(fs.statSync(file).size / 1024).toFixed(0)} KB) ===`);
  console.log(`meshes: ${meshes.length} (${prims} primitives, ~${Math.round(tris)} triangles)`);
  console.log(`mesh names: ${meshes.map((m) => m.name).join(', ')}`);
  console.log(`materials: ${(gltf.materials || []).map((m) =>
    `${m.name}${m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorFactor
      ? ` rgba(${m.pbrMetallicRoughness.baseColorFactor.map((v) => v.toFixed(2)).join(',')})` : ''}`).join(' | ')}`);
  console.log(`images: ${(gltf.images || []).map((i) => i.uri || '(embedded)').join(', ') || 'none'}`);
  console.log(`skins: ${(gltf.skins || []).length}`);
  console.log(`animations: ${(gltf.animations || []).map((a) => a.name).join(', ') || 'none'}`);

  const nodes = gltf.nodes || [];
  const scene = gltf.scenes[gltf.scene || 0];
  const lines = [];
  function walk(index, depth) {
    const node = nodes[index];
    if (depth <= 2) {
      lines.push(`${'  '.repeat(depth)}- ${node.name || `node${index}`}${
        node.mesh != null ? ` [mesh ${node.mesh}]` : ''}`);
    }
    for (const child of node.children || []) walk(child, depth + 1);
  }
  for (const root of scene.nodes) walk(root, 0);
  console.log(`node tree (depth<=2):\n${lines.slice(0, 26).join('\n')}`);
  console.log(`total nodes: ${nodes.length}`);

  // Position accessors carry min/max, so the bounding box is exact.
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) {
    for (const prim of mesh.primitives) {
      const acc = gltf.accessors[prim.attributes.POSITION];
      if (!acc || !acc.min) continue;
      for (let i = 0; i < 3; i += 1) {
        min[i] = Math.min(min[i], acc.min[i]);
        max[i] = Math.max(max[i], acc.max[i]);
      }
    }
  }
  console.log(`bounds: x ${min[0].toFixed(2)}..${max[0].toFixed(2)}  y ${min[1].toFixed(2)}..${max[1].toFixed(2)}  z ${min[2].toFixed(2)}..${max[2].toFixed(2)}`);
  console.log(`=> height ${(max[1] - min[1]).toFixed(2)}, width ${(max[0] - min[0]).toFixed(2)}, feet at y=${min[1].toFixed(2)}`);
}
