// BB context telemetry, augmented by matching local provider logs.
import { execFile } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const execFileAsync = promisify(execFile);

const bucketSchema = z.object({
  name: z.string(),
  tokens: z.number(),
  percent: z.number(),
  label: z.string().optional(),
});
const inputPointSchema = z.object({
  tokens: z.number(),
  window: z.number(),
  afterCompaction: z.boolean(),
});
const turnUsageSchema = z.object({
  calls: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number().nullable(),
  cachedTokens: z.number().nullable(),
});
export type ContextBucket = z.infer<typeof bucketSchema>;

const contextWindowSchema = z.object({
  found: z.boolean(),
  provider: z.string().nullable(),
  sessionId: z.string().nullable(),
  model: z.string().nullable(),
  usedTokens: z.number(),
  windowTokens: z.number(),
  usedPercent: z.number(),
  remainingTokens: z.number(),
  inputTokens: z.number(),
  cachedTokens: z.number(),
  costUsd: z.number().nullable(),
  buckets: z.array(bucketSchema),
  attribution: z.enum(["reported", "estimated"]).nullable(),
  usageEstimated: z.boolean(),
  breakdownSource: z.enum(["bb", "rollout", "vibe", "inspector", "devin", "gigacode", "thread"]).optional(),
  history: z.array(z.object({ name: z.string(), percent: z.number() })),
  lastTurnChange: z.object({ id: z.string(), before: z.number().int(), after: z.number().int() }).optional(),
  firstInput: z.object({ tokens: z.number(), buckets: z.array(bucketSchema) }).nullable(),
  latestInput: z.object({
    tokens: z.number(),
    cachedTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    reasoningTokens: z.number().optional(),
    cacheWriteTokens: z.number().optional(),
    buckets: z.array(bucketSchema),
  }).optional(),
  inputHistory: z.array(inputPointSchema).optional(),
  turnInputHistory: z.array(inputPointSchema).optional(),
  lastTurnUsage: turnUsageSchema.optional(),
  sessionTotal: z.object({
    inputTokens: z.number(),
    cachedTokens: z.number(),
    outputTokens: z.number(),
    reasoningTokens: z.number(),
  }).optional(),
  updatedAt: z.string(),
});
export type ContextWindowInfo = z.infer<typeof contextWindowSchema>;

export const rpcContract = defineRpcContract({
  contextWindow: {
    input: z.object({ threadId: z.string().trim().min(1).max(200), summaryOnly: z.boolean().optional() }),
    output: contextWindowSchema,
  },
});

const NOT_FOUND: ContextWindowInfo = {
  found: false,
  provider: null,
  sessionId: null,
  model: null,
  usedTokens: 0,
  windowTokens: 0,
  usedPercent: 0,
  remainingTokens: 0,
  inputTokens: 0,
  cachedTokens: 0,
  costUsd: null,
  buckets: [],
  attribution: null,
  usageEstimated: false,
  history: [],
  firstInput: null,
  updatedAt: new Date(0).toISOString(),
};

const CW_INSPECT = existsSync("/opt/homebrew/bin/cw-inspect")
  ? "/opt/homebrew/bin/cw-inspect"
  : "cw-inspect";

const CODEX_DIR = process.env.CONTEXT_BAR_CODEX_DIR ??
  process.env.CODEX_HOME ?? join(homedir(), ".codex");
const SESSION_DIRS = {
  codex: [join(CODEX_DIR, "sessions"), join(CODEX_DIR, "archived_sessions")],
  "acp-agentastic": [join(homedir(), ".agentastic", "sessions")],
};

type NativeUsage = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["context"]>
>["usage"];

const VIBE_SESSIONS_DIR = join(
  homedir(),
  ".vibe",
  "logs",
  "session",
  "unified",
);

interface VibeBreakdown {
  system?: number;
  tools?: number;
  skills?: number;
  conversation?: number;
}

async function readVibeBreakdown(
  sessionIds: readonly string[],
): Promise<{ id: string; breakdown: VibeBreakdown } | null> {
  for (const id of sessionIds) {
    try {
      const raw = await readFile(
        join(VIBE_SESSIONS_DIR, id, "context-breakdown.json"),
        "utf8",
      );
      return { id, breakdown: JSON.parse(raw) as VibeBreakdown };
    } catch {
      // This session has no readable local breakdown.
    }
  }
  return null;
}

// Vibe's own breakdown lumps every message (user, assistant, tool output)
// into "conversation". Split it by message role using the stored chunks.
async function vibeConversationSplit(
  sessionId: string,
): Promise<{ tool: number; messages: number } | null> {
  const chunksDir = join(VIBE_SESSIONS_DIR, sessionId, "chunks");
  let files: string[];
  try {
    files = await readdir(chunksDir);
  } catch {
    return null;
  }
  let tool = 0;
  let messages = 0;
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(
        await readFile(join(chunksDir, file), "utf8"),
      ) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list) {
        if (item === null || typeof item !== "object") continue;
        const message = (item as { message?: unknown }).message;
        if (message === null || typeof message !== "object") continue;
        const role = (message as { role?: unknown }).role;
        const size = Buffer.byteLength(JSON.stringify(message));
        if (role === "tool") tool += size;
        else messages += size;
      }
    } catch {
      // skip unreadable chunk
    }
  }
  if (tool + messages <= 0) return null;
  return { tool, messages };
}

function vibeBuckets(
  breakdown: VibeBreakdown,
  usage: { usedTokens: number; windowTokens: number },
  conversationSplit: { tool: number; messages: number } | null = null,
): ContextBucket[] {
  const entries = Object.entries(breakdown).filter(
    (entry): entry is [string, number] =>
      Number.isFinite(entry[1]) && entry[1] > 0,
  );
  const total = entries.reduce((sum, [, size]) => sum + size, 0);
  if (total <= 0) return [];
  const result: ContextBucket[] = [];
  for (const [name, size] of entries) {
    const tokens = Math.round((size / total) * usage.usedTokens);
    if (name === "conversation" && conversationSplit !== null) {
      const splitTotal = conversationSplit.tool + conversationSplit.messages;
      const toolTokens = Math.round(
        (tokens * conversationSplit.tool) / splitTotal,
      );
      result.push({
        name: "vibe_tool_output",
        tokens: toolTokens,
        percent: (toolTokens / usage.windowTokens) * 100,
      });
      const messageTokens = tokens - toolTokens;
      result.push({
        name: "vibe_messages",
        tokens: messageTokens,
        percent: (messageTokens / usage.windowTokens) * 100,
      });
      continue;
    }
    result.push({
      name: `vibe_${name}`,
      tokens,
      percent: (tokens / usage.windowTokens) * 100,
    });
  }
  return result;
}

