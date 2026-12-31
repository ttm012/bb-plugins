import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { mkdtemp, mkdir, writeFile, appendFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const fixture = await mkdtemp(join(tmpdir(), "cwi-startup-"));
process.env.CONTEXT_BAR_CODEX_DIR = fixture;
await mkdir(join(fixture, "sessions"));

const { default: setup, rpcContract } = await import(pathToFileURL(process.argv[2]));
let get, context, events, handler;
await setup({
  log: { info() {}, warn() {} },
  sdk: { threads: {
    get: (req) => get(req),
    context: (req) => context(req),
    events: { list: (req) => events(req) },
  }},
  rpc: { register(_contract, handlers) { handler = handlers.contextWindow; } },
  onDispose() {},
});

const baseUsage = { usedTokens: 3600, modelContextWindow: 8000, estimated: false };
let finishDetails;
let finishUsage;
let usageRequests = 0;
context = () => {
  usageRequests += 1;
  return new Promise(resolve => { finishUsage = () => resolve({ usage: baseUsage }); });
};
get = () => new Promise(resolve => { finishDetails = () => resolve({ providerId: "codex" }); });
events = async () => [];
const full = handler({ threadId: "progressive" });
const quick = handler({ threadId: "progressive", summaryOnly: true });
assert.equal(usageRequests, 1);
finishUsage();
const preview = await quick;
assert.equal(preview.usedTokens, 3600);
assert.deepEqual(preview.buckets, []);
await new Promise(resolve => setImmediate(resolve));
finishDetails();
assert.equal((await full).usedTokens, 3600);
assert.equal(usageRequests, 1);
get = async () => ({ providerId: "codex" });
for (const [usedTokens, modelContextWindow] of [[3600, 4000], [400, 4000]]) {
  context = async () => ({ usage: { ...baseUsage, usedTokens, modelContextWindow } });
  for (const summaryOnly of [true, false]) {
    const fresh = await handler({ threadId: "progressive", summaryOnly });
    assert.equal(fresh.usedTokens, usedTokens);
    assert.equal(fresh.windowTokens, modelContextWindow);
    assert.equal(fresh.usedPercent, usedTokens / modelContextWindow * 100);
  }
}

const snapshot = {
  usedTokens: 3600, contextWindowTokens: 8000, estimated: false,
  capturedAt: "2026-12-30T18:00:00.000Z", providerSessionId: "native", model: "test",
  categories: [
    { kind: "used", id: "memory_files", label: "Memory", tokens: 2300 },
    { kind: "used", id: "skills", label: "Skills", tokens: 1100 },
    { kind: "reserved", id: "reserve", label: "Reserve", tokens: 200 },
    { kind: "free", id: "free", label: "Free", tokens: 4400 },
  ],
};
context = async () => ({ usage: { ...baseUsage, snapshot } });
get = async () => { throw Error("optional metadata offline"); };
events = async () => { throw Error("no timeline calls expected"); };
let info = await handler({ threadId: "native" });
assert.equal(info.usedPercent, 45);
assert.equal(info.attribution, "reported");
assert.equal(info.breakdownSource, "bb");
assert.equal(info.buckets.length, 2);
assert.equal(info.buckets[0].tokens, 2300);
assert.ok(rpcContract.contextWindow.output.safeParse(info).success);

context = async () => ({ usage: { ...baseUsage, estimated: true } });
get = async () => ({ providerId: "new-provider" });
let calls = 0;
events = async () => {
  calls += 1;
  return [
    { type: "item/completed", data: { item: {
      type: "toolCall", tool: "search", server: "mcp", arguments: { query: "hello" },
      result: "finding",
    } } },
    { type: "item/completed", data: { item: {
      type: "commandExecution", command: "echo SKILL.md", aggregatedOutput: "SKILL.md",
    } } },
    { type: "client/turn/requested", data: { input: [{ type: "text", text: "проверка" }] } },
  ];
};
const [first, second] = await Promise.all([
  handler({ threadId: "generic" }), handler({ threadId: "generic" }),
]);
assert.deepEqual(first, second);
assert.equal(calls, 3);
assert.equal(first.found, true);
assert.equal(first.usageEstimated, true);
assert.equal(first.attribution, "estimated");
assert.equal(first.breakdownSource, "thread");
assert.equal(first.usedTokens, 3600);
assert.ok(first.buckets.some(({ name }) => name === "mcp_outputs"));
assert.ok(first.buckets.some(({ name }) => name === "tool_results"));
assert.ok(!first.buckets.some(({ name }) => name === "skills"));
assert.deepEqual(first.history, []);

events = async () => [
  { type: "item/completed", data: { item: { type: "fileRead", path: "foo/SKILL.md", content: "instructions" } } },
];
info = await handler({ threadId: "confirmed-skill-read" });
assert.deepEqual(info.history, []);
assert.deepEqual(info.buckets.map(({ name }) => name).sort(), ["skills", "tool_calls"]);

events = async () => [{ type: "client/turn/requested", data: { input: [{ type: "text", text: "ok" }] } }];
info = await handler({ threadId: "one-event" });
assert.deepEqual(info.history, []);
assert.deepEqual(info.buckets.map(({ name }) => name), ["messages"]);

context = async () => ({ usage: null });
events = async () => [];
info = await handler({ threadId: "missing" });
assert.equal(info.found, false);
assert.deepEqual(info.history, []);

context = async () => ({ usage: { ...baseUsage, snapshot: {
  ...snapshot, categories: [{ kind: "used", id: "oversized", tokens: 5000 }],
} } });
info = await handler({ threadId: "oversized" });
assert.equal(info.buckets[0].tokens, 3600);
assert.equal(info.attribution, "estimated");

context = async () => ({ usage: baseUsage });
get = async () => ({ providerId: "codex" });
events = async () => { throw Error("provider identity and timeline unavailable"); };
info = await handler({ threadId: "partial" });
assert.equal(info.found, true);
assert.equal(info.usedTokens, 3600);
assert.deepEqual(info.buckets, []);
const base = "base prompt";
const fixtureRecords = [
  { type: "session_meta", payload: { id: "startup-fixture", base_instructions: { text: base } } },
  { type: "response_item", payload: { type: "additional_tools", tools: [
    { name: "mcp__fixture", description: "A discoverable MCP tool" },
    { name: "functions", description: "A general tool definition" },
  ] } },
  { type: "response_item", payload: { type: "message", role: "developer", content: [
    { text: base },
    { text: "Rules <skills_instructions>skill list</skills_instructions><memory_files>memory</memory_files>" },
  ] } },
  { type: "response_item", payload: { type: "message", role: "user", content: [
    { text: "# AGENTS.md instructions\n\n<INSTRUCTIONS>Workspace rules</INSTRUCTIONS>" },
    { text: "<environment_context>shell</environment_context>" },
  ] } },
  { type: "response_item", payload: { type: "message", role: "user", content: [{ text: "hello" }] } },
  { type: "response_item", payload: { type: "function_call", namespace: "mcp__fixture", name: "search", call_id: "m1", arguments: "example" } },
  { type: "response_item", payload: { type: "function_call_output", call_id: "m1", output: "post-request MCP result" } },
  { type: "response_item", payload: { type: "function_call_output", call_id: "a2", output: "post-request regular result" } },
  { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 5000 } } } },
];
await writeFile(join(fixture,"sessions","rollout-startup-fixture.jsonl"), fixtureRecords.map(JSON.stringify).join("\n"));
context = async () => ({ usage: { ...baseUsage, usedTokens: 5600 } });
get = async () => ({ providerId: "codex" });
events = async () => [{ data: { providerThreadId: "startup-fixture" } }];
info = await handler({ threadId: "first-request" });
assert.equal(info.firstInput.tokens, 5000);
assert.equal(info.firstInput.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0), 5000);
assert.deepEqual(info.firstInput.buckets.map(({ name }) => name).sort(), [
  "developer_or_mode_instructions", "mcp_tools", "memory_files",
  "messages", "skills", "system_or_base_instructions", "system_tools",
]);
const expectedBytes = [base, "Rules ", "<skills_instructions>skill list</skills_instructions>",
  "<memory_files>memory</memory_files>", "hello", ...fixtureRecords[1].payload.tools.map((tool) => JSON.stringify(tool)),
  ...fixtureRecords[3].payload.content.map((part) => part.text)]
  .reduce((sum, part) => sum + Buffer.byteLength(part), 0);
