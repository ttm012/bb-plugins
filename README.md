# Context Bar

A context meter above the [BB](https://getbb.app/) composer. Check how much room is left in the current conversation before adding a large prompt or asking the model to read more files. Open the breakdown to see what takes up the most space.

**v0.3.2 · Public beta**

[Русская версия](README.ru.md)

![Context Bar showing the model’s window and its color-coded categories](screenshots/context.png)

## Install the published release

Requires BB 0.52 and plugin SDK 0.6.343 or later.

```sh
bb plugin install git:https://github.com/ttm012/bb-plugins.git@v0.3.2
```

Open an existing BB thread and look above the composer. If you have an earlier local version named Context Window Inspector, you can disable it to keep a single meter.

## Read the meter

- The left side shows fill and tokens used. The right side shows the window size.
- The thin mark shows **50%** of the model window as a visual guide. Around the mark, the percentage has extra precision. The **compact** action appears from 45% when the thread has a context reading.
- Colored segments show each visible category’s share of the full window. Categories too small to fill a stripe share an occupied section. Free space is shown in gray.
- Hover or focus a label, or tap it on mobile, to highlight its segment and see the exact count used by the breakdown. Open **+tokens** or **Details** for the full breakdown. The **+** number is the sum of occupied tokens whose labels are hidden.

### Read the expanded panel

Open **+tokens** or **Details** to expand the panel above the meter. The panel shares the meter’s width and stacks its sections on narrow screens.

![Context Bar expanded panel with first and latest call diagnostics, turn usage, and the context history chart](screenshots/panel.png)

With a matching Codex-style session log, **Latest call** shows model input and an estimated breakdown by source. **First call** shows the initial input and the estimated share of automatically supplied context. **Last turn usage** sums input and output across the recorded calls in the last completed turn. Cached tokens are included in input and shown underneath it. The history chart shows the last call’s input as a share of the window for each recorded turn. Its trend colors follow the 45% and 50% guides, and points after compaction are marked when the log provides the event.

### Categories

- **Prompt** groups system instructions, project rules, permissions, and environment context.
- **Schemas** covers tool definitions. **Calls** covers tool invocations and arguments. **Outputs** covers tool results.
- MCP definitions, instructions, calls, and results can appear as separate categories.
- **Skills**, **Plugins**, and **Memory** cover the catalog, instructions, or text visible in the recorded context.
- **Chat** covers user and assistant messages. **Reasoning** and **Summary** appear when the source exposes them separately. **Agents** measures instructions about agent roles, even in a turn that spawned no agents.

### Data and accuracy

BB’s context telemetry provides the overall token count and window capacity. When the provider supplies matching categories, the meter uses them. Matching local records can supply estimates for Codex, Agentastic, Mistral Vibe, Devin, and GigaCode when their provider-specific data is available. The optional [`cw-inspect` CLI](https://github.com/androidZzT/context-window-inspector) can fill in missing usage for supported Codex-style logs and supply cache details. To use a nondefault Codex session directory, set `CONTEXT_BAR_CODEX_DIR` for the BB server.

Log estimates distribute the measured tokens by the size of observable blocks. Different kinds of text can tokenize differently. Without a matching breakdown, up to 300 recent BB thread events provide observed text shares. When total usage is known, those shares can be used to estimate token categories. Otherwise they appear as recent activity. Unattributed tokens appear on their own line. The plugin returns aggregates and does not send prompt text or session files to another service.

## Versions and credits

- **0.3.2 · Public beta** — the Cache block is a column-aligned list, and Last turn Input/Output sit in two columns.
- **0.3.0 · Public beta** — the Cache block adds the last-call hit, cache writes and plain-language notes.
- **0.2.8 · Public beta** — one Last turn block on the left, a Cache block on the right.
- **0.2.7 · Public beta** — the First call row moved under the chart, and cache health is shown in the panel and beside the meter.
- **0.2.6 · Public beta** — cached and output tokens of the latest call and the thread total come from BB token telemetry.
- **0.2.5 · Public beta** — Latest call is read from BB token telemetry when the provider has no session log.
- **0.2.4 · Public beta** — the details panel keeps the same blocks for every provider, with zeros when a value is missing.
- **0.2.3 · Public beta** — the details panel opens as an overlay above the meter without shifting it.
- **0.2.2 · Public beta** — rollout logs are parsed incrementally, so appending turns no longer re-reads the whole transcript.
- **0.2.1 · Public beta** — refreshed screenshots from the current interface.
- **0.2.0 · Public beta** — unified details panel, first and latest input diagnostics, turn usage and cache, and context history.
- **0.1.0 · Initial release** — context meter, category breakdown, and the 50% guide.

Built by [Tural](https://github.com/ttm012) and Mistral.

## References

- [Context Meter](https://github.com/Hazihell/bb-plugin-context-meter) suggested keeping a thin meter above the composer and marking a working threshold. Context Bar places its mark at 50% of the model’s own window.
- [Claude Code’s `/context`](https://code.claude.com/docs/en/commands) inspired the color-coded categories and detailed list of what fills the window.
- [Context Health](https://github.com/MacHatter1/bb-context-health) informed the distinction between recorded text and measured model context.
- [Context Window Inspector](https://github.com/androidZzT/context-window-inspector) is the optional upstream `cw-inspect` CLI used for Codex-style log reports.

## Develop

```sh
npm ci
npm run typecheck
npm run build
npm test
```

[MIT + NO CLAUDE license](LICENSE) · [0xProto font license](licenses/0xProto-OFL.txt)
