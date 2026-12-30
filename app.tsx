import { useEffect, useState } from "react";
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

function BucketRows({ buckets }: { buckets: ContextBucket[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-1 tabular-nums">
      {buckets.map((bucket) => {
        const meta = metaFor(bucket.name, bucket.label);
        return [
          <dt key={bucket.name + "-name"} title={meta.detail} className="flex items-center gap-1.5">
            <ColorDot color={metaFor(compactName(bucket.name), bucket.label).color} />
            <span className="text-[11px] lowercase">{meta.label}</span>
          </dt>,
          <dd key={bucket.name + "-tokens"} className="text-right">{exactTokens.format(bucket.tokens)}</dd>,
          <dd key={bucket.name + "-percent"} className="text-right">{formatPercent(bucket.percent)}</dd>,
        ];
      })}
    </dl>
  );
}

function ContextBar({ threadId }: { threadId: string }) {
  const { info, failed } = useContextWindow(threadId);
  const [expanded, setExpanded] = useState(false);
  const hasUsage = info?.found === true;
  const sourceBuckets = info?.buckets ?? [];
  const buckets = visibleBuckets(sourceBuckets, true);
  const firstInput = info?.firstInput;
  const segments = buckets.filter((bucket) => PRIMARY_BUCKETS.includes(bucket.name) || bucket.percent >= 0.1);
  const missing = PRIMARY_BUCKETS.filter((name) => !buckets.some((bucket) => bucket.name === name));
  const legend = [
    ...segments.map((bucket) => ({ name: bucket.name, bucket })),
    ...missing.map((name) => ({ name, bucket: undefined })),
  ];
  const segmentOrder = new Map(segments.map((bucket, index) => [bucket.name, index]));
  const detailBuckets = visibleBuckets(sourceBuckets).sort((left, right) => (
    (segmentOrder.get(compactName(left.name)) ?? segments.length) -
    (segmentOrder.get(compactName(right.name)) ?? segments.length)
  ));
  const smartLimit = hasUsage ? Math.floor(info.windowTokens * SMART_ZONE_PERCENT / 100) : null;
  const markerLabel = smartLimit === null ? null
    : `Smart zone · ${SMART_ZONE_PERCENT}% · ${exactTokens.format(smartLimit)}`;
  const usedPercent = hasUsage ? info.usedPercent : 0;
  const usedWidth = Math.min(100, usedPercent);
  const shownPercent = segments.reduce((total, bucket) => total + bucket.percent, 0);
  const widthScale = usedPercent > 100 ? 100 / usedPercent : 1;
  const historyGroups = new Map<string, number>();
  for (const entry of info?.history ?? []) {
    const name = compactName(entry.name);
    historyGroups.set(name, (historyGroups.get(name) ?? 0) + entry.percent);
  }
  const history = [...historyGroups.entries()]
    .map(([name, percent]) => ({ name, percent }))
    .sort((left, right) => right.percent - left.percent);
  const showHistory = segments.length === 0 && history.length > 0;
  const status = failed ? "Unavailable" : info === null ? "Loading…" : "No usage data";
  const summary = hasUsage
    ? `${exactTokens.format(info.usedTokens)} of ${exactTokens.format(info.windowTokens)} tokens · ${exactTokens.format(info.remainingTokens)} free${info.usageEstimated ? " · Estimated usage" : ""}`
    : "Context usage is available when the provider sends a measurement";
  const canExpand = hasUsage || showHistory;
  const cachePercent = info && info.inputTokens > 0
    ? info.cachedTokens / info.inputTokens * 100
    : null;

  return (
    <div className="w-full min-w-0 px-1.5 py-1 text-xs">
      <button
        type="button"
        aria-expanded={canExpand ? expanded : undefined}
        disabled={!canExpand}
        onClick={() => setExpanded((value) => !value)}
        title={markerLabel === null ? summary : `${summary} · ${markerLabel}`}
        className="flex w-full min-w-0 flex-col gap-1.5 rounded-sm text-left focus-visible:outline focus-visible:outline-1"
      >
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
              className="absolute inset-y-[1px] z-10 w-0.5 -translate-x-1/2 rounded-full bg-[#d9433d]"
              style={{ left: `${SMART_ZONE_PERCENT}%` }} />
          )}
        </span>
        {!expanded && segments.length > 0 ? (
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
            {legend.map(({ name, bucket }) => {
              const meta = metaFor(name, bucket?.label);
              return (
                <span key={name} className="inline-flex items-center gap-1"
                  title={bucket ? `${meta.detail ?? meta.label} · ${exactTokens.format(bucket.tokens)} tokens · ${formatPercent(bucket.percent)}` : "Category data unavailable"}>
                  {bucket ? <ColorDot color={meta.color} /> : null}
                  <span className="text-[11px] lowercase">{meta.label}</span>
                  <span className="tabular-nums">{bucket ? compactTokens.format(bucket.tokens) : "–"}</span>
                </span>
              );
            })}
          </span>
        ) : null}
        {!expanded && showHistory ? (
          <span className="flex w-full flex-col gap-1">
            <span aria-hidden="true" className="flex h-1 w-full overflow-hidden rounded-full bg-border">
              {history.map(({ name, percent }) => (
                <span key={name} className="shrink-0" title={metaFor(name).label}
                  style={{ width: `${percent}%`, backgroundColor: metaFor(name).color }} />
              ))}
            </span>
            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-muted-foreground">
              <span className="text-[11px] font-medium lowercase" title="Shares of recorded text in BB">History</span>
              {history.map(({ name, percent }) => (
                <span key={name} className="inline-flex items-center gap-1">
                  <ColorDot color={metaFor(name).color} />
                  <span className="text-[11px] lowercase">{metaFor(name).label}</span>
                  <span className="tabular-nums">{formatCompactPercent(percent)}</span>
                </span>
              ))}
            </span>
          </span>
        ) : null}
      </button>
      {expanded && canExpand ? (
        <div className="mt-2 flex flex-col gap-1.5 text-muted-foreground">
          {hasUsage ? <p className="tabular-nums">{summary}
            {cachePercent !== null ? ` · Cache ${formatPercent(cachePercent)}` : ""}
            {info.costUsd !== null ? ` · $${info.costUsd.toFixed(2)}` : ""}
            {failed ? " · Refresh failed" : ""}</p> : null}
          {detailBuckets.length > 0 ? (
            <>
              <p>{info?.attribution === "estimated" ? "Estimated tokens" : "Reported tokens"} · % of window</p>
              <BucketRows buckets={detailBuckets} />
            </>
          ) : history.length > 0 ? (
            <>
              <p>Recent history · share of recorded text</p>
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 tabular-nums">
                {history.map((entry) => {
                  const meta = metaFor(entry.name);
                  return [
                    <dt key={entry.name + "-name"} title={meta.detail} className="flex items-center gap-1.5">
                      <ColorDot color={meta.color} />
                      <span className="text-[11px] lowercase">{meta.label}</span>
                    </dt>,
                    <dd key={entry.name + "-percent"} className="text-right">{formatPercent(entry.percent)}</dd>,
                  ];
                })}
              </dl>
            </>
          ) : <p>Category breakdown unavailable</p>}
          {firstInput ? (
            <details className="mt-1 border-t border-border pt-1.5">
              <summary className="cursor-pointer">
                First request · {exactTokens.format(firstInput.tokens)} input tokens
              </summary>
              <p className="my-1.5">Estimated tokens · % of first input</p>
              <BucketRows buckets={visibleBuckets(firstInput.buckets, true)} />
            </details>
          ) : null}
          {markerLabel === null ? null : <p className="mt-1">{markerLabel}</p>}
        </div>
      ) : null}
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