const expectedBase = 5000 * Buffer.byteLength(base) / expectedBytes;
const baseEstimate = info.firstInput.buckets.find(({ name }) => name === "system_or_base_instructions").tokens;
assert.ok(Math.abs(baseEstimate - expectedBase) <= 1);
const chatEstimate = info.firstInput.buckets.find(({ name }) => name === "messages").tokens;
assert.ok(Math.abs(chatEstimate - 5000 * Buffer.byteLength("hello") / expectedBytes) <= 1);
assert.ok(info.buckets.some(({ name }) => name === "mcp_outputs"));
assert.ok(info.buckets.some(({ name }) => name === "mcp_calls"));
assert.equal(info.breakdownSource, "rollout");
assert.ok(!info.firstInput.buckets.some(({ name }) => name === "mcp_outputs" || name === "tool_results"));
assert.ok(rpcContract.contextWindow.output.safeParse(info).success);
const startTurn = (id, model) => [
  { type: "event_msg", payload: { type: "task_started", turn_id: id } },
  { type: "turn_context", payload: { model } },
];
const tokens = (total) => ({
  type: "event_msg",
  payload: { type: "token_count", info: { model_context_window: 8000, last_token_usage: { total_tokens: total } } },
});
const endTurn = (id) => ({ type: "event_msg", payload: { type: "task_complete", turn_id: id } });
const turnRecords = [
  ...startTurn("first", "test"), tokens(4800), endTurn("first"),
  ...startTurn("second", "test"), tokens(5600), endTurn("second"),
];
for (const [id, extra, usedTokens, expected] of [
  ["growth", [], 5600, { id: "second", before: 4800, after: 5600 }],
  ["active", [...startTurn("third", "test"), tokens(3400)], 3400, { id: "second", before: 4800, after: 5600 }],
  ["shrink", [...startTurn("third", "test"), tokens(3400), endTurn("third")], 3400, { id: "third", before: 5600, after: 3400 }],
  ["different-model", [...startTurn("third", "other"), tokens(3400), endTurn("third")], 3400, undefined],
]) {
  await writeFile(join(fixture, "sessions", `rollout-${id}.jsonl`), [...fixtureRecords, ...turnRecords, ...extra].map(JSON.stringify).join("\n"));
  events = async () => [{ data: { providerThreadId: id } }];
  context = async () => ({ usage: { ...baseUsage, usedTokens } });
  assert.deepEqual((await handler({ threadId: id })).lastTurnChange, expected);
}
console.log("Passed: completed-turn context changes, active turn, and model change");

