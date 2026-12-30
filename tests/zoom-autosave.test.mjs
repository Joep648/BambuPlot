// Deterministic unit tests for BambuPlot's bed zoom/pan math and project
// autosave serialization.
//
//   Run with:  node tests/zoom-autosave.test.mjs
//
// Functions are extracted straight out of bambuplot-v1.2.6.html (same
// brace-matching extraction as the other test files).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HTML_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'bambuplot-v1.2.6.html');
const html = readFileSync(HTML_PATH, 'utf8');

/* ---------- extraction ---------- */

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

const FUNCS = ['panForAnchor', 'serializeProjectItems'].map(extractFunction).join('\n');

function makeApi(){
  const factory = new Function(`
    let pxPerMm = 1;
    const RULER = 26;
    ${FUNCS}
    return {
      setPxPerMm(v){ pxPerMm = v; },
      panForAnchor, serializeProjectItems,
    };
  `);
  return factory();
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

/* ---------- tests ---------- */

section('zoom anchor math: mm point stays under the cursor');
{
  const api = makeApi();
  // After a relayout pxPerMm changed 2 -> 3; mm (50,30) was under client
  // (400,300) with canvas rect at (100,50). panForAnchor must keep it there.
  api.setPxPerMm(3);
  const pan = api.panForAnchor({x:50, y:30}, 400, 300, 100, 50);
  // inverse mapping with the new pan returns the same mm point
  near(((400-100) - 26 - pan.x) / 3, 50, 'anchor X invariant after zoom');
  near(((300-50) - pan.y) / 3, 30, 'anchor Y invariant after zoom');
  // A second anchor/mm pair, different scale.
  api.setPxPerMm(0.8);
  const pan2 = api.panForAnchor({x:12.5, y:200}, 640, 480, 40, 90);
  near(((640-40) - 26 - pan2.x) / 0.8, 12.5, 'anchor X invariant (zoomed out)');
  near(((480-90) - pan2.y) / 0.8, 200, 'anchor Y invariant (zoomed out)');
  // Origin anchor: pan must place mm origin exactly at anchor minus ruler.
  api.setPxPerMm(2);
  const pan3 = api.panForAnchor({x:0, y:0}, 126, 50, 100, 50);
  eq(pan3.x, 0, 'origin at ruler edge -> panX 0');
  eq(pan3.y, 0, 'origin at top edge -> panY 0');
}

section('project serialization for autosave');
{
  const api = makeApi();
  const base = {
    id:'it1', type:'image', label:'Image', paths:[[{x:0,y:0},{x:5,y:5}]],
    unitW:10, unitH:10, x:3, y:4, width:20, height:20, rotation:15, visible:true,
  };
  // Raster image recipe: Image element becomes imgSrc data URL.
  const withImg = {...base, recipe:{kind:'image', img:{src:'data:image/png;base64,AAA'}, threshold:140, invert:false, density:4, angle:0, cross:false}};
  const [s1] = api.serializeProjectItems([withImg]);
  eq(s1.recipe.kind, 'image', 'image recipe kept');
  eq(s1.recipe.imgSrc, 'data:image/png;base64,AAA', 'image src stored as imgSrc');
  eq(s1.recipe.img, undefined, 'raw Image element is not serialized');
  eq(s1.recipe.threshold, 140, 'image recipe params preserved');
  eq(s1.x, 3, 'position preserved'); eq(s1.rotation, 15, 'rotation preserved');
  ok(s1.paths === withImg.paths, 'paths carried over');
  ok(JSON.stringify(s1).includes('imgSrc'), 'serialized form is JSON-safe (no DOM refs)');
  // Image whose element has no usable src (e.g. blob: died with the tab).
  const [s2] = api.serializeProjectItems([{...base, recipe:{kind:'image', img:{src:''}, threshold:1}}]);
  eq(s2.recipe, null, 'image without src drops recipe (paths still kept)');
  ok(Array.isArray(s2.paths), 'paths kept when recipe dropped');
  // 3MF mesh data is too large for localStorage: paths kept, recipe dropped.
  const [s3] = api.serializeProjectItems([{...base, type:'3mf', recipe:{kind:'3mf', data:{vertices:[1,2,3]}, flipY:true}}]);
  eq(s3.recipe, null, '3mf recipe dropped on serialize');
  // Plain-data recipes round-trip deeply equal.
  const textRecipe = {kind:'text', text:'HI', fontName:'Inter', bold:false, italic:false, density:4, angle:0, cross:false};
  const [s4] = api.serializeProjectItems([{...base, type:'text', recipe:textRecipe}]);
  eq(JSON.stringify(s4.recipe), JSON.stringify(textRecipe), 'text recipe preserved verbatim');
  const [s5] = api.serializeProjectItems([{...base, recipe:null}]);
  eq(s5.recipe, null, 'null recipe stays null');
  eq(api.serializeProjectItems([]).length, 0, 'empty project serializes to empty list');
}

section('zoom + autosave wiring (static)');
{
  for(const id of ['zoomInBtn','zoomOutBtn','zoomFitBtn','zoomLabel']){
    ok(html.includes(`id="${id}"`), `zoom control ${id} exists`);
  }
  ok(html.includes("canvas.addEventListener('wheel'"), 'mouse-wheel zoom is wired');
  ok(html.includes('function applyZoomAt('), 'applyZoomAt exists');
  ok(html.includes('function resetBedView('), 'Fit/reset view exists');
  ok(html.includes("Math.round(viewZoom*100)+'%'"), 'zoom percentage label updates');
  ok(html.includes("const PROJECT_KEY = 'bambuplot.project.v1'"), 'project storage key defined');
  ok(html.includes("window.addEventListener('beforeunload'"), 'project is flushed on tab close');
  ok(html.includes('restoreSavedProject();'), 'saved project is restored at startup');
  ok(html.includes('function serializeProjectItems('), 'project serializer exists');
  const saveCalls = (html.match(/scheduleProjectSave\(\);/g) || []).length;
  ok(saveCalls >= 6, `autosave is scheduled from mutation sites (found ${saveCalls} calls)`);
  ok(html.includes('Restored your last design'), 'restore tells the user');
}

/* ---------- result ---------- */
console.log(`\n${passed} passed, ${failed} failed`);
if(failed > 0) process.exitCode = 1;
