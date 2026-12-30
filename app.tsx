import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { definePluginApp, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import type { ContextBucket, ContextWindowInfo, rpcContract } from "./server";

function useContextWindow(threadId: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [info, setInfo] = useState<ContextWindowInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const load = async () => {
      let delay = 5_000;
      try {
        const result = await rpc.call("contextWindow", { threadId });
        if (!alive) return;
        setInfo(result);
        setFailed(false);
        if (result.found) delay = 15_000;
      } catch {
        if (alive) setFailed(true);
      } finally {
        if (alive) timer = window.setTimeout(load, delay);
      }
    };
    void load();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [rpc, threadId]);

  return { info, failed };
}

interface BucketMeta {
  label: string;
  color: string;
  detail?: string;
  group?: string;
  compactGroup?: string;
}

const BUCKET_META: Record<string, BucketMeta> = {
  prompt: { label: "Prompt", color: "#c6a760", detail: "System prompt and runtime instructions" },
  tool_results: { label: "Outputs", color: "#ce8d66", detail: "Tool results returned to the model" },
  tool_calls: { label: "Tools", color: "#708abe", detail: "Tool invocations" },
  skills: { label: "Skills", color: "#76a57b" },
  summaries: { label: "Summary", color: "#9daa7a", detail: "Compaction summary" },
  system_or_base_instructions: { label: "System", color: "#c6a760", detail: "System prompt", compactGroup: "prompt" },
  developer_or_mode_instructions: { label: "Rules", color: "#c6a760", detail: "Developer and mode instructions", compactGroup: "prompt" },
  system_tools: { label: "Schemas", color: "#708abe", detail: "Tool definitions", compactGroup: "tool_calls" },
  custom_agents: { label: "Agents", color: "#969fc3" },
  mcp_or_dynamic_tools: { label: "MCP", color: "#66a8b3", detail: "MCP and dynamic tool definitions" },
  mcp_tools: { label: "MCP", color: "#66a8b3", group: "mcp_or_dynamic_tools" },
  mcp_calls: { label: "MCP", color: "#66a8b3", detail: "MCP calls", group: "mcp_or_dynamic_tools" },
  mcp_outputs: { label: "MCP", color: "#66a8b3", detail: "MCP output", group: "mcp_or_dynamic_tools" },
  mcp_server_instructions: { label: "MCP", color: "#66a8b3", detail: "MCP server instructions", group: "mcp_or_dynamic_tools" },
  memory_files: { label: "Memory", color: "#9a85bb" },
  plugins: { label: "Plugins", color: "#ba7e99", detail: "Plugin instructions injected into the context" },
  hooks: { label: "Hooks", color: "#ae9b73" },
  reasoning: { label: "Reasoning", color: "#b6766e" },
  messages: { label: "Chat", color: "#a5aab4" },
  user_messages: { label: "Chat", color: "#a5aab4", group: "messages" },
  assistant_messages: { label: "Chat", color: "#a5aab4", group: "messages" },
  vibe_system: { label: "System", color: "#c6a760", group: "system_or_base_instructions", compactGroup: "prompt" },
  vibe_tools: { label: "Schemas", color: "#708abe", group: "system_tools", compactGroup: "tool_calls" },
  vibe_skills: { label: "Skills", color: "#76a57b", group: "skills" },
  vibe_conversation: { label: "History", color: "#a5aab4", detail: "Vibe conversation" },
  vibe_tool_output: { label: "Outputs", color: "#ce8d66", group: "tool_results" },
  vibe_messages: { label: "Chat", color: "#a5aab4", group: "messages" },
};

function metaFor(name: string, label?: string): BucketMeta {
  if (Object.hasOwn(BUCKET_META, name)) return BUCKET_META[name];
  return {
    label: label ?? name.replaceAll("_", " "),
    color: "#9ca3af",
  };
}

const SMART_ZONE_PERCENT = 50;
const PRIMARY_BUCKETS = ["prompt", "skills", "plugins", "mcp_or_dynamic_tools", "tool_calls", "tool_results", "memory_files", "messages"];

function compactName(name: string) {
  const meta = metaFor(name);
  return meta.compactGroup ?? meta.group ?? name;
}

function visibleBuckets(buckets: ContextBucket[], compact = false) {
  const groups = new Map<string, ContextBucket>();
  for (const bucket of buckets) {
    if (bucket.tokens <= 0 || ["other", "unknown"].includes(bucket.name)) continue;
    const meta = metaFor(bucket.name);
    const key = compact ? compactName(bucket.name) : meta.group ?? bucket.name;
    const existing = groups.get(key);
    groups.set(key, {
      name: key,
      label: bucket.label,
      tokens: (existing?.tokens ?? 0) + bucket.tokens,
      percent: (existing?.percent ?? 0) + bucket.percent,
    });
  }
  return [...groups.values()].sort((left, right) => right.tokens - left.tokens);
}

const exactTokens = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
const compactTokens = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 0,
});

function formatCompactPercent(value: number) {
  return `${Math.round(value)}%`;
}

function formatPercent(value: number) {
  return value > 0 && value < 0.1 ? "<0.1%" : `${value.toFixed(1)}%`;
}

function ColorDot({ color }: { color: string }) {
  return <span className="inline-block size-2 shrink-0 rounded-sm" style={{ backgroundColor: color }} />;
}