type LogItem = Record<string, unknown>;
type Weights = Map<string, number>;

function asItem(value: unknown): LogItem | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as LogItem;
  }
}

const CACHE_LIMIT = 64;

function trimCache<K, V>(map: Map<K, V>) {
  if (map.size > CACHE_LIMIT) map.clear();
}

function withoutBase64(text: string): string {
  return text.replace(/[A-Za-z0-9+/=]{500,}/g, "");
}

function addWeight(weights: Weights, name: string, value: unknown) {
  if (value == null) return;
  const text = withoutBase64(typeof value === "string" ? value : JSON.stringify(value) ?? "");
  if (text.trim() === "") return;
  weights.set(name, (weights.get(name) ?? 0) + Buffer.byteLength(text));
}

function addInstructions(weights: Weights, name: string, text: string) {
  const categories = {
    skills_instructions: "skills",
    available_skills: "skills",
    memory_files: "memory_files",
    tools: "system_tools",
    mcp_server_instructions: "mcp_server_instructions",
    plugins_instructions: "plugins",
    apps_instructions: "app_instructions",
    custom_agents: "custom_agents",
    multi_agent_role: "custom_agents",
  };
  for (const [tag, bucket] of Object.entries(categories)) {
    text = text.replaceAll(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "g"),
      (block) => { addWeight(weights, bucket, block); return ""; });
  }
  text = text.replace(/(?:^|\n)Memory index\n[\s\S]*?(?=\nThe following (?:dynamic )?instructions|\n## Memory|$)/g,
    (block) => { addWeight(weights, "memory_files", block); return ""; });
  text = text.replace(/={2,}\s*MEMORY_SUMMARY BEGINS\s*={2,}[\s\S]*?={2,}\s*MEMORY_SUMMARY ENDS\s*={2,}/g,
    (block) => { addWeight(weights, "memory_files", block); return ""; });
  text = text.replace(
    /^The following (?:dynamic )?instructions come from the BB plugin "[^"\n]+"[^\n]*:\s*[\s\S]*?(?=^The following (?:dynamic |user )?instructions come from|(?![\s\S]))/gm,
    (block) => { addWeight(weights, "plugins", block); return ""; },
  );
  addWeight(weights, name, text);
}

function sumWeights(weights: Weights, tokens: number, denominator: number): ContextBucket[] {
  const total = [...weights.values()].reduce((sum, bytes) => sum + bytes, 0);
  if (total <= 0 || tokens <= 0 || denominator <= 0) return [];
  let accumulated = 0;
  let allocated = 0;
  const buckets: ContextBucket[] = [];
  for (const [name, bytes] of weights) {
    accumulated += bytes;
    const next = Math.round(tokens * accumulated / total);
    const count = next - allocated;
    allocated = next;
    if (count > 0) buckets.push({ name, tokens: count, percent: count / denominator * 100 });
  }
  return buckets.sort((left, right) => right.tokens - left.tokens);
}

