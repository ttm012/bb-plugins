# Context Bar

A context meter above the [BB](https://getbb.app/) composer. Check how much room is left in the current conversation before adding a large prompt or asking the model to read more files. Open the breakdown to see what takes up the most space.

[Русская версия](README.ru.md)

![Context Bar showing the model’s window and its color-coded categories](screenshots/context.png)

## Install the published release

Requires BB 0.52 and plugin SDK 0.6.343 or later.

```sh
bb plugin install git:https://github.com/ttm012/bb-plugins.git@v0.1.0
```

Open an existing BB thread and look above the composer. The sections below describe the current source version. Use the build instructions to try these changes locally. If you have an earlier local version named Context Window Inspector, you can disable it to keep a single meter.

## Read the meter

- The left side shows fill and tokens used. The right side shows the window size.
- The thin mark shows **50%** of the model window as a visual guide. The provider controls the model limit and when compaction happens. Around the mark, the percentage has extra precision.
- Colored segments show each visible category’s share of the full window. Categories too small to fill a stripe share an occupied section. Free space is shown in gray.
- Hover or focus a label, or tap it on mobile, to highlight its segment and see the exact count used by the breakdown. Open **+tokens** or **Details** for the full breakdown. The **+** number is the sum of occupied tokens whose labels are hidden.

### Categories

- **Prompt** groups system instructions, project rules, permissions, and environment context.
- **Schemas** covers tool definitions. **Calls** covers tool invocations and arguments. **Outputs** covers tool results.
- MCP definitions, instructions, calls, and results can appear as separate categories.
- **Skills**, **Plugins**, and **Memory** cover the catalog, instructions, or text visible in the recorded context.
- **Chat** covers user and assistant messages. **Reasoning** and **Summary** appear when the source exposes them separately. **Agents** measures instructions about agent roles, even in a turn that spawned no agents.

### Data and accuracy

BB’s context telemetry provides the overall token count and window capacity. When the provider supplies matching categories, the meter uses them. For Codex, Agentastic, and Mistral Vibe, matching logs on the BB server machine can provide an estimated breakdown. The optional [`cw-inspect` CLI](https://github.com/androidZzT/context-window-inspector) can fill in missing usage for supported Codex-style logs and supply cache details. To use a nondefault Codex session directory, set `CONTEXT_BAR_CODEX_DIR` for the BB server.

Log estimates distribute the measured tokens by the size of observable blocks. Different kinds of text can tokenize differently. When no provider breakdown or local log matches, the details show the share of observed text bytes from up to 300 recent BB thread events. These shares describe recent activity separately from the token meter. Unattributed tokens appear on their own line. The plugin returns aggregates and does not send prompt text or session files to another service.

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
