// CLI: register both agents in the CIS-8004 Agent Registry (idempotent —
// agents already present in runtime/agents.json are skipped).
// Requires the testnet account secrets; see STATUS.md.
import { McpClient, REGISTRY_BUILD_TOOLS, REGISTRY_READ_TOOLS } from "./mcpClient.js";
import { config } from "./config.js";
import { getGrpcClient, loadTestnetAccount, explorerTxUrl } from "./concordiumClient.js";
import { AuditLog } from "./audit.js";
import {
  AGENT_DEFINITIONS,
  ensurePayeeEvmWallet,
  loadAgentsState,
  loadPayerEvmWallet,
  saveAgentsState,
} from "./agents.js";
import { registerAgent } from "./registry.js";

const account = loadTestnetAccount();
const client = getGrpcClient();
const audit = new AuditLog(config.auditLogPath);

const mcp = new McpClient(config.mcpUrl, { name: "register-agents" });
await mcp.connect();
mcp.requireTools([...REGISTRY_READ_TOOLS, ...REGISTRY_BUILD_TOOLS]);
console.log(`[register] MCP connected — ${mcp.tools.size} tools; account ${account.addressString}`);

const state = loadAgentsState();
for (const def of AGENT_DEFINITIONS) {
  if (state[def.slug]) {
    console.log(`[register] ${def.slug}: already registered (token ${state[def.slug].tokenId}) — skipped`);
    continue;
  }
  const evmWallet = def.role === "payer" ? loadPayerEvmWallet() : ensurePayeeEvmWallet();
  if (def.role === "payer" && !evmWallet) {
    console.log("[register] note: payer EVM secrets not found — registering without the CIS-8 binding");
  }
  const registered = await registerAgent(mcp, client, account, def, { evmWallet });
  state[def.slug] = registered;
  saveAgentsState(state);
  audit.append("agent_registered", {
    slug: registered.slug,
    tokenId: registered.tokenId,
    tokenAddress: registered.tokenAddress,
    agentWallet: registered.agentWallet,
    cardHash: registered.cardHash,
    evmAddress: registered.evmAddress,
    txHashes: registered.txHashes,
  });
  console.log(`[register] ${def.slug}: token ${registered.tokenId}, badge ${registered.tokenAddress}`);
  for (const [step, hash] of Object.entries(registered.txHashes)) {
    console.log(`           ${step}: ${explorerTxUrl(hash)}`);
  }
}
console.log("[register] done. State:", config.agentsStatePath);
