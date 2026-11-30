// CLI (no secrets needed): connect to the hosted Agent Registry MCP
// server, list its tools, and read the testnet registry deployment.
import { McpClient } from "./mcpClient.js";
import { config } from "./config.js";

const mcp = new McpClient(config.mcpUrl, { name: "probe" });
const init: any = await mcp.connect();
console.log(`server: ${init?.serverInfo?.name} ${init?.serverInfo?.version}`);
console.log(`tools (${mcp.tools.size}): ${[...mcp.tools.keys()].join(", ")}`);

const info: any = await mcp.callTool("contract_info", { network: config.network });
console.log(
  `testnet CIS-8004: <${info.cis8004_contract.index},${info.cis8004_contract.subindex}> ` +
    `CIS-8: <${info.cis8_contract.index},${info.cis8_contract.subindex}> explorer: ${info.explorer_base}`,
);
const status: any = await mcp.callTool("network_status", { network: config.network });
console.log(`testnet latest finalized block height: ${status.latest_block_height}`);
