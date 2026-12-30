const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const root = path.resolve(process.argv[2] ?? ".");
const ts = require(path.join(root, "node_modules", "typescript"));
const source = fs.readFileSync(path.join(root, "app.tsx"), "utf8");
const { outputText } = ts.transpileModule(source + "\nexport { ContextBar };", {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
let states;
const jsx = (type, props) => ({ type, props });
const mod = { exports: {} };
vm.runInNewContext(outputText, {
  exports: mod.exports,
  require(name) {
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "react") return { useState: () => [states.shift(), () => {}], useEffect: () => {} };
    if (name === "@get-bb/plugin-sdk/app") return { definePluginApp: x => x, useComposer: () => ({}), useRpc: () => ({}) };
    throw Error(name);
  },
});

function flat(node) {
  if (Array.isArray(node)) return node.flatMap(flat);
  if (!node || typeof node !== "object") return [];
  return [node, ...flat(node.props?.children)];
}
function render(info, expanded = false) {
  states = [info, false, expanded];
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
const firstTrack = nodes => nodes.find(node => node.props.className?.includes("rounded-full bg-border"));
const labels = track => Array.from(track.props.children[0], x => x.props.title);
const widths = track => Array.from(track.props.children[0], x => parseFloat(x.props.style.width));
const tick = nodes => nodes.find(node => node.props.title?.startsWith("Smart zone · 50%"));
const usage = render(base);
const track = firstTrack(usage);
assert.deepEqual(labels(track), ["Outputs", "MCP", "Prompt"]);
assert.deepEqual(widths(track), [16, 12, 2]);
assert.deepEqual(usage.filter(n => /tokens · .*%$/.test(n.props.title ?? "")).map(n => n.props.children[1].props.children), labels(track));
assert.equal(new Set(Array.from(track.props.children[0], x => x.props.style.backgroundColor)).size, 3);
assert.equal(tick(usage).props.style.left, "50%");
assert.ok(usage.some(node => node.props.children === "143K"));
assert.ok(usage.some(node => node.props.children === "30%"));
const roundDown = render({ ...base, usedTokens: 142499, usedPercent: 29.49 });
assert.ok(roundDown.some(node => node.props.children === "142K"));
assert.ok(roundDown.some(node => node.props.children === "29%"));
assert.ok(usage.some(node => node.props.title?.includes("142,500 of 475,000 tokens")));
assert.equal(tick(usage).props.title, "Smart zone · 50% · 237,500");
assert.equal(tick(usage).props.style.position, "absolute");
assert.equal(tick(usage).props.style.width, 2);
assert.equal(tick(usage).props.style.transform, "translateX(-50%)");
assert.equal(tick(usage).props.style.zIndex, 10);
assert.equal(tick(usage).props.style.backgroundColor, "#d9433d");
assert.equal(tick(usage).props.style.left, "50%");
assert.ok(usage.find(n => n.props.className?.includes("py-[3px]")));
assert.equal(tick(render({ ...base, windowTokens: 100000 })).props.title, "Smart zone · 50% · 50,000");
assert.equal(tick(render({ ...base, found: false })), undefined);
assert.ok(widths(firstTrack(render({ ...base, usedPercent: 120,
  buckets: [{ name: "tool_results", tokens: 570000, percent: 120 }],
}))).reduce((sum, width) => sum + width, 0) <= 100);
const fallback = render({
  ...base, buckets: [], history: [
    { name: "mcp_calls", percent: 25 },
    { name: "tool_results", percent: 50 },
    { name: "mcp_outputs", percent: 15 },
    { name: "messages", percent: 10 },
  ],
});
const tracks = fallback.filter(n => n.props.className?.includes("rounded-full bg-border"));
assert.equal(tracks.length, 1);
assert.deepEqual(labels(tracks[0]), []);
const fallbackExpanded = render({
  ...base, buckets: [], history: [
    { name: "mcp_calls", percent: 25 },
    { name: "tool_results", percent: 50 },
  ],
}, true);
assert.ok(fallbackExpanded.find(n => n.props.children === "Recent history · share of recorded text"));
console.log("Passed: legend/segment order, colors, 50% geometry, overfull and small windows, single track");