function addLogItem(
  weights: Weights,
  calls: Map<string, ReturnType<typeof toolKind>>,
  item: LogItem,
  baseInstructions: string,
) {
  const callId = typeof item.call_id === "string" ? item.call_id : "";
  switch (item.type) {
    case "function_call":
    case "custom_tool_call": {
      const kind = toolKind(item.namespace, item.name, item.server);
      if (callId) calls.set(callId, kind);
      addWeight(weights, kind === "mcp" ? "mcp_calls" : "tool_calls", item.arguments ?? item.input ?? item.name);
      return;
    }
    case "function_call_output":
    case "custom_tool_call_output": {
      const kind = calls.get(callId);
      calls.delete(callId);
      addWeight(weights, kind === "mcp" ? "mcp_outputs" : "tool_results", item.output);
      return;
    }
    case "reasoning":
      // Encrypted reasoning envelopes are not text that can be weighed.
      addWeight(weights, "reasoning", item.content ?? item.summary);
      return;
    case "message":
      break;
    default:
      return;
  }
  if (!Array.isArray(item.content)) return;
  const hasEnvironment = item.role === "user" && item.content.some((part) => {
    const text = asItem(part)?.text;
    return typeof text === "string" && /^<environment_context[>\s]/.test(text.trimStart());
  });
  for (const part of item.content) {
    const text = asItem(part)?.text;
    if (typeof text !== "string" || text.trim() === baseInstructions) continue;
    const wrapped = item.role === "user" ? text.trimStart() : "";
    if (item.role === "system" || /^<system_instructions[>\s]/.test(wrapped)) {
      addInstructions(weights, "system_or_base_instructions", text);
    } else if (
      item.role === "developer" ||
      /^<(?:environment_context|developer_instructions)[>\s]/.test(wrapped) ||
      (hasEnvironment && /^# AGENTS\.md instructions\s+<INSTRUCTIONS>/.test(wrapped))
    ) {
      addInstructions(weights, "developer_or_mode_instructions", text);
    } else if (wrapped.startsWith("<compacted_history>")) {
      addWeight(weights, "summaries", text);
    } else if (item.role === "user" || item.role === "assistant") {
      addWeight(weights, "messages", text);
    }
  }
}

function positiveTokens(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function toolDefinitionKey(tool: LogItem) {
  return `${String(tool.namespace ?? "")}/${String(tool.name ?? tool.type ?? "")}`;
}

interface RolloutBreakdown {
  buckets: ContextBucket[];
  firstInput: ContextWindowInfo["firstInput"];
  lastTurnChange?: ContextWindowInfo["lastTurnChange"];
  latestInput?: ContextWindowInfo["latestInput"];
  inputHistory?: ContextWindowInfo["inputHistory"];
  turnInputHistory?: ContextWindowInfo["turnInputHistory"];
  lastTurnUsage?: ContextWindowInfo["lastTurnUsage"];
}

type RolloutSample = { tokens: number; window: number; model: string };

type RolloutTurn = {
  id: string;
  before: RolloutSample | null;
  measured: boolean;
  usage: z.infer<typeof turnUsageSchema>;
  missingInput: boolean;
  lastInput?: z.infer<typeof inputPointSchema>;
};

interface RolloutChange {
  change: NonNullable<ContextWindowInfo["lastTurnChange"]>;
  window: number;
  model: string;
}

// Rollout logs only grow. Keep the parse state and read just the new bytes
// on later polls instead of re-reading the transcript from the start.
class RolloutReader {
  private items: Weights = new Map();
  private defs = new Map<string, LogItem>();
  private calls = new Map<string, ReturnType<typeof toolKind>>();
  private baseInstructions = "";
  private firstInput: ContextWindowInfo["firstInput"] = null;
  private firstRequest: Weights | null = null;
  private lastMeasured: Weights | null = null;
  private requestWeights: Weights | null = null;
  private beforeTurn: Weights | null = null;
  private latestInput: ContextWindowInfo["latestInput"];
  private inputHistory: NonNullable<ContextWindowInfo["inputHistory"]> = [];
  private turnInputHistory: NonNullable<ContextWindowInfo["turnInputHistory"]> = [];
  private lastTurnUsage: ContextWindowInfo["lastTurnUsage"];
  private lastTurnModel: string | null = null;
  private previousInputModel: string | null = null;
  private previousTotal: number | null = null;
  private afterCompaction = false;
  private model: string | null = null;
  private sample: RolloutSample | null = null;
  private turn: RolloutTurn | null = null;
  private completedChange: RolloutChange | null = null;
  private instructionWeights: Weights | null = null;
  private instructionKey: string | null = null;
  private offset = 0;
  private carry = "";
  private head = "";
  private stamp = "";

  private reset() {
    this.items = new Map();
    this.defs = new Map();
    this.calls = new Map();
    this.baseInstructions = "";
    this.firstInput = null;
    this.firstRequest = null;
    this.lastMeasured = null;
    this.requestWeights = null;
    this.beforeTurn = null;
    this.latestInput = undefined;
    this.inputHistory = [];
    this.turnInputHistory = [];
    this.lastTurnUsage = undefined;
    this.lastTurnModel = null;
    this.previousInputModel = null;
    this.previousTotal = null;
    this.afterCompaction = false;
    this.model = null;
    this.sample = null;
    this.turn = null;
    this.completedChange = null;
    this.instructionWeights = null;
    this.instructionKey = null;
    this.offset = 0;
    this.carry = "";
    this.head = "";
    this.stamp = "";
  }

  private withSetup() {
    const weights = new Map(this.items);
    if (this.instructionWeights === null || this.instructionKey !== this.baseInstructions) {
      const parsed: Weights = new Map();
      addInstructions(parsed, "system_or_base_instructions", this.baseInstructions);
      this.instructionWeights = parsed;
      this.instructionKey = this.baseInstructions;
    }
    for (const [name, value] of this.instructionWeights) {
      weights.set(name, (weights.get(name) ?? 0) + value);
    }
    for (const schema of this.defs.values()) {
      const kind = toolKind(schema.namespace, schema.name, schema.server);
      addWeight(weights, kind === "mcp" ? "mcp_tools" : "system_tools", schema);
    }
    return weights;
  }

  private saveDefinitions(tools: unknown) {
    if (!Array.isArray(tools)) return;
    for (const raw of tools) {
      const tool = asItem(raw);
      if (tool) this.defs.set(toolDefinitionKey(tool), tool);
    }
  }

  private consume(line: string) {
    let record: LogItem | undefined;
    try {
      record = asItem(JSON.parse(line));
    } catch {
      return;
    }
    const payload = asItem(record?.payload);
    if (!payload) return;
    if (record?.type === "session_meta") {
      const base = asItem(payload.base_instructions)?.text ?? payload.base_instructions;
      this.baseInstructions = typeof base === "string" ? base.trim() : "";
      this.saveDefinitions(payload.dynamic_tools);
    } else if (record?.type === "response_item") {
      if (payload.type === "additional_tools") {
        this.saveDefinitions(payload.tools);
      } else {
        if (this.requestWeights === null && (
          payload.role === "assistant" || payload.type === "reasoning" ||
          payload.type === "function_call" || payload.type === "custom_tool_call"
        )) {
          // A usage event can arrive after response items and tool results.
          this.requestWeights = this.withSetup();
          if (this.firstInput === null && this.firstRequest === null) this.firstRequest = this.requestWeights;
        }
        addLogItem(this.items, this.calls, payload, this.baseInstructions);
      }
    } else if (record?.type === "compacted") {
      this.items.clear();
      this.calls.clear();
      if (Array.isArray(payload.replacement_history)) {
        for (const raw of payload.replacement_history) {
          const item = asItem(raw);
          if (item) addLogItem(this.items, this.calls, item, this.baseInstructions);
        }
      } else {
        addWeight(this.items, "summaries", payload.message);
      }
      this.lastMeasured = null;
      this.requestWeights = null;
      this.beforeTurn = this.withSetup();
      this.afterCompaction = true;
    } else if (record?.type === "turn_context") {
      this.model = typeof payload.model === "string" ? payload.model : null;
    } else if (record?.type === "event_msg" && payload.type === "task_started") {
      this.requestWeights = null;
      this.beforeTurn = this.withSetup();
      this.turn = typeof payload.turn_id === "string" ? {
        id: payload.turn_id, before: this.sample, measured: false, missingInput: false,
        usage: { calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 },
      } : null;
    } else if (record?.type === "event_msg" && payload.type === "turn_aborted") {
      this.requestWeights = null;
      this.turn = null;
      this.completedChange = null;
    } else if (record?.type === "event_msg" && payload.type === "task_complete") {
      const before = this.turn?.before;
      if (this.turn && payload.turn_id === this.turn.id) {
        this.lastTurnUsage = this.turn.usage.calls > 0 && !this.turn.missingInput ? this.turn.usage : undefined;
        if (this.turn.lastInput) {
          if (this.lastTurnModel !== this.model || this.turnInputHistory.at(-1)?.window !== this.turn.lastInput.window) {
            this.turnInputHistory.length = 0;
          }
          this.turnInputHistory.push(this.turn.lastInput);
          if (this.turnInputHistory.length > 24) this.turnInputHistory.shift();
          this.lastTurnModel = this.model;
        }
        this.completedChange = before && this.sample && this.turn.measured && before.model === this.sample.model && before.window === this.sample.window
          ? { change: { id: this.turn.id, before: before.tokens, after: this.sample.tokens }, window: this.sample.window, model: this.sample.model }
          : null;
        this.turn = null;
      }
    } else if (record?.type === "event_msg" && payload.type === "token_count") {
      const usageInfo = asItem(payload.info);
      const lastUsage = asItem(usageInfo?.last_token_usage);
      const cumulative = positiveTokens(asItem(usageInfo?.total_token_usage)?.total_tokens);
      if (cumulative !== null && cumulative === this.previousTotal) return;
      if (cumulative !== null) this.previousTotal = cumulative;
      const total = positiveTokens(lastUsage?.total_tokens);
      const window = positiveTokens(usageInfo?.model_context_window);
      if (total !== null && window !== null && this.model) {
        this.sample = { tokens: total, window, model: this.model };
        if (this.turn) this.turn.measured = true;
      }
      const inputTokens = positiveTokens(lastUsage?.input_tokens);
      if (this.turn && lastUsage && inputTokens === null) this.turn.missingInput = true;
      if (inputTokens !== null) {
        this.lastMeasured = this.withSetup();
        if (this.firstInput === null) {
          this.firstInput = { tokens: inputTokens, buckets: sumWeights(this.firstRequest ?? new Map(), inputTokens, inputTokens) };
        }
        const weights = new Map(this.requestWeights ?? []);
        if (this.beforeTurn && this.requestWeights) {
          for (const name of ["tool_results", "mcp_outputs"]) {
            const measured = weights.get(name) ?? 0;
            const older = Math.min(measured, this.beforeTurn.get(name) ?? 0);
            if (measured > older) {
              weights.set(name, older);
              weights.set("current_tool_results", (weights.get("current_tool_results") ?? 0) + measured - older);
            }
          }
        }
        const cached = lastUsage?.cached_input_tokens;
        const output = lastUsage?.output_tokens;
        this.latestInput = {
          tokens: inputTokens,
          buckets: sumWeights(weights, inputTokens, inputTokens),
          ...(typeof cached === "number" && Number.isFinite(cached) && cached >= 0 && cached <= inputTokens
            ? { cachedTokens: cached } : {}),
          ...(typeof output === "number" && Number.isFinite(output) && output >= 0 ? { outputTokens: output } : {}),
        };
        if (this.turn) {
          this.turn.usage.calls++;
          this.turn.usage.inputTokens += inputTokens;
          this.turn.usage.cachedTokens = this.turn.usage.cachedTokens === null || this.latestInput.cachedTokens === undefined
            ? null : this.turn.usage.cachedTokens + this.latestInput.cachedTokens;
          this.turn.usage.outputTokens = this.turn.usage.outputTokens === null || this.latestInput.outputTokens === undefined
            ? null : this.turn.usage.outputTokens + this.latestInput.outputTokens;
        }
        if (window !== null && this.model) {
          if (this.previousInputModel !== this.model || this.inputHistory.at(-1)?.window !== window) this.inputHistory.length = 0;
          this.inputHistory.push({ tokens: inputTokens, window, afterCompaction: this.afterCompaction });
          if (this.turn) {
            this.turn.lastInput = { tokens: inputTokens, window,
              afterCompaction: this.afterCompaction || this.turn.lastInput?.afterCompaction === true };
          }
          if (this.inputHistory.length > 24) this.inputHistory.shift();
          this.previousInputModel = this.model;
          this.afterCompaction = false;
        }
        this.requestWeights = null;
      }
    }
  }

  private async headMatches(sessionPath: string): Promise<boolean> {
    if (this.head === "") return true;
    const length = Buffer.byteLength(this.head);
    const handle = await open(sessionPath, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, 0);
      return bytesRead === length && buffer.toString("utf8") === this.head;
    } finally {
      await handle.close();
    }
  }

  private async readHead(sessionPath: string): Promise<string> {
    const length = Math.min(256, this.offset);
    if (length === 0) return "";
    const handle = await open(sessionPath, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  }

  async sync(sessionPath: string): Promise<void> {
    const info = await stat(sessionPath);
    const stamp = `${info.mtimeMs}:${info.size}`;
    if (stamp === this.stamp) return;
    if (info.size < this.offset || (this.offset > 0 && !(await this.headMatches(sessionPath)))) this.reset();
    const stream = createReadStream(sessionPath, { start: this.offset, encoding: "utf8" });
    let consumed = 0;
    let carry = this.carry;
    for await (const chunk of stream) {
      consumed += Buffer.byteLength(chunk);
      const text = carry + chunk;
      const last = text.lastIndexOf("\n");
      if (last === -1) {
        carry = text;
        continue;
      }
      const body = text.slice(0, last);
      carry = text.slice(last + 1);
      for (const line of body.split("\n")) this.consume(line);
    }
    this.offset += consumed - Buffer.byteLength(carry);
    // A finished file may end without a newline. Consume its last line when it
    // already parses; otherwise keep the fragment until the rest arrives.
    if (carry !== "") {
      let complete = true;
      try { JSON.parse(carry); } catch { complete = false; }
      if (complete) {
        this.consume(carry);
        this.offset += Buffer.byteLength(carry);
        carry = "";
      }
    }
    this.carry = carry;
    if (this.head === "") this.head = await this.readHead(sessionPath);
    const after = await stat(sessionPath).catch(() => null);
    this.stamp = after === null ? stamp : `${after.mtimeMs}:${after.size}`;
  }

  snapshot(usage: ContextWindowInfo): RolloutBreakdown {
    const lastTurnChange = this.completedChange?.model === this.model &&
      this.completedChange.window === usage.windowTokens
      ? this.completedChange.change
      : undefined;
    return {
      buckets: sumWeights(this.lastMeasured ?? this.withSetup(), usage.usedTokens, usage.windowTokens),
      firstInput: this.firstInput,
      ...(this.latestInput === undefined ? {} : { latestInput: this.latestInput }),
      ...(this.inputHistory.length === 0 ? {} : { inputHistory: [...this.inputHistory] }),
      ...(this.turnInputHistory.length === 0 ? {} : { turnInputHistory: [...this.turnInputHistory] }),
      ...(this.lastTurnUsage === undefined ? {} : { lastTurnUsage: { ...this.lastTurnUsage } }),
      ...(lastTurnChange === undefined ? {} : { lastTurnChange }),
    };
  }
}

const DEVIN_DB = process.env.CONTEXT_BAR_DEVIN_DB ??
  join(homedir(), ".local", "share", "devin", "cli", "sessions.db");

interface DevinMessage {
  role?: string;
  content?: string;
  calls?: string;
  thinking?: string;
}

async function readDevinBreakdown(sessionId: string, usage: ContextWindowInfo): Promise<ContextBucket[] | null> {
  if (!existsSync(DEVIN_DB)) return null;
  const query = "select json_extract(chat_message,'$.role') as role, json_extract(chat_message,'$.content') as content, json_extract(chat_message,'$.tool_calls') as calls, json_extract(chat_message,'$.thinking.thinking') as thinking from message_nodes where session_id='" + sessionId + "' order by node_id";
  const { stdout } = await execFileAsync("sqlite3", ["-readonly", "-json", DEVIN_DB, query], { maxBuffer: 64 * 1024 * 1024 });
  const rows = JSON.parse(stdout || "[]") as DevinMessage[];
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const weights: Weights = new Map();
  for (const row of rows) {
    if (row.role === "system") {
      addWeight(weights, "system_or_base_instructions", row.content);
    } else if (row.role === "user") {
      addWeight(weights, "messages", row.content);
    } else if (row.role === "assistant") {
      addWeight(weights, "messages", row.content);
      addWeight(weights, "reasoning", row.thinking);
      addWeight(weights, "tool_calls", row.calls);
    } else if (row.role === "tool") {
      addWeight(weights, "tool_results", row.content);
    }
  }
  const buckets = sumWeights(weights, usage.usedTokens, usage.windowTokens);
  return buckets.length > 0 ? buckets : null;
}

const GIGACODE_DIR = process.env.CONTEXT_BAR_GIGACODE_DIR ?? join(homedir(), ".gigacode");

interface GigacodePart {
  text?: string;
  thought?: boolean;
  functionCall?: unknown;
  functionResponse?: unknown;
}

interface GigacodeRecord {
  type?: string;
  model?: string;
  contextWindowSize?: number;
  usageMetadata?: { totalTokenCount?: number; promptTokenCount?: number; candidatesTokenCount?: number };
  message?: { parts?: GigacodePart[] };
}

async function findGigacodeChat(sessionId: string): Promise<string | null> {
  const projectsDir = join(GIGACODE_DIR, "projects");
  try {
    for (const project of await readdir(projectsDir)) {
      const path = join(projectsDir, project, "chats", `${sessionId}.jsonl`);
      if (existsSync(path)) return path;
    }
  } catch {
    return null;
  }
  return null;
}

async function readGigacodeSnapshot(sessionId: string): Promise<{
  usedTokens: number; windowTokens: number; model?: string; buckets: ContextBucket[];
} | null> {
  const path = await findGigacodeChat(sessionId);
  if (path === null) return null;
  const text = await readFile(path, "utf8");
  const weights: Weights = new Map();
  let usedTokens = 0;
  let windowTokens = 0;
  let model: string | undefined;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let record: GigacodeRecord;
    try {
      record = JSON.parse(line) as GigacodeRecord;
    } catch {
      continue;
    }
    if (record.type === "assistant") {
      const total = record.usageMetadata?.totalTokenCount;
      if (Number.isFinite(total) && total! > 0) usedTokens = total!;
      if (Number.isFinite(record.contextWindowSize) && record.contextWindowSize! > 0) windowTokens = record.contextWindowSize!;
      if (typeof record.model === "string") model = record.model;
    }
    for (const part of record.message?.parts ?? []) {
      if (typeof part.text === "string") {
        if (part.thought) addWeight(weights, "reasoning", part.text);
        else if (record.type === "user" && /^<system_instructions[>\s]/.test(part.text.trimStart())) {
          addInstructions(weights, "system_or_base_instructions", part.text);
        } else addWeight(weights, "messages", part.text);
      } else if (part.functionCall) {
        addWeight(weights, "tool_calls", part.functionCall);
      } else if (part.functionResponse) {
        addWeight(weights, "tool_results", part.functionResponse);
      }
    }
  }
  if (!(usedTokens > 0) || !(windowTokens > 0)) return null;
  return { usedTokens, windowTokens, model, buckets: sumWeights(weights, usedTokens, windowTokens) };
}

const REFRESH_MS = 30_000;

function toolKind(namespace: unknown, name: unknown, server?: unknown) {
  const prefix = /^(?:mcp__|mcp:)/i;
  return (typeof server === "string" && server.length > 0) ||
    prefix.test(String(namespace ?? "")) || prefix.test(String(name ?? "")) ? "mcp" : "tool";
}

async function findRollout(id: string): Promise<string | null> {
  async function walk(dir: string): Promise<string | null> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        const match = await walk(path);
        if (match !== null) return match;
      } else if (entry.isFile() && (
        entry.name === id + ".jsonl" || entry.name.endsWith("-" + id + ".jsonl")
      )) {
        return path;
      }
    }
    return null;
  }
  for (const dirs of Object.values(SESSION_DIRS)) {
    for (const dir of dirs) {
      const match = await walk(dir);
      if (match !== null) return match;
    }
  }
  return null;
}

