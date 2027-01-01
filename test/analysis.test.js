'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inspect, limits } = require('../src/meshcheck.js');

const fixture = file => fs.readFileSync(path.join(__dirname, 'fixtures', file));
const example = file => fs.readFileSync(path.join(__dirname, '..', 'examples', file));
const check = (input, ext = 'obj') => inspect(Buffer.from(input), ext).report;
const vertices = 'v 0 0 0\nv 1 0 0\nv 0 1 0\n';

test('cube dimensions, area and triangulated topology', () => {
  const r = check(example('cube.obj'));
  assert.deepEqual(r.bounds, { min: [0, 0, 0], max: [20, 20, 20], size: [20, 20, 20] });
  assert.deepEqual([r.vertices, r.edges, r.triangles, r.components, r.surfaceArea], [8, 18, 12, 1, 2400]);
  assert.equal(r.watertight, true);
  assert.equal(r.unit, 'unitless');
});

test('pulley pair isolates an open boundary', () => {
  assert.ok(check(example('pulley.obj')).watertight);
  const r = check(example('open-pulley.obj'));
  assert.equal(r.issues.boundaryEdges, 22);
  assert.equal(r.samples.boundaryEdges.length, 8);
  assert.equal(r.watertight, false);
});

test('duplicate and zero-area triangles do not change retained topology', () => {
  const r = check(fixture('dirty.obj'));
  assert.equal(r.triangles, 4);
  assert.equal(r.vertices, 4);
  assert.equal(r.surfaceArea, .5);
  assert.deepEqual(r.samples.degenerateTriangles, [3, 4]);
  assert.deepEqual(r.samples.duplicateTriangles, [{ triangle: 2, original: 1 }]);
  assert.equal(r.issues.boundaryEdges, 3);
  assert.deepEqual(r.bounds.max, [2, 1, 0]);
});

test('an all-degenerate mesh is never vacuously watertight', () => {
  const r = check(vertices + 'f 1 1 1');
  assert.deepEqual([r.watertight, r.components, r.analyzedTriangles], [false, 0, 0]);
});

test('relative degeneracy threshold at different scales', () => {
  for (const n of [1e-10, 1, 1e9]) {
    const triangle = h => check('v 0 0 0\nv ' + n + ' 0 0\nv 0 ' + h * n + ' 0\nf 1 2 3');
    assert.equal(triangle(1e-13).issues.degenerateTriangles, 1);
    assert.equal(triangle(1e-11).issues.degenerateTriangles, 0);
  }
});

test('cycling a thin face preserves the closed block and reversing it still flags winding', () => {
  const block = fixture('thin-face.obj').toString();
  // Twice the area is about 2.00006e-8, just above 1e-12 * 20000.
  for (const order of ['1 3 2', '3 2 1', '2 1 3']) {
    const r = check(block.replace('f 1 3 2', 'f ' + order));
    assert.equal(r.issues.degenerateTriangles, 0, order);
    assert.equal(r.issues.boundaryEdges, 0);
    assert.equal(r.analyzedTriangles, 14);
    assert.equal(r.surfaceArea, 28000);
    assert.ok(r.watertight);
  }
  const reversed = check(block.replace('f 1 3 2', 'f 2 3 1'));
  assert.equal(reversed.issues.windingConflicts, 3);
  assert.equal(reversed.issues.degenerateTriangles, 0);
  assert.equal(reversed.watertight, false);
});

test('all six corner orders agree below, on and above the relative area threshold', () => {
  for (const h of [9.99e-13, 1e-12, 1.001e-12]) {
    const points = 'v 0 0 0\nv 1 0 0\nv 0.5 ' + h + ' 0\n';
    for (const order of ['1 2 3', '2 3 1', '3 1 2', '1 3 2', '3 2 1', '2 1 3']) {
      const r = check(points + 'f ' + order);
      assert.equal(r.issues.degenerateTriangles, h <= 1e-12 ? 1 : 0);
      assert.equal(r.surfaceArea, h <= 1e-12 ? 0 : h / 2);
    }
  }
});

test('three faces on one edge are a single non-manifold component', () => {
  const r = check(fixture('fold.obj'));
  assert.deepEqual([r.components, r.issues.nonManifoldEdges, r.issues.boundaryEdges], [1, 1, 6]);
  assert.deepEqual(r.samples.nonManifoldEdges, [[[0, 0, 0], [1, 0, 0]]]);
});

test('point contact between shells is detected even without bad edges', () => {
  const r = check(fixture('pinch.obj'));
  assert.deepEqual([r.components, r.issues.boundaryEdges, r.issues.nonManifoldEdges], [2, 0, 0]);
  assert.deepEqual(r.samples.splitFanVertices, [[0, 0, 0]]);
  assert.equal(r.watertight, false);
});

