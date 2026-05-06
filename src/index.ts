/**
 * math-mcp — stdio MCP server. Spawned by Claude (Code, Desktop, or
 * Cowork) via the plugin manifest. Exposes 14 named tools for math,
 * Excel-compatible finance, statistics, and unit conversion.
 *
 * Anything sent to stdout is interpreted by the MCP client as protocol;
 * all human-readable logs MUST go to stderr.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerCalculateTool } from "./tools/calculate.js";
import { registerDiscoverTool } from "./tools/discover.js";
import { registerFinanceTools } from "./tools/finance.js";
import { registerStatisticsTools } from "./tools/statistics.js";
import { registerUnitsTool } from "./tools/units.js";

async function main(): Promise<void> {
  const server = new McpServer({
    name: "math-mcp",
    version: "0.1.0",
  });

  registerCalculateTool(server);
  registerDiscoverTool(server);
  registerFinanceTools(server);
  registerStatisticsTools(server);
  registerUnitsTool(server);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[math-mcp] connected via stdio (15 tools)");
}

main().catch((err) => {
  console.error("[math-mcp] fatal:", err);
  process.exit(1);
});