interface RawInspectorReport {
  session_id?: string;
  model?: string;
  context_usage?: {
    used_tokens?: number;
    window_tokens?: number;
  };
  exact_usage?: {
    latest?: {
      input_tokens?: number;
      cached_input_tokens?: number;
    };
  };
  estimated_cost?: {
    latest?: {
      available?: boolean;
      total?: number;
    };
  };
  observable_buckets?: Array<{
    name?: string;
    estimated_tokens?: number;
    estimated_window_percent?: number;
  }>;
}

function toContextWindowInfo(
  report: RawInspectorReport,
  provider: string | null = "codex",
): ContextWindowInfo {
  const usage = report.context_usage ?? {};
  const windowTokens = usage.window_tokens;
  const usedTokens = usage.used_tokens;
  if (typeof windowTokens !== "number" || !Number.isFinite(windowTokens) || windowTokens <= 0 ||
      typeof usedTokens !== "number" || !Number.isFinite(usedTokens) || usedTokens < 0) {
    return NOT_FOUND;
  }
  const buckets = (report.observable_buckets ?? []).map((bucket) => ({
    name: bucket.name ?? "unknown",
    tokens: Math.round(bucket.estimated_tokens ?? 0),
    percent: bucket.estimated_window_percent ?? 0,
  }));
  return {
    found: true,
    provider,
    sessionId: report.session_id ?? null,
    model: report.model ?? null,
    usedTokens: Math.round(usedTokens),
    windowTokens: Math.round(windowTokens),
    usedPercent: usedTokens / windowTokens * 100,
    remainingTokens: Math.max(0, Math.round(windowTokens - usedTokens)),
    inputTokens: Math.round(report.exact_usage?.latest?.input_tokens ?? 0),
    cachedTokens: Math.round(
      report.exact_usage?.latest?.cached_input_tokens ?? 0,
    ),
    costUsd:
      report.estimated_cost?.latest?.available === true &&
      typeof report.estimated_cost.latest.total === "number"
        ? report.estimated_cost.latest.total
        : null,
    buckets,
    attribution: buckets.length > 0 ? "estimated" : null,
    breakdownSource: "inspector",
    usageEstimated: false,
    history: [],
    firstInput: null,
    updatedAt: new Date().toISOString(),
  };
}

