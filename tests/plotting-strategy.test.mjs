// Deterministic unit tests for BambuPlot's plot-order strategies (stroke
// sequencing), endpoint joining, and SVG spiral fill ring connection.
//
//   Run with:  node tests/plotting-strategy.test.mjs
//
// The functions are extracted straight out of bambuplot-v1.2.0.html (same
// brace-matching extraction as tool-offset.test.mjs), so the tests exercise
// the real shipped code. Zero dependencies.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HTML_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'bambuplot-v1.2.6.html');
const html = readFileSync(HTML_PATH, 'utf8');

/* ---------- extraction (mirrors tool-offset.test.mjs) ---------- */

function skipString(src, i){
  const quote = src[i];
  i++;
  while(i < src.length){
    if(src[i] === '\\'){ i += 2; continue; }
    if(src[i] === quote) return i + 1;
    i++;
  }
  throw new Error('unterminated string');
}

function extractFunction(name){
  const sig = `function ${name}(`;
  const start = html.indexOf(sig);
  if(start < 0) throw new Error(`function ${name}() not found`);
  let i = html.indexOf('{', start + sig.length);
  let depth = 0;
  while(i < html.length){
    const c = html[i];
    if(c === '{') depth++;
    else if(c === '}'){
      depth--;
      if(depth === 0) return html.slice(start, i + 1);
      i++; continue;
    }
    else if(c === "'" || c === '"' || c === '`'){ i = skipString(html, i); continue; }
    else if(c === '/' && html[i + 1] === '/'){ while(i < html.length && html[i] !== '\n') i++; continue; }
    else if(c === '/' && html[i + 1] === '*'){
      const end = html.indexOf('*/', i + 2);
      i = end < 0 ? html.length : end + 2; continue;
    }
    i++;
  }
  throw new Error(`unbalanced braces in ${name}()`);
}

const FUNCS = [
  'strokeBBoxCenter', 'isClosedPts', 'entryOrientedStroke', 'strokeEntryDist',
  'strokesTravelLen', 'joinNearbyStrokes', 'orderStrokesForPlotting',
  'spiralConnectRings', 'cssIsDark', 'dotScribblePts', 'pathLen', 'connectConsecutiveStrokes',
  'toMachine', 'makeItemTransformer', 'isFinitePt', 'generateGCode',
  'fmt', 'clamp', 'dist', 'decimateStroke', 'simplifyPath',
].map(extractFunction).join('\n');

const NOZZLE_TOL_DECL = (html.match(/const NOZZLE_TOL = [^;]+;/) || [])[0];
if(!NOZZLE_TOL_DECL) throw new Error('NOZZLE_TOL declaration not found');

const STRATEGIES_DECL = (html.match(/const PLOT_STRATEGIES = \[.*?\];/) || [])[0];
if(!STRATEGIES_DECL) throw new Error('PLOT_STRATEGIES declaration not found');

const PEN_DECL = (html.match(/const pen = \{[\s\S]*?\};/) || [])[0];
if(!PEN_DECL) throw new Error('pen defaults object not found');

function makeApi(bedW, bedH, items = []){
  const factory = new Function('env', `
    ${PEN_DECL}
    ${STRATEGIES_DECL}
    ${NOZZLE_TOL_DECL}
    let bedW = env.bedW, bedH = env.bedH, items = env.items;
    const printer = {name: 'TestPrinter'};
    ${FUNCS}
    return {
      pen, setItems(list){ items = list; }, generateGCode,
      strokeBBoxCenter, isClosedPts, entryOrientedStroke, strokeEntryDist,
      strokesTravelLen, joinNearbyStrokes, orderStrokesForPlotting,
      spiralConnectRings, cssIsDark, dotScribblePts, pathLen, connectConsecutiveStrokes, decimateStroke,
    };
  `);
  return factory({bedW, bedH, items});
}

/* ---------- tiny assertion harness ---------- */

