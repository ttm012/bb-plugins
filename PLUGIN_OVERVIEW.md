Context Bar puts a context meter above the BB composer. The left side shows the percentage and tokens used, and the right side shows the model’s window size. The red mark is a visual guide at 50% of the window.

The bar’s colored segments show what fills the window. Labels run in the same order as the segments and stay on one line; categories that do not fit are clipped, and the expanded view lists all of them with exact token counts and percentages.

Categories: **Prompt** (system, developer, and mode instructions), **Skills**, **Plugins**, **Memory**, **MCP** (tool definitions, instructions, calls, and results), **Tools** (definitions and arguments), **Outputs** (ordinary tool results), **Chat** (user and assistant messages), and, when the source exposes them separately, **Reasoning**, **Summary**, and **Agents**.

BB’s context telemetry supplies the used token count and window size. When the provider reports matching categories, they are shown as reported. For Codex and Agentastic, a matching local log gives an estimated breakdown and the first-request composition. For Mistral Vibe, its local context breakdown supplies an estimate. For other providers, the meter estimates categories from up to 300 recent BB thread events. Categories without data are listed as unavailable in the expanded view, never as zero.

The plugin reads BB telemetry and, where available, matching local logs. It returns counts and category labels. Local-log and event-based category counts are estimates.