function ContextBar({ threadId }: { threadId: string }) {
  const { info, failed } = useContextWindow(threadId);
  const legendRef = useRef<HTMLSpanElement | null>(null);
  const [legendFit, setLegendFit] = useState<number | null>(null);
  const hasUsage = info?.found === true;
  const sourceBuckets = info?.buckets ?? [];
  const buckets = visibleBuckets(sourceBuckets, true);
  const segments = buckets.filter((bucket) => PRIMARY_BUCKETS.includes(bucket.name) || bucket.percent >= 0.1);
  const smartLimit = hasUsage ? Math.floor(info.windowTokens * SMART_ZONE_PERCENT / 100) : null;
  const markerLabel = smartLimit === null ? null
    : `Smart zone · ${SMART_ZONE_PERCENT}% · ${exactTokens.format(smartLimit)}`;
  const usedPercent = hasUsage ? info.usedPercent : 0;
  const usedWidth = Math.min(100, usedPercent);
  const shownPercent = segments.reduce((total, bucket) => total + bucket.percent, 0);
  const widthScale = usedPercent > 100 ? 100 / usedPercent : 1;
  const status = failed ? "Unavailable" : info === null ? "Loading…" : "No usage data";
  const summary = hasUsage
    ? `${exactTokens.format(info.usedTokens)} of ${exactTokens.format(info.windowTokens)} tokens · ${exactTokens.format(info.remainingTokens)} free${info.usageEstimated ? " · Estimated usage" : ""}`
    : "Context usage is available when the provider sends a measurement";
  const legendSignature = segments.map((bucket) => `${bucket.name}:${bucket.tokens}`).join("|");
  useLayoutEffect(() => {
    const node = legendRef.current;
    if (node === null || legendFit !== null) return;
    const children = Array.from(node.children) as HTMLElement[];
    let used = 0;
    let count = 0;
    for (const child of children) {
      const width = child.getBoundingClientRect().width;
      const next = used + (count > 0 ? 12 : 0) + width;
      if (next > node.clientWidth - 2) break;
      used = next;
      count += 1;
    }
    setLegendFit(count);
  });
  useEffect(() => {
    setLegendFit(null);
  }, [legendSignature]);
  useEffect(() => {
    const node = legendRef.current;
    if (node === null) return;
    const observer = new ResizeObserver(() => setLegendFit(null));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const visibleSegments = legendFit === null ? segments : segments.slice(0, legendFit);

  return (
    <div className="w-full min-w-0 px-1.5 py-1 text-xs"
      title={markerLabel === null ? summary : `${summary} · ${markerLabel}`}>
      <div className="flex w-full min-w-0 flex-col gap-1.5 rounded-sm">
        <span className="flex items-baseline justify-between gap-3">
          <span className="flex items-baseline gap-2">
            <span className="font-medium">Context</span>
            {hasUsage ? (
              <span className="font-medium tabular-nums">{formatCompactPercent(usedPercent)}</span>
            ) : (
              <span className="text-muted-foreground">{status}</span>
            )}
            {hasUsage ? (
              <span className="tabular-nums text-muted-foreground">{compactTokens.format(info.usedTokens)}</span>
            ) : null}
          </span>
          {hasUsage ? (
            <span className="tabular-nums text-muted-foreground">{compactTokens.format(info.windowTokens)}</span>
          ) : null}
        </span>
        <span aria-hidden="true" className="relative block w-full py-[3px]">
          <span className="flex h-2 w-full overflow-hidden rounded-full bg-border">
            {segments.map((bucket) => {
              const meta = metaFor(bucket.name, bucket.label);
              return (
                <span key={bucket.name} className="shrink-0" title={meta.label}
                  style={{ width: `${bucket.percent * widthScale}%`, backgroundColor: meta.color }} />
              );
            })}
            <span className="shrink-0 bg-muted-foreground/60"
              style={{ width: `${Math.max(0, usedWidth - shownPercent * widthScale)}%` }} />
          </span>
          {markerLabel === null ? null : (
            <span title={markerLabel}
              style={{
                position: "absolute", top: -1, bottom: -1, left: `${SMART_ZONE_PERCENT}%`,
                width: 2, transform: "translateX(-50%)", zIndex: 10, borderRadius: 9999,
                backgroundColor: "#d9433d",
              }} />
          )}
        </span>
        {segments.length > 0 ? (
          <span ref={legendRef} className="flex items-center gap-x-3 overflow-hidden whitespace-nowrap text-muted-foreground">
            {visibleSegments.map((bucket) => {
              const meta = metaFor(bucket.name, bucket.label);
              return (
                <span key={bucket.name} className="inline-flex shrink-0 items-center gap-1"
                  title={`${meta.detail ?? meta.label} · ${exactTokens.format(bucket.tokens)} tokens · ${formatPercent(bucket.percent)}`}>
                  <ColorDot color={meta.color} />
                  <span className="text-[11px] lowercase">{meta.label}</span>
                  <span className="tabular-nums">{compactTokens.format(bucket.tokens)}</span>
                </span>
              );
            })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function ContextBanner() {
  const { scope } = useComposer();
  if (scope.kind !== "thread" && scope.kind !== "queued-message") return null;
  return <ContextBar key={scope.threadId} threadId={scope.threadId} />;
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "context-bar",
    scopes: ["thread", "queued-message"],
    banners: [{ id: "context-window-banner", chrome: "bare", component: ContextBanner }],
  });
});