const callUsage = (input, cumulative) => ({
  type: "event_msg", payload: { type: "token_count", info: {
    model_context_window: 8000,
    total_token_usage: { total_tokens: cumulative },
    last_token_usage: { input_tokens: input, output_tokens: 10, cached_input_tokens: 100, total_tokens: input + 10 },
  } },
});
const reply = { type: "response_item", payload: { type: "message", role: "assistant", content: [{ text: "reply" }] } };
await writeFile(join(fixture, "sessions", "rollout-input-history.jsonl"), [
  ...startTurn("detail", "test"), ...fixtureRecords.slice(0, -1),
  callUsage(5000, 5010), callUsage(5000, 5010), reply, callUsage(5600, 10620),
  endTurn("detail"), ...startTurn("compressed", "test"),
  { type: "compacted", payload: { message: "compressed" } }, reply, callUsage(1300, 11930),
  endTurn("compressed"),
].map(JSON.stringify).join("\n"));
events = async () => [{ data: { providerThreadId: "input-history" } }];
context = async () => ({ usage: { ...baseUsage, usedTokens: 1310 } });
const inputDetails = await handler({ threadId: "input-history" });
assert.equal(inputDetails.firstInput.tokens, 5000);
assert.ok(!inputDetails.firstInput.buckets.some(({ name }) => name.includes("output") || name === "tool_results"));
assert.equal(inputDetails.latestInput.tokens, 1300);
assert.equal(inputDetails.latestInput.buckets.reduce((total, bucket) => total + bucket.tokens, 0), 1300);
assert.equal(inputDetails.latestInput.cachedTokens, 100);
assert.equal(inputDetails.latestInput.outputTokens, 10);
assert.deepEqual(inputDetails.inputHistory, [
  { tokens: 5000, window: 8000, afterCompaction: false },
  { tokens: 5600, window: 8000, afterCompaction: false },
  { tokens: 1300, window: 8000, afterCompaction: true },
]);
assert.deepEqual(inputDetails.turnInputHistory, [
  { tokens: 5600, window: 8000, afterCompaction: false },
  { tokens: 1300, window: 8000, afterCompaction: true },
]);
assert.deepEqual(inputDetails.lastTurnUsage, { calls: 1, inputTokens: 1300, outputTokens: 10, cachedTokens: 100 });
await writeFile(join(fixture, "sessions", "rollout-turn-sums.jsonl"), [
  ...startTurn("sum", "test"), ...fixtureRecords.slice(0, -1),
  callUsage(5000, 5010), callUsage(5000, 5010), reply, callUsage(5600, 10620),
  endTurn("sum"), ...startTurn("active", "test"), reply, callUsage(5700, 16330),
].map(JSON.stringify).join("\n"));
events = async () => [{ data: { providerThreadId: "turn-sums" } }];
const turnSums = await handler({ threadId: "turn-sums" });
assert.deepEqual(turnSums.lastTurnUsage, { calls: 2, inputTokens: 10600, outputTokens: 20, cachedTokens: 200 });
assert.ok(turnSums.latestInput.buckets.some(({ name }) => name === "mcp_outputs"));