let passed = 0, failed = 0;
function ok(cond, msg){
  if(cond) passed++;
  else { failed++; console.error(`  FAIL: ${msg}`); }
}
function eq(actual, expected, msg){
  ok(Object.is(actual, expected), `${msg} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
function near(actual, expected, msg, eps = 1e-9){
  ok(Math.abs(actual - expected) <= eps, `${msg} (got ${actual}, want ${expected})`);
}
function section(name){ console.log(`· ${name}`); }

const P = (x, y) => ({x, y});
const S = (label, pts) => ({label, pts});
const segLen = pts => pts.reduce((t, p, i) => i ? t + Math.hypot(p.x - pts[i-1].x, p.y - pts[i-1].y) : t, 0);

/* ---------- tests ---------- */

section('defaults: authored order preserves old behaviour');
{
  ok(/plotStrategy\s*:\s*'authored'/.test(PEN_DECL), 'pen defaults declare plotStrategy authored');
  ok(/joinStrokes\s*:\s*false/.test(PEN_DECL), 'pen defaults declare joinStrokes false');
  const api = makeApi(256, 256);
  eq(api.pen.plotStrategy, 'authored', 'default strategy is authored');
  eq(api.pen.joinStrokes, false, 'default joinStrokes is false');
  const strokes = [S('a', [P(200,200), P(210,200)]), S('b', [P(10,10), P(20,10)])];
  const out = api.orderStrokesForPlotting(strokes, 'authored', P(0,0));
  eq(out[0].label, 'a', 'authored keeps first stroke first');
  eq(out[1].label, 'b', 'authored keeps second stroke second');
  eq(api.orderStrokesForPlotting(strokes, 'bogus', P(0,0))[0].label, 'a', 'unknown strategy falls back to authored');
}

section('nearest neighbour reduces pen-up travel');
{
  const api = makeApi(256, 256);
  // Authored order zig-zags across the bed; NN should walk it in order.
  const strokes = [
    S('far',   [P(240,240), P(250,240)]),
    S('near1', [P(10,10),   P(20,10)]),
    S('near2', [P(30,10),   P(40,10)]),
    S('mid',   [P(120,120), P(130,120)]),
  ];
  const authoredTravel = api.strokesTravelLen(strokes, P(0,0));
  const ordered = api.orderStrokesForPlotting(strokes, 'nearest', P(0,0));
  const nnTravel = api.strokesTravelLen(ordered, P(0,0));
  eq(ordered[0].label, 'near1', 'NN starts with the stroke nearest home');
  ok(nnTravel < authoredTravel, `NN travel (${nnTravel.toFixed(1)}) < authored (${authoredTravel.toFixed(1)})`);
  eq(ordered.length, 4, 'NN keeps every stroke exactly once');
  eq(new Set(ordered.map(s => s.label)).size, 4, 'NN does not duplicate strokes');
}

section('nearest neighbour: orientation and closed-stroke entry');
{
  const api = makeApi(256, 256);
  // Open stroke whose far endpoint is nearer to the pen -> reversed.
  const rev = api.entryOrientedStroke([P(100,0), P(10,0)], P(0,0));
  eq(rev[0].x, 10, 'open stroke reversed so nearer end starts');
  eq(rev[1].x, 100, 'open stroke reversed end is the old start');
  // Closed square: rotated to start at the vertex nearest the pen, still closed.
  const sq = [P(0,0), P(10,0), P(10,10), P(0,10), P(0,0)];
  const rot = api.entryOrientedStroke(sq, P(10,12));
  eq(rot[0].x, 10, 'closed stroke starts at nearest vertex (x)');
  eq(rot[0].y, 10, 'closed stroke starts at nearest vertex (y)');
  eq(rot[rot.length-1].x, rot[0].x, 'rotated closed stroke ends where it starts (x)');
  eq(rot[rot.length-1].y, rot[0].y, 'rotated closed stroke ends where it starts (y)');
  near(segLen(rot), 40, 'rotated closed stroke keeps the full perimeter (no segment lost)');
  eq(api.isClosedPts(sq), true, 'square detected closed');
  eq(api.isClosedPts([P(0,0), P(10,0)]), false, 'open segment not closed');
  near(api.strokeEntryDist(sq, P(10,12)), 2, 'entry distance to closed stroke is to nearest vertex');
}

section('centre-out / outside-in / scan ordering');
{
  const api = makeApi(256, 256);
  const strokes = [
    S('corner', [P(0,0), P(10,0)]),
    S('centre', [P(60,55), P(70,65)]),
    S('edge',   [P(120,60), P(130,60)]),
  ];
  const co = api.orderStrokesForPlotting(strokes, 'centerOut', P(0,0));
  eq(co[0].label, 'centre', 'centerOut starts at the design centre');
  const centre = P(65, 60); // bbox centre of all points: x 0..130, y 0..120
  const dists = co.map(s => {
    const c = api.strokeBBoxCenter(s.pts);
    return Math.hypot(c.x-centre.x, c.y-centre.y);
  });
  ok(dists[0] <= dists[1] && dists[1] <= dists[2], 'centerOut distances are non-decreasing');
  const oi = api.orderStrokesForPlotting(strokes, 'outsideIn', P(0,0));
  eq(oi[0].label, 'corner', 'outsideIn starts at the farthest stroke from centre');
  const scan = api.orderStrokesForPlotting(strokes, 'scan', P(0,0));
  const ys = scan.map(s => api.strokeBBoxCenter(s.pts).y);
  ok(ys[0] >= ys[1] && ys[1] >= ys[2], 'scan goes top (max Y) to bottom');
  eq(scan[0].label, 'centre', 'scan starts with the highest stroke');
}

section('joining nearby endpoints');
{
  const api = makeApi(256, 256);
  const a = S('a', [P(0,0), P(10,0)]);
  const b = S('b', [P(10.3,0), P(20,0)]);
  const joined = api.joinNearbyStrokes([a, b], 0.5);
  eq(joined.length, 1, 'gap 0.3mm within eps 0.5 joins into one stroke');
  eq(joined[0].pts.length, 3, 'joined stroke has both segments');
  eq(api.joinNearbyStrokes([a, b], 0.1).length, 2, 'gap 0.3mm outside eps 0.1 stays separate');
  // Reversed candidate joins too, and closed strokes are never merged.
  const c = S('c', [P(20,0), P(10.3,0)]);
  eq(api.joinNearbyStrokes([a, c], 0.5).length, 1, 'reversed endpoint also joins');
  const sq = S('sq', [P(30,0), P(40,0), P(40,10), P(30,10), P(30,0)]);
  const nearSq = S('n', [P(30.3,0), P(28,0)]);
  eq(api.joinNearbyStrokes([sq, nearSq], 0.5).length, 2, 'closed stroke is never merged into a chain');
  eq(api.joinNearbyStrokes([a, b], 0).length, 2, 'eps 0 disables joining');
  eq(a.pts.length, 2, 'joining does not mutate inputs');
}

section('spiral ring connection');
{
  const api = makeApi(256, 256);
  const outer = [P(0,0), P(100,0), P(100,100), P(0,100), P(0,0)];
  const inner = [P(10,10), P(90,10), P(90,90), P(10,90), P(10,10)];
  const joined = api.spiralConnectRings([outer, inner], 25);
  eq(joined.length, 1, 'concentric rings within threshold join into one spiral path');
  // outer 5 pts + inner 5 pts, minus nothing (hop > 0) = 10, spiral stays closed per ring
  eq(joined[0].length, 10, 'spiral contains both rings fully');
  near(segLen(joined[0]), 400 + 320 + Math.hypot(10,10) - 0, 'spiral length = outer + inner + entry hop', 1e-6);
  const far = [P(500,0), P(600,0), P(600,100), P(500,100), P(500,0)];
  eq(api.spiralConnectRings([outer, far], 25).length, 2, 'distant island does not connect (pen lifts)');
  // Open ring must not be rotated (no invented closing segment).
  const open = [P(0,50), P(50,50), P(50,60)];
  const afterOpen = api.spiralConnectRings([outer, open], 1000);
  eq(afterOpen.length, 1, 'open ring still joins when within threshold');
  const tail = afterOpen[0].slice(-3);
  eq(tail[0].x, 0, 'open ring appended in original direction (start preserved)');
  eq(tail[0].y, 50, 'open ring appended in original direction (start preserved)');
  eq(api.spiralConnectRings([], 25).length, 0, 'no rings -> no paths');
}

section('generateGCode integration');
{
  const item = (label, x, y, pts) => ({
    label, visible:true, unitW:10, unitH:10, width:10, height:10,
    rotation:0, x:x-5, y:y-5, paths:[pts],
  });
  // Local pts (5,5)..(6,5) land on world (x,y)..(x+1,y) via the test item.
  const items = [item('Shape: Far', 240, 120, [P(5,5), P(6,5)]), item('Shape: Near', 20, 120, [P(5,5), P(6,5)])];
  const authored = makeApi(256, 256, items);
  const gA = authored.generateGCode();
  ok(gA.text.indexOf('X240.000') < gA.text.indexOf('X20.000'), 'authored G-code plots far shape first');
  eq(gA.travelLen, gA.authoredTravelLen, 'authored travel equals itself');
  eq(gA.connectedCount, 0, 'different items are never connected pen-down');
  ok(gA.text.includes('; Plot order: authored + 0 joins pen-down'), 'authored header reports (zero) pen-down joins');

  const nn = makeApi(256, 256, items);
  nn.pen.plotStrategy = 'nearest';
  const gN = nn.generateGCode();
  ok(gN.text.indexOf('X20.000') < gN.text.indexOf('X240.000'), 'nearest G-code plots near shape first');
  ok(gN.travelLen < gN.authoredTravelLen, `nearest travel ${gN.travelLen} < authored ${gN.authoredTravelLen}`);
  ok(gN.text.includes('; Plot order: nearest'), 'G-code header names the strategy');
  eq(gN.strategy, 'nearest', 'result reports the strategy used');

  const co = makeApi(256, 256, items);
  co.pen.plotStrategy = 'centerOut';
  const gC = co.generateGCode();
  ok(gC.text.includes('; Plot order: centerOut'), 'centerOut header line present');
  eq(gC.strokeCount, 2, 'centerOut keeps both strokes');
}

section('dot reinforcement (micro-scribble for sub-mm strokes)');
{
  const api = makeApi(256, 256);
  eq(api.pen.dotReinforce, true, 'dot reinforcement is on by default');
  eq(api.pathLen([P(0,0), P(3,4)]), 5, 'pathLen sanity');
  const scrib = api.dotScribblePts([P(100,100), P(100.5,100)]);
  eq(scrib.length, 19, 'scribble has 19 points (18 steps + start)');
  const c = {x:100.25, y:100};
  let maxR = 0;
  for(const p of scrib) maxR = Math.max(maxR, Math.hypot(p.x-c.x, p.y-c.y));
  ok(maxR <= 0.2501, `scribble stays within 0.25mm of centre (max ${maxR.toFixed(3)})`);
  near(Math.hypot(scrib[0].x-c.x, scrib[0].y-c.y), 0.25, 'scribble starts at outer radius', 1e-9);
  near(Math.hypot(scrib[scrib.length-1].x-c.x, scrib[scrib.length-1].y-c.y), 0.06, 'scribble ends near centre (r=0.06)', 1e-6);
  const edge = api.dotScribblePts([P(0,0), P(0.4,0)]);
  ok(edge.every(p => p.x>=0 && p.y>=0 && p.x<=256 && p.y<=256), 'scribble points clamped inside the bed');

  const item = (label, x, y, pts) => ({
    label, visible:true, unitW:10, unitH:10, width:10, height:10,
    rotation:0, x:x-5, y:y-5, paths:[pts],
  });
  const tiny = [item('Shape: Dot', 100, 100, [P(5,5), P(5.5,5)])];
  const gOn = makeApi(256, 256, tiny).generateGCode();
  const movesOn = (gOn.text.match(/G1 X/g) || []).length;
  ok(movesOn >= 15, `reinforced 0.5mm dot emits a scribble (${movesOn} G1 moves)`);
  const offApi = makeApi(256, 256, tiny);
  offApi.pen.dotReinforce = false;
  const gOff = offApi.generateGCode();
  eq((gOff.text.match(/G1 X/g) || []).length, 1, 'unreinforced 0.5mm segment is a single move');
  const longApi = makeApi(256, 256, [item('Shape: Line', 100, 100, [P(5,5), P(15,5)])]);
  eq((longApi.generateGCode().text.match(/G1 X/g) || []).length, 1, 'long stroke untouched by reinforcement');
  ok(html.includes('id="dotReinforceCheck"'), 'dot reinforcement checkbox exists');
}

section('pen-down line connection (hatch fills without per-line lifts)');
{
  const api = makeApi(256, 256);
  eq(api.pen.connectLines, true, 'line connection on by default');
  eq(api.pen.connectEpsMm, 2, 'default bridge distance 2mm');
  // Boustrophedon hatch lines: ends 0.3mm from the next start.
  const l1 = S('fill', [P(0,0), P(50,0)]);
  const l2 = S('fill', [P(50,0.3), P(0,0.3)]);
  const l3 = S('fill', [P(0,0.6), P(50,0.6)]);
  const merged = api.connectConsecutiveStrokes([l1, l2, l3], 2);
  eq(merged.length, 1, 'adjacent hatch lines merge into one continuous stroke');
  eq(merged[0].pts.length, 6, 'merged stroke keeps every point incl. bridges');
  // Bridge segment (50,0) -> (50,0.3) is drawn pen-down as a normal segment.
  eq(merged[0].pts[2].y, 0.3, 'bridge lands on the next line start');
  eq(l1.pts.length, 2, 'inputs not mutated');
  // Far-apart lines stay separate (pen lifts there).
  const far = S('fill', [P(0,10), P(50,10)]);
  eq(api.connectConsecutiveStrokes([l1, far], 2).length, 2, 'gap beyond eps keeps the lift');
  eq(api.connectConsecutiveStrokes([l1, l2], 0).length, 2, 'eps 0 disables connection');
  // Different items never bridge into each other.
  const other = S('other', [P(50,0.3), P(0,0.3)]);
  eq(api.connectConsecutiveStrokes([l1, other], 2).length, 2, 'different labels never connect');
  // Tiny dot scribbles are never bridged into worms.
  const dot = S('fill', api.dotScribblePts([P(50,5), P(50.4,5)]));
  eq(api.connectConsecutiveStrokes([l1, dot], 2).length, 2, 'dot-sized stroke is not bridged');

  // Integration: 3 hatch lines in one item -> a single pen-down stroke.
  const item = {
    label:'Shape: Hatch', visible:true, unitW:100, unitH:10, width:100, height:10,
    rotation:0, x:0, y:0,
    paths:[
      [P(0,0), P(50,0)],
      [P(50,0.3), P(0,0.3)],
      [P(0,0.6), P(50,0.6)],
    ],
  };
  const on = makeApi(256, 256, [item]);
  const gOn = on.generateGCode();
  eq(gOn.strokeCount, 1, 'connected hatch emits ONE pen-down stroke');
  eq(gOn.connectedCount, 2, 'two pen-down joins reported');
  eq((gOn.text.match(/G1 Z0\.500/g) || []).length, 1, 'pen lowers once for the whole fill');
  ok(gOn.text.includes('2 joins pen-down'), 'header reports the joins');
  const offApi = makeApi(256, 256, [item]);
  offApi.pen.connectLines = false;
  const gOff = offApi.generateGCode();
  eq(gOff.strokeCount, 3, 'with connection off every line lifts');
  eq((gOff.text.match(/G1 Z0\.500/g) || []).length, 3, 'pen lowers per line when off');
  ok(html.includes('id="connectLinesCheck"'), 'connect-lines checkbox exists');
  ok(html.includes('id="connectEpsMm"'), 'bridge distance select exists');
}

section('stroke decimation (dense points become smooth continuous lines)');
{
  const api = makeApi(256, 256);
  // Dense semicircle: 201 points, ~0.31mm apart along the arc... actually
  // r=20 semicircle length ~62.8mm / 200 ≈ 0.31mm — use r=20 with 800 steps
  // (~0.08mm apart) to simulate Catmull-Rom/arc oversampling.
  const dense = [];
  for(let i=0;i<=800;i++){
    const a = Math.PI*i/800;
    dense.push(P(100+20*Math.cos(a), 100+20*Math.sin(a)));
  }
  const out = api.decimateStroke(dense);
  ok(out.length < dense.length/4, `dense arc decimated (${dense.length} -> ${out.length} points)`);
  eq(out[0].x, dense[0].x, 'start point preserved');
  eq(out[0].y, dense[0].y, 'start point preserved (y)');
  const lastOut = out[out.length-1], lastIn = dense[dense.length-1];
  eq(lastOut.x, lastIn.x, 'end point preserved');
  eq(lastOut.y, lastIn.y, 'end point preserved (y)');
  let minInterior = Infinity;
  for(let i=1;i<out.length-1;i++){
    minInterior = Math.min(minInterior, Math.hypot(out[i].x-out[i-1].x, out[i].y-out[i-1].y));
  }
  ok(minInterior >= 0.3 - 1e-9, `interior segments >= 0.3mm (min ${minInterior.toFixed(3)})`);
  // Straight two-point and already-sparse strokes pass through unchanged.
  eq(api.decimateStroke([P(0,0), P(50,0)]).length, 2, 'two-point stroke unchanged');
  const sparse = [P(0,0), P(10,5), P(20,0)];
  eq(api.decimateStroke(sparse).length, 3, 'sparse corner stroke unchanged');

  // Integration: a dense-arc item generates far fewer G1 moves, endpoints intact.
  const item = {
    label:'Text: Arc', visible:true, unitW:256, unitH:256, width:256, height:256,
    rotation:0, x:0, y:0, paths:[dense],
  };
  const g = makeApi(256, 256, [item]).generateGCode();
  const moves = (g.text.match(/G1 X/g) || []).length;
  ok(moves < dense.length/4 && moves >= 5, `dense arc emits ${moves} moves (was ${dense.length-1} points)`);
  ok(g.text.includes('G0 X120.000 Y156.000'), 'first move still lands on the original start point');
}

section('SVG ink classification (KiCad copper blue counts as ink)');
{
  const api = makeApi(256, 256);
  eq(api.cssIsDark('#4D7FC4'), true, 'KiCad copper blue is ink (old RGB-average test said white)');
  eq(api.cssIsDark('#4d7fc4'), true, 'lowercase hex works');
  eq(api.cssIsDark('rgb(77,127,196)'), true, 'rgb() form of the same blue is ink');
  eq(api.cssIsDark('#000000'), true, 'black is ink');
  eq(api.cssIsDark('#ffffff'), false, 'white is background');
  eq(api.cssIsDark('#eeeeee'), false, 'light grey stays background');
  eq(api.cssIsDark('#ffff99'), true, 'saturated pale colour counts as ink');
  eq(api.cssIsDark('none'), false, 'none is not ink');
  eq(api.cssIsDark('white'), false, 'named white is background');
  eq(api.cssIsDark('black'), true, 'named black is ink');
  ok(html.includes("ctx.fill(g.evenOdd ? 'evenodd' : 'nonzero')"), 'fill-rule evenodd is honoured when painting fills');
  ok(html.includes('evenOdd:!!s.evenOdd'), 'evenOdd flag survives into parsed SVG groups');
}

section('UI + persistence wiring (static)');
{
  ok(html.includes('id="plotStrategy"'), 'plot strategy select exists');
  for(const v of ['authored','nearest','centerOut','outsideIn','scan']){
    ok(html.includes(`value="${v}"`), `strategy option ${v} exists`);
  }
  ok(html.includes('id="joinStrokesCheck"'), 'join checkbox exists');
  ok(html.includes('id="joinEpsMm"'), 'join tolerance select exists');
  ok(html.includes("pen.plotStrategy=e.target.value"), 'strategy select persists on change');
  ok((html.match(/PLOT_STRATEGIES\.includes\(data\.pen\.plotStrategy\)/g) || []).length >= 2,
    'loadPrefs + applyLoadedProfile both restore plotStrategy');
  ok(html.includes('id="svgStyle"') && html.includes('value="spiral"'), 'SVG spiral fill option exists');
  ok(html.includes('id="svgConvPreview"'), 'SVG conversion preview canvas exists');
  ok(html.includes('id="svgConvStats"'), 'SVG conversion preview stats element exists');
  ok(html.includes('function updateSvgConversionPreview('), 'conversion preview renderer exists');
  ok(html.includes('svgConvTimer=setTimeout(updateSvgConversionPreview, 250)'), 'conversion preview updates are debounced');
  ok(html.includes("document.getElementById('imgAngle').addEventListener('change', scheduleSvgConversionPreview)"), 'angle changes refresh the conversion preview');
  ok(html.includes("document.getElementById('imgCross').addEventListener('change', scheduleSvgConversionPreview)"), 'cross-hatch toggle refreshes the conversion preview');
  ok(html.includes('buildSpiralSvgPaths'), 'spiral builder exists');
  ok((html.match(/r\.mode==='spiral'/g) || []).length >= 1, 'spiral recipe regenerates on resize');
}

/* ---------- result ---------- */
console.log(`\n${passed} passed, ${failed} failed`);
if(failed > 0) process.exitCode = 1;