test('disconnected closed shells pass when separated', () => {
  const r = check(fixture('pinch.obj').toString().replace('f 1 6 5', 'v -1 -1 -1\nf 8 6 5')
    .replace('f 1 5 7', 'f 8 5 7').replace('f 6 1 7', 'f 6 8 7'));
  assert.equal(r.components, 2);
  assert.ok(r.watertight);
});

test('inconsistent winding across four shared edges fails a closed box', () => {
  const r = check(example('cube.obj').toString().replace('4 3 2 1', '1 2 3 4'));
  assert.equal(r.issues.windingConflicts, 4);
  assert.equal(r.issues.boundaryEdges, 0);
  assert.equal(r.watertight, false);
});

test('duplicate triangle fails even when remaining mesh is closed', () => {
  const r = check(example('cube.obj') + 'f 4 3 2\n');
  assert.equal(r.issues.duplicateTriangles, 1);
  assert.equal(r.watertight, false);
});

test('supports negative indices, comments, UTF-8 BOM and validated auxiliary records', () => {
  const prefix = '\uFEFFmtllib ignored.mtl\n' + vertices + 'vt .5 .2\nvn 0 0 1\n';
  for (const face of ['-3 -2 -1', '1/1 2/1 3/1', '1//1 2//1 3//1', '-3/1/1 2/1/1 3/-1/-1']) {
    assert.equal(check(prefix + 'f ' + face + ' # note').surfaceArea, .5);
  }
});

test('invalid OBJ data gives a bounded line diagnostic', () => {
  for (const bad of ['f 1 0 3', 'f 1 2 4', 'f 1/1 2/1 3/1', 'f 1/ 2/ 3/', 'f 1 2',
    'f 1 2 -4', 'v NaN 0 0', 'v 1e-999 0 0', 'v 1e50 0 0', 'v 0x4 0 0',
    'v 1 2 3 4', 'l 1 2', 'f ' + '1 '.repeat(33), 'v'.repeat(4100)]) {
    assert.throws(() => check(vertices + bad), /Line 4/);
  }
  assert.throws(() => check(vertices), /No triangles/);
  assert.throws(() => check([255]), /UTF-8/);
});

test('refuses nonplanar, crossed and concave polygons', () => {
  const points = vertices + 'v 1 1 0\nv 1 1 .01\nv .2 .2 0\n';
  for (const face of ['1 2 5 3', '1 2 3 4', '1 2 6 4 3']) {
    assert.throws(() => check(points + 'f ' + face), /convex/);
  }
});

test('ASCII STL welds positions and handles multiple solids, CRLF and case', () => {
  const text = example('sphere.stl').toString().toUpperCase().replaceAll('\n', '\r\n');
  const r = check(text, 'stl');
  assert.equal(r.vertices, 66);
  assert.equal(r.triangles, 128);
  assert.ok(r.watertight);
  assert.equal(check(text + text, 'stl').issues.duplicateTriangles, 128);
});

test('ASCII structure and normals are validated', () => {
  const input = fixture('truncated.stl').toString();
  assert.throws(() => check(input, 'stl'), /Truncated/);
  assert.throws(() => check(input.replace('endloop', 'endfacet'), 'stl'), /Expected endloop/);
  assert.throws(() => check(input.replace('normal 0', 'normal NaN'), 'stl'), /decimal/);
});

function binary() {
  const data = Buffer.alloc(134);
  data.write('solid misleading header');
  data.writeUInt32LE(1, 80);
  data.writeFloatLE(1, 108);
  data.writeFloatLE(1, 124);
  data.writeUInt16LE(12, 132);
  return data;
}

test('binary STL with solid header, offset view and attribute bytes', () => {
  const input = Buffer.concat([Buffer.alloc(7), binary()]).subarray(7);
  const r = inspect(input, 'STL').report;
  assert.equal(r.format, 'binary-stl');
  assert.equal(r.surfaceArea, .5);
  assert.equal(r.issues.boundaryEdges, 3);
});

test('rejects truncated, trailing, nonfinite and spoofed binary data', () => {
  for (const input of [binary().subarray(0, 129), Buffer.concat([binary(), Buffer.alloc(1)])]) {
    assert.throws(() => check(input, 'stl'), /mismatch/);
  }
  const data = binary();
  data.writeFloatLE(NaN, 96);
  assert.throws(() => check(data, 'stl'), /finite/);
  data.writeUInt32LE(0xffffffff, 80);
  assert.throws(() => check(data, 'stl'), /mismatch/);
});

test('enforces resource limits and rejects unsupported formats', () => {
  assert.throws(() => inspect(Buffer.alloc(limits.bytes + 1), 'obj'), /8 MiB/);
  assert.throws(() => check(vertices + 'f 1 2 3\n'.repeat(limits.triangles + 1)), /Triangle limit/);
  assert.throws(() => check(vertices, 'ply'), /Expected/);
});