const appendPath = join(fixture, "sessions", "rollout-append.jsonl");
await writeFile(appendPath, [...startTurn("append", "test"), ...fixtureRecords.slice(0, -1),
  callUsage(5000, 5010), endTurn("append")].map(JSON.stringify).join("\n"));
events = async () => [{ data: { providerThreadId: "append" } }];
context = async () => ({ usage: { ...baseUsage, usedTokens: 5000 } });
const beforeAppend = await handler({ threadId: "append" });
assert.equal(beforeAppend.firstInput.tokens, 5000);
await appendFile(appendPath, "\n" + [...startTurn("append-next", "test"), reply, callUsage(5600, 10620),
  endTurn("append-next")].map(JSON.stringify).join("\n"));
context = async () => ({ usage: { ...baseUsage, usedTokens: 5600 } });
const afterAppend = await handler({ threadId: "append" });
assert.equal(afterAppend.latestInput.tokens, 5600);
assert.equal(afterAppend.latestInput.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0), 5600);
assert.deepEqual(afterAppend.inputHistory.map(({ tokens }) => tokens), [5000, 5600]);

console.log("Passed: first-request input, tool schemas, prompt deduplication, and output exclusion");
console.log("Passed: native snapshot, provider-independent fallback, missing usage, oversized categories, optional source failure");

await rm(fixture, { recursive: true, force: true });