function slimInspectorReport(report: RawInspectorReport): RawInspectorReport {
  return {
    session_id: report.session_id,
    model: report.model,
    context_usage: report.context_usage,
    exact_usage: report.exact_usage ? { latest: report.exact_usage.latest } : undefined,
    estimated_cost: report.estimated_cost ? { latest: report.estimated_cost.latest } : undefined,
    observable_buckets: (report.observable_buckets ?? []).map((bucket) => ({
      name: bucket.name,
      estimated_tokens: bucket.estimated_tokens,
      estimated_window_percent: bucket.estimated_window_percent,
    })),
  };
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  const sessionByThread = new Map<string, { id: string; path: string }>();
  const infoCache = new Map<string, { at: number; info: ContextWindowInfo }>();
  const inFlight = new Map<string, Promise<ContextWindowInfo>>();
  const usageInFlight = new Map<string, Promise<NonNullable<NativeUsage> | null>>();

  const inspectorCache = new Map<string, { stamp: string; report: RawInspectorReport | null }>();
  const rolloutCache = new Map<string, RolloutReader>();

  const vibeCache = new Map<string, { stamp: string; split: { tool: number; messages: number } | null }>();
  const historyCache = new Map<string, { seq: number | string; history: ContextWindowInfo["history"] }>();

  async function vibeChunksStamp(sessionId: string): Promise<string | null> {
    const dir = join(VIBE_SESSIONS_DIR, sessionId, "chunks");
    try {
      const files = await readdir(dir);
      const parts = await Promise.all(files.filter((file) => file.endsWith(".json")).map(async (file) => {
        const info = await stat(join(dir, file)).catch(() => null);
        return info === null ? file : `${file}:${info.mtimeMs}:${info.size}`;
      }));
      return parts.sort().join("|");
    } catch {
      return null;
    }
  }

  async function stampOf(path: string): Promise<string | null> {
    try {
      const file = await stat(path);
      return `${file.mtimeMs}:${file.size}`;
    } catch {
      return null;
    }
  }

  async function inspectSession(sessionPath: string): Promise<RawInspectorReport | null> {
    const stamp = await stampOf(sessionPath);
    const cached = inspectorCache.get(sessionPath);
    if (stamp !== null && cached !== undefined && cached.stamp === stamp) return cached.report;
    const raw = await runInspector(sessionPath);
    const report = raw === null ? null : slimInspectorReport(raw);
    if (stamp !== null && report !== null) {
      trimCache(inspectorCache);
      inspectorCache.set(sessionPath, { stamp, report });
    }
    return report;
  }

  async function providerSessionId(threadId: string): Promise<string | null> {
    const events = await bb.sdk.threads.events.list({
      threadId,
      types: ["thread/identity"],
      order: "desc",
      limit: 1,
    });
    const data = events[0]?.data as { providerThreadId?: unknown } | undefined;
    if (typeof data?.providerThreadId !== "string") return null;
    const id = data.providerThreadId;
    return id === basename(id) && /^[\w.-]+$/.test(id) && id !== "." && id !== ".."
      ? id
      : null;
  }

  async function findSessionFile(
    threadId: string,
    id: string,
  ): Promise<string | null> {
    const cached = sessionByThread.get(threadId);
    if (cached?.id === id && existsSync(cached.path)) return cached.path;
    const path = await findRollout(id);
    if (path !== null) sessionByThread.set(threadId, { id, path });
    trimCache(sessionByThread);
    return path;
  }

  // A transcript can contain truncated tool output and pre-compaction turns.
  // Keep its text shares separate from the model's current context.
  async function recentHistory(threadId: string): Promise<ContextWindowInfo["history"]> {
    const weights = new Map<string, number>();
    const add = (name: string, value: unknown) => {
      if (value == null || value === "") return;
      const text = withoutBase64(typeof value === "string" ? value : JSON.stringify(value) ?? "");
      if (text === "" || text === "[]" || text === "{}") return;
      weights.set(name, (weights.get(name) ?? 0) + Buffer.byteLength(text));
    };
    let beforeSeq: number | string | undefined;
    let newestSeq: number | string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const rows = await bb.sdk.threads.events.list({
        threadId,
        types: ["item/completed", "client/turn/requested"],
        order: "desc",
        limit: 100,
        beforeSeq,
      }).catch((cause: unknown) => {
        bb.log.warn(`history page failed for ${threadId}: ${String(cause)}`);
        return [];
      });
      if (page === 0) {
        newestSeq = rows[0]?.seq;
        const cached = newestSeq === undefined ? undefined : historyCache.get(threadId);
        if (cached !== undefined && cached.seq === newestSeq) return cached.history;
      }
      for (const row of rows) {
        const data = row.data as Record<string, unknown> | null;
        if (row.type === "client/turn/requested") {
          const input = data?.input;
          if (Array.isArray(input)) {
            for (const part of input) {
              if (part?.type !== "text" || typeof part.text !== "string") continue;
              const text = part.text.trimStart();
              if (/^<system_instructions[>\s]/.test(text)) {
                addInstructions(weights, "system_or_base_instructions", text);
              } else if (/^<(?:environment_context|developer_instructions)[>\s]/.test(text)) {
                addInstructions(weights, "developer_or_mode_instructions", text);
              } else {
                add("messages", text);
              }
            }
          }
          continue;
        }
        const item = data?.item as Record<string, unknown> | undefined;
        switch (item?.type) {
          case "commandExecution":
            add("tool_calls", item.command);
            add("tool_results", item.aggregatedOutput);
            break;
          case "toolCall": {
            const kind = toolKind(undefined, item.tool, item.server);
            add(kind === "mcp" ? "mcp_calls" : "tool_calls", item.tool);
            add(kind === "mcp" ? "mcp_calls" : "tool_calls", item.arguments);
            add(kind === "mcp" ? "mcp_outputs" : "tool_results",
              item.result ?? item.error);
            break;
          }
          case "webFetch":
            add("tool_calls", [item.url, item.prompt].filter(Boolean));
            add("tool_results", item.resultText);
            break;
          case "fileRead":
            add("tool_calls", item.path);
            const isSkill = typeof item.path === "string" && basename(item.path) === "SKILL.md";
            add(isSkill ? "skills" : "tool_results", item.content);
            break;
          case "fileChange":
            if (Array.isArray(item.changes)) {
              for (const change of item.changes) {
                const file = asItem(change);
                add("tool_calls", file?.path);
                add("tool_results", file?.diff);
              }
            }
            break;
          case "agentMessage":
            add("messages", item.text);
            break;
          case "reasoning": {
            const content = item.content;
            add("reasoning", Array.isArray(content) && content.length === 0 ? item.summary : content ?? item.summary);
            break;
          }
        }
      }
      if (rows.length < 100) break;
      beforeSeq = rows.at(-1)?.seq;
      if (beforeSeq === undefined) break;
    }
    const total = [...weights.values()].reduce((sum, bytes) => sum + bytes, 0);
    const result = [...weights.entries()]
      .map(([name, bytes]) => ({ name, percent: (bytes / total) * 100 }))
      .sort((left, right) => right.percent - left.percent);
    if (newestSeq !== undefined) {
      trimCache(historyCache);
      historyCache.set(threadId, { seq: newestSeq, history: result });
    }
    return result;
  }

  async function runInspector(
    sessionPath: string,
  ): Promise<RawInspectorReport | null> {
    try {
      const { stdout } = await execFileAsync(
        CW_INSPECT,
        ["codex", "--session", sessionPath, "--json"],
        { maxBuffer: 8 * 1024 * 1024, timeout: 20_000 },
      );
      return JSON.parse(stdout) as RawInspectorReport;
    } catch (cause) {
      bb.log.warn(
        `cw-inspect failed for ${sessionPath}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      return null;
    }
  }

  function withBbUsage(info: ContextWindowInfo, usage: NonNullable<NativeUsage>): ContextWindowInfo {
    const windowTokens = Math.round(usage.modelContextWindow);
    const usedTokens = Math.round(usage.usedTokens);
    return {
      ...info,
      found: true,
      usageEstimated: usage.estimated,
      usedTokens,
      windowTokens,
      usedPercent: (usedTokens / windowTokens) * 100,
      remainingTokens: Math.max(0, windowTokens - usedTokens),
      updatedAt: usage.snapshot?.capturedAt ?? new Date().toISOString(),
    };
  }

  function reconcile(info: ContextWindowInfo): ContextWindowInfo {
    const valid = info.buckets.filter(({ tokens }) => Number.isFinite(tokens) && tokens > 0);
    const total = valid.reduce((sum, bucket) => sum + bucket.tokens, 0);
    const factor = total > info.usedTokens ? info.usedTokens / total : 1;
    let available = info.usedTokens;
    const buckets = valid.flatMap((bucket) => {
      const tokens = Math.min(available, Math.round(bucket.tokens * factor));
      available -= tokens;
      return tokens > 0 ? [{ ...bucket, tokens, percent: tokens / info.windowTokens * 100 }] : [];
    });
    return {
      ...info,
      buckets,
      attribution: buckets.length === 0
        ? null
        : factor < 1 ? "estimated" : info.attribution,
    };
  }

  async function readBbTokenUsage(threadId: string): Promise<{
    last: { tokens: number; cachedTokens?: number; outputTokens?: number; reasoningTokens?: number };
    total?: { inputTokens: number; cachedTokens: number; outputTokens: number; reasoningTokens: number };
  } | null> {
    try {
      const events = await bb.sdk.threads.events.list({
        threadId,
        types: ["thread/tokenUsage/updated"],
        order: "desc",
        limit: 1,
      });
      const data = events[0]?.data as { tokenUsage?: { last?: Record<string, unknown>; total?: Record<string, unknown> } } | undefined;
      const last = data?.tokenUsage?.last;
      if (!last) return null;
      const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
      const input = number(last.inputTokens);
      const cached = number(last.cachedInputTokens);
      const output = number(last.outputTokens);
      const reasoning = number(last.reasoningOutputTokens);
      const cacheWrite = number(last.cacheWriteInputTokens);
      const tokens = input === null ? null : cached !== null && cached > input ? input + cached : input;
      if (tokens === null || tokens <= 0) return null;
      const totalRaw = data?.tokenUsage?.total;
      const total = totalRaw === undefined ? undefined : {
        inputTokens: number(totalRaw.inputTokens) ?? 0,
        cachedTokens: number(totalRaw.cachedInputTokens) ?? 0,
        outputTokens: number(totalRaw.outputTokens) ?? 0,
        reasoningTokens: number(totalRaw.reasoningOutputTokens) ?? 0,
      };
      return {
        last: {
          tokens,
          ...(cached !== null && cached <= tokens ? { cachedTokens: cached } : {}),
          ...(output !== null ? { outputTokens: output } : {}),
          ...(reasoning !== null ? { reasoningTokens: reasoning } : {}),
          ...(cacheWrite !== null ? { cacheWriteTokens: cacheWrite } : {}),
        },
        ...(total === undefined ? {} : { total }),
      };
    } catch {
      return null;
    }
  }

  function readBbUsage(threadId: string): Promise<NonNullable<NativeUsage> | null> {
    const pending = usageInFlight.get(threadId);
    if (pending) return pending;

    const request = bb.sdk.threads.context({ threadId }).then((contextResult) => {
      const usage = contextResult?.usage;
      return usage && Number.isFinite(usage.modelContextWindow) && usage.modelContextWindow > 0 &&
        Number.isFinite(usage.usedTokens) && usage.usedTokens >= 0 ? usage : null;
    }).catch((cause: unknown) => {
      bb.log.warn(`thread context lookup failed for ${threadId}: ${String(cause)}`);
      return null;
    }).finally(() => usageInFlight.delete(threadId));
    usageInFlight.set(threadId, request);
    return request;
  }

  async function loadThread(threadId: string): Promise<ContextWindowInfo> {
    const native = await readBbUsage(threadId);
    const previous = matchingContext(threadId, native);
    if (previous) return previous;
    let info = native === null ? NOT_FOUND : withBbUsage(NOT_FOUND, native);
    const snapshot = native?.snapshot;
    if (snapshot?.usedTokens === info.usedTokens && snapshot.contextWindowTokens === info.windowTokens) {
      const buckets = snapshot.categories.filter(({ kind }) => kind === "used").map((category) => ({
        name: category.id,
        label: category.label,
        tokens: category.tokens,
        percent: 0,
      }));
      if (buckets.some(({ tokens }) => tokens > 0)) {
        info = {
          ...info,
          model: snapshot.model,
          sessionId: snapshot.providerSessionId,
          attribution: snapshot.estimated ? "estimated" : "reported",
          breakdownSource: "bb",
          buckets,
        };
      }
    }

    try {
      const thread = await bb.sdk.threads.get({ threadId });
      const provider = thread.providerId;
      const hasNativeBuckets = info.buckets.length > 0;
      info = { ...info, provider };
      if (!hasNativeBuckets || provider === "codex") {
        const id = await providerSessionId(threadId);
        if (id !== null) {
          const vibe = !hasNativeBuckets && native !== null ? await readVibeBreakdown([id]) : null;
          if (vibe !== null) {
            const chunkStamp = await vibeChunksStamp(vibe.id);
            const cachedVibe = vibeCache.get(vibe.id);
            let split: { tool: number; messages: number } | null;
            if (chunkStamp !== null && cachedVibe !== undefined && cachedVibe.stamp === chunkStamp) {
              split = cachedVibe.split;
            } else {
              split = await vibeConversationSplit(vibe.id);
              if (chunkStamp !== null) {
                trimCache(vibeCache);
                vibeCache.set(vibe.id, { stamp: chunkStamp, split });
              }
            }
            info = { ...info, buckets: vibeBuckets(vibe.breakdown, info, split), attribution: "estimated", breakdownSource: "vibe" };
          } else {
            if (provider === "acp-gigacode") {
              try {
                const snap = await readGigacodeSnapshot(id);
                if (snap !== null) {
                  info = {
                    ...info,
                    found: true,
                    sessionId: id,
                    model: snap.model ?? null,
                    usedTokens: snap.usedTokens,
                    windowTokens: snap.windowTokens,
                    usedPercent: snap.usedTokens / snap.windowTokens * 100,
                    remainingTokens: Math.max(0, snap.windowTokens - snap.usedTokens),
                    attribution: "estimated",
                    breakdownSource: "gigacode",
                    buckets: snap.buckets,
                    updatedAt: new Date().toISOString(),
                  };
                }
              } catch (cause) {
                bb.log.warn(`gigacode breakdown failed for ${threadId}: ${String(cause)}`);
              }
            }
            if (provider === "acp-devin" && info.found) {
              try {
                const devinBuckets = await readDevinBreakdown(id, info);
                if (devinBuckets !== null) {
                  info = { ...info, buckets: devinBuckets, attribution: "estimated", breakdownSource: "devin" };
                }
              } catch (cause) {
                bb.log.warn(`devin breakdown failed for ${threadId}: ${String(cause)}`);
              }
            }
            const path = await findSessionFile(threadId, id);
            const report = path === null || hasNativeBuckets ? null : await inspectSession(path);
            if (report?.session_id === id) {
              const local = toContextWindowInfo(report, provider);
              if (local.found) info = native === null ? local : withBbUsage(local, native);
            }
            if (path !== null && info.found) {
              let reader = rolloutCache.get(path);
              if (reader === undefined) {
                reader = new RolloutReader();
                trimCache(rolloutCache);
                rolloutCache.set(path, reader);
              }
              await reader.sync(path);
              const breakdown = reader.snapshot(info);
              info = { ...info, firstInput: breakdown.firstInput,
                ...(breakdown.latestInput === undefined ? {} : { latestInput: breakdown.latestInput }),
                ...(breakdown.inputHistory === undefined ? {} : { inputHistory: breakdown.inputHistory }),
                ...(breakdown.turnInputHistory === undefined ? {} : { turnInputHistory: breakdown.turnInputHistory }),
                ...(breakdown.lastTurnUsage === undefined ? {} : { lastTurnUsage: breakdown.lastTurnUsage }),
                ...(breakdown.lastTurnChange === undefined ? {} : { lastTurnChange: breakdown.lastTurnChange }) };
              if (!hasNativeBuckets && breakdown.buckets.length > 0) {
                info = { ...info, buckets: breakdown.buckets, attribution: "estimated", breakdownSource: "rollout" };
              }
            }
          }
        }
      }
    } catch (cause) {
      bb.log.warn(`optional context details failed for ${threadId}: ${String(cause)}`);
    }
    info = reconcile(info);
    if (info.buckets.length === 0) {
      try {
        info = { ...info, history: await recentHistory(threadId) };
      } catch (cause) {
        bb.log.warn(`thread history lookup failed for ${threadId}: ${String(cause)}`);
      }
    }
    if (info.buckets.length === 0 && info.found && info.history.length > 0) {
      const total = info.history.reduce((sum, item) => sum + item.percent, 0);
      if (total > 0) {
        const buckets = info.history
          .filter((item) => item.percent > 0)
          .map((item) => {
            const tokens = Math.round(info.usedTokens * item.percent / total);
            return { name: item.name, tokens, percent: tokens / info.windowTokens * 100 };
          })
          .filter((bucket) => bucket.tokens > 0);
        if (buckets.length > 0) {
          info = { ...info, buckets, attribution: "estimated", breakdownSource: "thread", history: [] };
        }
      }
    }
    if (info.latestInput === undefined && info.found) {
      const tokenUsage = await readBbTokenUsage(threadId);
      if (tokenUsage !== null) {
        info = { ...info, latestInput: { ...tokenUsage.last, buckets: info.buckets },
          ...(tokenUsage.total === undefined ? {} : { sessionTotal: tokenUsage.total }) };
      }
    }
    return info;
  }

  function matchingContext(threadId: string, usage: NativeUsage | null): ContextWindowInfo | undefined {
    const cached = infoCache.get(threadId);
    if (!cached || !usage || usage.snapshot) return;
    // The rollout can record task completion after the final token count.
    if (Date.now() - cached.at >= (cached.info.breakdownSource === "rollout" ? 5_000 : REFRESH_MS)) return;
    const info = cached.info;
    if (info.found && info.breakdownSource !== "bb" && info.usedTokens === usage.usedTokens &&
        info.windowTokens === usage.modelContextWindow && !!info.usageEstimated === !!usage.estimated) return info;
  }

  function inspectThread(threadId: string): Promise<ContextWindowInfo> {
    const pending = inFlight.get(threadId);
    if (pending) return pending;
    const request = loadThread(threadId).then((info) => {
      if (infoCache.get(threadId)?.info !== info) infoCache.set(threadId, { at: Date.now(), info });
      trimCache(infoCache);
      return info;
    }).finally(() => inFlight.delete(threadId));
    inFlight.set(threadId, request);
    return request;
  }

  bb.rpc.register(rpcContract, {
    contextWindow: async ({ threadId, summaryOnly }) => {
      if (!summaryOnly) return inspectThread(threadId);
      const native = await readBbUsage(threadId);
      return native === null ? NOT_FOUND : matchingContext(threadId, native) ?? withBbUsage(NOT_FOUND, native);
    },
  });

  bb.onDispose(() => {
    infoCache.clear();
    usageInFlight.clear();
    sessionByThread.clear();
    inspectorCache.clear();
    rolloutCache.clear();
    vibeCache.clear();
    historyCache.clear();
    bb.log.info("disposed");
  });
}
