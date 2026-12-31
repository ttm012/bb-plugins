**v0.2.9 · Public beta**

Context Bar helps you see whether the current BB conversation has room for a large prompt or more files. The meter above the composer shows the percentage and tokens used on the left and the model window size on the right. The thin mark at 50% is a visual guide. The compact action appears from 45% when usage is available.

Colored stripes show what fills the window. Categories too small for a stripe share an occupied section. Gray stripes show free space. Hover or focus a label, or tap it on mobile, to highlight its segment and see its count. Open the number prefixed with + to see the categories hidden from the compact legend.

Open the full-width panel to inspect the first and latest model inputs, automatic setup, turn usage with cached input, and a chart of input relative to the window when a matching Codex-style session log is available. The chart follows the last call of each recorded turn. The usage summary aggregates every recorded call of the completed turn.

**Prompt** (system, developer, and mode instructions), **Skills**, **Plugins**, **Memory**, **Tool schemas**, **Tool calls**, **Tool outputs**, separate **MCP schemas**, **MCP calls**, **MCP outputs**, **MCP instructions**, **Chat** (user and assistant messages), are common categories. **Reasoning**, **Summary**, and **Agents** appear when the source provides them.

BB’s context telemetry supplies the used token count and window size. When the provider reports matching categories, they are shown as reported. For Codex and Agentastic, a matching local log gives an estimated breakdown and the first-request composition. For Mistral Vibe, its local context breakdown supplies an estimate. When a matching breakdown is unavailable, the plugin can estimate categories from up to 300 recent BB thread events if total usage is known, or display their text shares as recent activity. Any tokens without a category are shown as unattributed.

The plugin reads BB telemetry and, where available, matching local logs. It returns counts and category labels. Local-log and event-based category counts are estimates.

Built by [Tural](https://github.com/ttm012) and Mistral.
