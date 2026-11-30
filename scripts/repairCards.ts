// CLI: repair the hosted Agent Cards for already-registered agents.
//
// The first registration run saved the MCP build_agent_card *wrapper*
// object ({ network, agent_card_json, metadata_hash_hex, ... }) as the
// card file and pinned the wrapper's sha256 on-chain. The badge checker
// parses the hosted bytes as an Agent Card, so it found no badge. This
// script rebuilds each final card with the same tool call the registry
// flow uses, saves the *inner* card JSON (whose sha256 is the tool's
// metadata_hash_hex), re-pins that hash via setAgentURI, and updates
// runtime/agents.json + the audit log. No new tokens are minted.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { McpClient, REGISTRY_BUILD_TOOLS, REGISTRY_READ_TOOLS } from "../src/mcpClient.js";
import { config } from "../src/config.js";
import {
  getGrpcClient,
  loadTestnetAccount,
  submitBuilderPayload,
  explorerTxUrl,
  type BuilderPayload,
} from "../src/concordiumClient.js";
import { AuditLog } from "../src/audit.js";
import { AGENT_DEFINITIONS, loadAgentsState, saveAgentsState } from "../src/agents.js";
import { extractCardJson } from "../src/registry.js";

const sha256Hex = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");

const account = loadTestnetAccount();
const client = getGrpcClient();
const audit = new AuditLog(config.auditLogPath);
const mcp = new McpClient(config.mcpUrl, { name: "repair-cards" });
await mcp.connect();
mcp.requireTools([...REGISTRY_READ_TOOLS, ...REGISTRY_BUILD_TOOLS]);

const state = loadAgentsState();
const sender = account.addressString;

for (const def of AGENT_DEFINITIONS) {
  const reg = state[def.slug];
  if (!reg) {
    console.log(`[repair] ${def.slug}: not registered — skipped`);
    continue;
  }
  const agentUri = `${config.cardBaseUrl}/${def.slug}.json`;
  const built: any = await mcp.callTool("build_agent_card", {
    name: def.name,
    description: def.description,
    agent_uri: agentUri,
    owner_account: sender,
    agent_wallet: sender,
    token_id: reg.tokenId,
    network: config.network,
  });
  const { cardJson, toolHash } = extractCardJson(built);
  const hash = sha256Hex(cardJson);
  if (toolHash && toolHash !== hash) {
    throw new Error(`${def.slug}: tool hash ${toolHash} != sha256(card bytes) ${hash} — refusing to pin`);
  }
  const cardPath = path.join(config.cardsDir, `${def.slug}.json`);
  fs.mkdirSync(config.cardsDir, { recursive: true });
  fs.writeFileSync(cardPath, cardJson);
  console.log(`[repair] ${def.slug}: card rewritten (${cardJson.length} bytes), sha256 ${hash}`);
  if (hash === reg.cardHash) {
    console.log(`[repair] ${def.slug}: hash already pinned on-chain — no tx needed`);
    continue;
  }
  const payload = await mcp.callTool<BuilderPayload>("build_set_agent_uri", {
    token_id: reg.tokenId,
    agent_uri: agentUri,
    metadata_hash_hex: hash,
    sender,
    network: config.network,
  });
  const txHash = await submitBuilderPayload(client, account, payload);
  reg.txHashes.setAgentUriRepair = txHash;
  reg.cardHash = hash;
  saveAgentsState(state);
  audit.append("agent_card_repaired", {
    slug: def.slug,
    tokenId: reg.tokenId,
    cardHash: hash,
    txHash,
  });
  console.log(`[repair] ${def.slug}: re-pinned, setAgentURI tx ${txHash}`);
  console.log(`           ${explorerTxUrl(txHash)}`);
}
console.log("[repair] done.");
