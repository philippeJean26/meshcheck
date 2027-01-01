(function (root) {
  'use strict';
  const { parse, limits, sub, cross, dot } =
    typeof module === 'object' ? require('./parse.js') : root.MeshParser;

  const tolerance = 1e-12;
  const sampleSize = 8;
  const units = ['unitless', 'mm', 'cm', 'm', 'in'];

  // One forest tracks shells, a second tracks face fans around each vertex.
  function forest(n) {
    const parents = new Int32Array(n).fill(-1);
    function find(x) {
      while (parents[x] >= 0) {
        if (parents[parents[x]] >= 0) parents[x] = parents[parents[x]];
        x = parents[x];
      }
      return x;
    }
    function join(x, y) {
      let a = find(x), b = find(y);
      if (a === b) return;
      if (parents[a] > parents[b]) [a, b] = [b, a];
      parents[a] += parents[b];
      parents[b] = a;
    }
    return { find, join };
  }

  // Break equal-length ties by position, since IDs depend on encounter order.
  const comparePosition = (p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2];

  function analyze(mesh, unit) {
    if (!units.includes(unit)) throw new Error('Unsupported unit label');
    const vertices = [], faces = [], edges = new Map(), seen = new Map();
    const positions = new Map();
    const min = [Infinity, Infinity, Infinity], max = min.map(() => -Infinity);
    function weld(index) {
      const point = mesh.vertices[index];
      const key = point.join(',');
      if (!positions.has(key)) {
        positions.set(key, vertices.length);
        vertices.push(point);
        point.forEach((n, i) => {
          min[i] = Math.min(min[i], n);
          max[i] = Math.max(max[i], n);
        });
      }
      return positions.get(key);
    }

    const degenerate = [], duplicate = [];
    const components = forest(mesh.faces.length);
    const corners = forest(3 * mesh.faces.length);
    const points = ids => ids.map(id => vertices[id]);
    let area = 0;
    for (const [i, source] of mesh.faces.entries()) {
      const ids = source.map(weld);
      // Use a temporary array for measurements only. The original IDs retain winding.
      const [a, b, c] = points(ids).sort(comparePosition);
      const ab = sub(b, a), ac = sub(c, a), bc = sub(c, b);
      const ab2 = dot(ab, ab), ac2 = dot(ac, ac), bc2 = dot(bc, bc);
      const longestSquared = Math.max(ab2, ac2, bc2);
      // Cross the two shorter edges to limit cancellation on thin triangles.
      const normal = longestSquared === ab2 ? cross(ac, bc) :
        longestSquared === ac2 ? cross(ab, bc) : cross(ab, ac);
      const twiceArea = Math.hypot(...normal);
      if (twiceArea <= tolerance * longestSquared) {
        degenerate.push(i + 1);
        continue;
      }
      const key = ids.slice().sort((x, y) => x - y).join(',');
      if (seen.has(key)) {
        duplicate.push({ triangle: i + 1, original: seen.get(key) });
        continue;
      }
      seen.set(key, i + 1);
      area += twiceArea / 2;
      const f = faces.length;
      faces.push(ids);
      for (let j = 0; j < 3; j++) {
        const k = (j + 1) % 3;
        const forward = ids[j] < ids[k];
        const [lo, hi] = forward ? [j, k] : [k, j];
        const u = ids[lo], v = ids[hi];
        // All IDs are below limits.vertices, so the key fits exactly in a Number.
        const edgeKey = u * limits.vertices + v;
        const first = edges.get(edgeKey);
        if (!first) {
          edges.set(edgeKey, {
            u, v, f, lo, hi, forward, count: 1, conflict: false,
          });
        } else {
          first.count++;
          first.conflict = first.forward === forward;
          components.join(f, first.f);
          corners.join(3 * f + lo, 3 * first.f + first.lo);
          corners.join(3 * f + hi, 3 * first.f + first.hi);
        }
      }
    }

    const boundary = [], nonManifold = [], winding = [];
    for (const e of edges.values()) {
      if (e.count === 1) boundary.push([e.u, e.v]);
      else if (e.count > 2) nonManifold.push([e.u, e.v]);
      else if (e.conflict) winding.push([e.u, e.v]);
    }

    const shells = new Set(), fans = new Map(), pinched = new Set();
    for (const [f, face] of faces.entries()) {
      shells.add(components.find(f));
      face.forEach((id, j) => {
        const fan = corners.find(3 * f + j);
        if (!fans.has(id)) fans.set(id, fan);
        else if (fans.get(id) !== fan) pinched.add(id);
      });
    }

    const issues = {
      boundaryEdges: boundary.length,
      nonManifoldEdges: nonManifold.length,
      windingConflicts: winding.length,
      splitFanVertices: pinched.size,
      degenerateTriangles: degenerate.length,
      duplicateTriangles: duplicate.length,
    };
    const edgeSamples = list => list.slice(0, sampleSize).map(points);
    const report = {
      schemaVersion: 1, format: mesh.format, unit,
      bounds: { min, max, size: sub(max, min) },
      vertices: vertices.length, triangles: mesh.faces.length,
      analyzedTriangles: faces.length, edges: edges.size,
      surfaceArea: area, components: shells.size,
      issues, watertight: faces.length > 0 && Object.values(issues).every(n => !n),
      samples: {
        boundaryEdges: edgeSamples(boundary),
        nonManifoldEdges: edgeSamples(nonManifold),
        windingConflicts: edgeSamples(winding),
        splitFanVertices: points([...pinched].slice(0, sampleSize)),
        degenerateTriangles: degenerate.slice(0, sampleSize),
        duplicateTriangles: duplicate.slice(0, sampleSize),
      },
    };
    return { report, geometry: { vertices, faces, boundary, nonManifold, winding, pinched: [...pinched] } };
  }

  function inspect(bytes, extension, unit = 'unitless') {
    return analyze(parse(bytes, extension), unit);
  }

  const api = { inspect, limits, units: Object.freeze(units) };
  if (typeof module === 'object') module.exports = api;
  else root.MeshCheck = api;
})(globalThis);
