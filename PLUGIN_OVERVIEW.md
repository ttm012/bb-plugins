Context Bar helps you see whether the current BB conversation has room for a large prompt or more files. The meter above the composer shows the percentage and tokens used on the left and the model window size on the right. The thin mark at 50% is a visual guide. The provider controls compaction.

Colored stripes show what fills the window. Categories too small for a stripe share an occupied section. Gray stripes show free space. Hover or focus a label, or tap it on mobile, to highlight its segment and see its count. Open the number prefixed with + to see the categories hidden from the compact legend.

**Prompt** (system, developer, and mode instructions), **Skills**, **Plugins**, **Memory**, **Tool schemas**, **Tool calls**, **Tool outputs**, separate **MCP schemas**, **MCP calls**, **MCP outputs**, **MCP instructions**, **Chat** (user and assistant messages), are common categories. **Reasoning**, **Summary**, and **Agents** appear when the source provides them.

BB’s context telemetry supplies the used token count and window size. When the provider reports matching categories, they are shown as reported. For Codex and Agentastic, a matching local log gives an estimated breakdown and the first-request composition. For Mistral Vibe, its local context breakdown supplies an estimate. Without a matching breakdown, details show the relative text volume of up to 300 recent BB thread events as a separate activity view. Any tokens without a category are shown as unattributed.

The plugin reads BB telemetry and, where available, matching local logs. It returns counts and category labels. Local-log and event-based category counts are estimates.
