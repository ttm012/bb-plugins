const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const root = path.resolve(process.argv[2] ?? ".");
const ts = require(path.join(root, "node_modules", "typescript"));
const source = fs.readFileSync(path.join(root, "app.tsx"), "utf8");
const { outputText } = ts.transpileModule(source + "\nexport { ContextBar, STRIPE_PITCH_PX, STRIPE_WIDTH_PX };", {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
let states;
const jsx = (type, props) => ({ type, props });
const mod = { exports: {} };
vm.runInNewContext(outputText, {
  exports: mod.exports,
  require(name) {
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "react") return { useId: () => "test-id", useState: () => [states.shift(), () => {}], useEffect: () => {}, useLayoutEffect: () => {}, useRef: () => ({ current: null }) };
    if (name === "@get-bb/plugin-sdk/app") return { definePluginApp: x => x, useComposer: () => ({}), useRpc: () => ({}) };
    throw Error(name);
  },
});

const { STRIPE_PITCH_PX, STRIPE_WIDTH_PX } = mod.exports;
const TRACK_WIDTH = 308;
const CELLS = 2 * Math.round((TRACK_WIDTH / STRIPE_PITCH_PX - 1) / 2) + 1;
const FILLED = Math.round(30 * CELLS / 100);
const spansFor = (percents) => {
  let acc = 0, painted = 0;
  const out = [];
  for (const percent of percents) {
    acc += percent * CELLS / 100;
    const end = Math.min(FILLED, Math.round(acc));
    if (end > painted) { out.push(end - painted); painted = end; }
  }
  return out;
};

function flat(node) {
  if (Array.isArray(node)) return node.flatMap(flat);
  if (!node || typeof node !== "object") return [];
  return [node, ...flat(node.props?.children)];
}
function render(info, open = false, fit = null, trackWidth = TRACK_WIDTH, flash) {
  states = [info, false, open, fit, trackWidth, null, flash];
  return flat(mod.exports.ContextBar({ threadId: "test" }));
}
const base = {
  found: true, usedTokens: 142500, windowTokens: 475000, usedPercent: 30, remainingTokens: 332500,
  buckets: [
    { name: "tool_results", tokens: 76000, percent: 16 },
    { name: "developer_or_mode_instructions", tokens: 9500, percent: 2 },
    { name: "mcp_outputs", tokens: 57000, percent: 12 },
  ], history: [], inputTokens: 0, costUsd: null,
};
const firstTrack = nodes => nodes.find(node => node.props["data-track"] !== undefined);
const segments = track => track.props.children[1].props.children.find(child => Array.isArray(child));
const labels = track => Array.from(segments(track), x => x.props.title);
const widths = track => Array.from(segments(track), x => parseFloat(x.props.style.width));
const tick = nodes => nodes.find(node => node.props["aria-label"]?.startsWith("Smart zone 50%"));
const usage = render(base);
const track = firstTrack(usage);
assert.deepEqual(labels(track), ["Outputs", "MCP outputs", "Prompt"]);
assert.equal(parseFloat(track.props.children[1].props.style.width), FILLED / CELLS * 100);
assert.deepEqual(widths(track).map(width => Math.round(width * FILLED / 100)), spansFor([16, 12, 2]));
assert.equal(typeof segments(track)[0].props.onMouseEnter, "function");
assert.ok(track.props.style.maskImage.startsWith("repeating-linear-gradient("));
assert.ok(track.props.style.maskImage.includes("), linear-gradient("));
const maskMatch = track.props.style.maskImage.match(/transparent 0 ([\d.]+)%, #000 [\d.]+% ([\d.]+)%, transparent [\d.]+% ([\d.]+)%/);
assert.ok(maskMatch, "stripe mask carries start/end/step");
const [startPct, endPct, stepPct] = maskMatch.slice(1).map(Number);
const stripePx = (endPct - startPct) / 100 * TRACK_WIDTH;
const gapPx = (stepPct - (endPct - startPct)) / 100 * TRACK_WIDTH;
assert.ok(Math.abs(stripePx - STRIPE_WIDTH_PX) < 0.05, `stripe ${stripePx}px != ${STRIPE_WIDTH_PX}px`);
assert.ok(Math.abs(gapPx - (STRIPE_PITCH_PX - STRIPE_WIDTH_PX)) < 0.05, `gap ${gapPx}px != ${STRIPE_PITCH_PX - STRIPE_WIDTH_PX}px`);
assert.equal(track.props.style.maskComposite, "intersect");
assert.ok(segments(track).every(segment => !segment.props.style.maskImage && !segment.props.style.minWidth));
const tinyTrack = firstTrack(render({ ...base, buckets: [
  { name: "tool_results", tokens: 142490, percent: 29.998 },
  { name: "skills", tokens: 10, percent: 0.002 },
] }));
assert.equal(parseFloat(tinyTrack.props.children[1].props.style.width), FILLED / CELLS * 100);
assert.equal(segments(tinyTrack).length, 1);
const smallTrack = firstTrack(render({ ...base, buckets: [
  { name: "tool_results", tokens: 135850, percent: 28.8 },
  { name: "skills", tokens: 2400, percent: 0.5 },
] }));
assert.equal(segments(smallTrack).length, 1);
assert.ok(Math.abs(parseFloat(smallTrack.props.children[1].props.children[1].props.style.width) - 100 / FILLED) < 1e-8);
const preview = render({ ...base, buckets: [], preview: true });
assert.ok(preview.some(node => node.props.children === "30%"));
assert.ok(!preview.some(node => node.props["aria-expanded"] != null));
assert.ok(usage.filter(n => n.props.onMouseEnter).length >= 3);
assert.equal(tick(usage).props.tabIndex, 0);
assert.equal(new Set(Array.from(segments(track), x => x.props.style.backgroundColor)).size, 3);
assert.equal(tick(usage).props.style.left, "50%");
assert.ok(usage.some(node => node.props.children === "143k"));
assert.ok(usage.some(node => node.props.children === "30%"));
const roundDown = render({ ...base, usedTokens: 142499, usedPercent: 29.49 });
assert.ok(roundDown.some(node => node.props.children === "142k"));
assert.ok(roundDown.some(node => node.props.children === "29%"));
assert.ok(usage.some(node => node.props.title?.includes("142,500 of 475,000 tokens")));
assert.equal(tick(usage).props["aria-label"], "Smart zone 50% · 237,500");
assert.equal(tick(usage).props.style.position, "absolute");
assert.equal(tick(usage).props.style.width, 5);
assert.equal(tick(usage).props.style.height, 24);
assert.equal(tick(usage).props.children.props.style.width, 1.5);
assert.match(tick(usage).props.children.props.style.backgroundColor, /^color-mix\(in srgb, var\(--diff-removed,/);
for (const [usedPercent, label, color] of [
  [44, "44%", undefined],
  [45, "45%", /^color-mix/],
  [49.6, "49.6%", /^color-mix/],
  [49.99, "<50%", /^color-mix/],
  [50, "50%", /^var\(--diff-removed,/],
  [50.4, "50.4%", /^var\(--diff-removed,/],
]) {
  const percent = render({ ...base, usedPercent }).find(node => node.props.children === label);
  if (color) assert.match(percent.props.style.color, color);
  else assert.equal(percent.props.style.color, undefined);
}
assert.ok(usage.some(n => n.props.style?.paddingBlock === 1));
assert.equal(tick(render({ ...base, windowTokens: 100000 })).props["aria-label"], "Smart zone 50% · 50,000");
assert.equal(tick(render({ ...base, found: false })), undefined);
assert.ok(widths(firstTrack(render({ ...base, usedPercent: 120,
  buckets: [{ name: "tool_results", tokens: 570000, percent: 120 }],
}))).reduce((sum, width) => sum + width, 0) <= 100 + 1e-9);
const fallback = render({
  ...base, buckets: [], history: [
    { name: "mcp_calls", percent: 25 },
    { name: "tool_results", percent: 50 },
    { name: "mcp_outputs", percent: 15 },
    { name: "messages", percent: 10 },
  ],
});
const tracks = fallback.filter(n => n.props["data-track"] !== undefined);
assert.equal(tracks.length, 1);
assert.deepEqual(labels(tracks[0]), []);
const contents = nodes => nodes.filter(node => node.type !== "style").flatMap(node => node.props.children).filter(child => typeof child === "string");
const activity = contents(render({
  ...base, buckets: [], history: [{ name: "messages", percent: 100 }],
}, true));
assert.ok(activity.includes("Unattributed"));
assert.ok(activity.includes("Recent activity · text share"));
assert.ok(activity.includes("100,0%"));
assert.ok(activity.includes("Activity"));
const estimatedNodes = render({
  ...base, breakdownSource: "rollout", attribution: "estimated", usageEstimated: true,
}, true);
const estimated = contents(estimatedNodes);
assert.ok(estimated.includes("30%"));
const mcpShare = estimatedNodes.find(node => node.props.children === "12,0%" && typeof node.props.style?.color === "string" && node.props.style.color.startsWith("color-mix"));
assert.match(mcpShare.props.style.color, /^color-mix\(in srgb, var\(--cb-65a998, /);
assert.ok(estimatedNodes.some(node => node.type === "dd" && node.props.children[0]?.props?.children === "57,000" && node.props.children[1] === mcpShare));
assert.ok(estimated.includes("Session estimate"));
assert.ok(estimated.includes("Prompt"));
assert.ok(estimated.every(text => !/[≈=]/.test(text)));
const button = nodes => nodes.find(node => node.props["aria-expanded"] != null).props;
assert.equal(button(render(base, false, 1)).children, "+67k");
assert.equal(button(render(base, false, 1)).title, "66,500 hidden tokens");
assert.equal(button(render(base, false, 3)).children, "Details");
const withRemainder = { ...base, buckets: base.buckets.slice(0, 2) };
assert.equal(button(render(withRemainder, false, 2)).title, "57,000 hidden tokens");
assert.equal(button(fallback).children, "Activity");
for (const [before, after, label, color] of [
  [130500, 142500, "+12k", /^var\(--diff-removed,/],
  [154500, 142500, "−12k", /^var\(--diff-added,/],
]) {
  const change = { id: "turn", before, after };
  const nodes = render({ ...base, lastTurnChange: change }, true, null, 308, change);
  const indicators = nodes.filter(node => node.props["data-context-turn-change"] !== undefined);
  assert.equal(indicators.length, 2);
  assert.equal(indicators[0].props.children, label);
  assert.match(indicators[0].props.style.color, color);
  assert.match(indicators[1].props.style.backgroundColor, color);
  assert.match(nodes.find(node => node.props.children === `${label} tokens`).props.style.color, color);
}
console.log("Passed: legend/segment order, colors, 50% geometry, overfull and small windows, single track");
