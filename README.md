# Context Bar

A context meter above the [BB](https://getbb.app/) composer. See how much of the model’s window is full and what is taking up space.

[Русская версия](README.ru.md)

![Context Bar showing the model’s window and its color-coded categories](screenshots/context.png)

## Install

Requires BB 0.52 and plugin SDK 0.6.343 or later.

```sh
bb plugin install git:https://github.com/ttm012/bb-plugins.git@v0.1.0
```

Open an existing BB thread and look above the composer. Click the meter for exact displayed token counts and a more precise breakdown. If you have an earlier local version named Context Window Inspector, you can disable it to keep a single meter.

## Read the meter

- The left side shows fill and tokens used. The right side shows the window size.
- The red mark sits at **50%** of the window. It is a visual guide; model limits and compaction thresholds come from the provider.
- With category data, the colored segments and labels run in the same order, largest first. Every segment is a share of the full window.
- When there are **two lines**, the upper line is the model’s context usage. The lower **History** line is the distribution of recent text recorded by BB. You may see this with Devin or Pi when only the overall window usage is available.
- **First request** appears in the expanded view when the first input count and a matching local Codex or Agentastic log are available. It shows how a thread can start with thousands of tokens before any tool results arrive.

### Categories

- **Prompt** groups system instructions, project rules, permissions, and environment context.
- **Tools** covers definitions and arguments. **Outputs** covers ordinary tool results.
- **MCP** groups visible MCP definitions, instructions, calls, and results.
- **Skills**, **Plugins**, and **Memory** cover the catalog, instructions, or text visible in the recorded context.
- **Chat** covers user and assistant messages. **Reasoning** and **Summary** appear when the source exposes them separately. **Agents** measures instructions about agent roles, even in a turn that spawned no agents.

### Data and accuracy

BB’s context telemetry provides the overall token count and window capacity. When the provider supplies matching categories, the meter uses them. For Codex, Agentastic, and Mistral Vibe, matching logs on the BB server machine can provide an estimated breakdown. The optional [`cw-inspect` CLI](https://github.com/androidZzT/context-window-inspector) can fill in missing usage for supported Codex-style logs and supply cache details. To use a nondefault Codex session directory, set `CONTEXT_BAR_CODEX_DIR` for the BB server.

Log estimates distribute the measured tokens by the size of observable blocks. Different kinds of text can tokenize differently. For other providers, the History fallback groups up to 300 recent BB events and displays shares of recorded text. Missing telemetry appears as a status. The plugin returns aggregates and does not send prompt text or session files to another service.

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

[MIT + NO CLAUDE license](LICENSE): MIT terms plus a prohibition on use with Claude products.
