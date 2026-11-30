// Badge gate — the "trusted" core of the demo, evolved from the HSK
// AgentPay Relay payer guardrails. Before the payer releases any payment
// it MUST verify, via the Agent Registry MCP server:
//   1. the payee agent is Active in the CIS-8004 registry,
//   2. its Verified by Concordium badge checks out (check_badge),
//   3. the Agent Card served at agent_uri still hashes to the on-chain
//      metadata_hash (verify_agent_card),
//   4. the on-chain agentWallet equals the account the payment terms
//      demand payment to (no silent redirection).
// Any failure aborts the payment and is written to the audit log by the
// caller.
import type { McpClient } from "./mcpClient.js";
import { config } from "./config.js";

export class BadgeGateError extends Error {
  failures: string[];
  constructor(failures: string[]) {
    super(`Badge gate rejected the payee: ${failures.join("; ")}`);
    this.name = "BadgeGateError";
    this.failures = failures;
  }
}

export interface BadgeGateResult {
  tokenId: string;
  tokenAddress: string | null;
  active: boolean;
  agentWallet: string | null;
  cardMatch: boolean | null;
  badge: unknown;
}

function pickString(obj: any, keys: string[]): string | null {
  if (obj == null) return null;
  if (typeof obj === "string") return obj;
  for (const k of keys) {
    if (typeof obj[k] === "string" && obj[k]) return obj[k];
  }
  return null;
}

export async function verifyAgentBadge(
  mcp: McpClient,
  { tokenId, expectedWallet }: { tokenId: string; expectedWallet: string },
): Promise<BadgeGateResult> {
  const net = { network: config.network };
  const failures: string[] = [];

  const activeRes: any = await mcp.callTool("is_active", { token_id: tokenId, ...net });
  const active = activeRes?.active === true;
  if (!active) failures.push(`agent ${tokenId} is not Active (status: ${activeRes?.status ?? "unknown"})`);

  const info: any = await mcp.callTool("contract_info", net);
  const tokenAddress =
    pickString(
      await mcp.callTool("token_address", {
        contract_index: info.cis8004_contract.index,
        contract_subindex: info.cis8004_contract.subindex ?? 0,
        token_id: tokenId,
      }),
      ["token_address", "address", "tokenAddress"],
    ) ?? null;

  let badge: unknown = null;
  if (tokenAddress) {
    badge = await mcp.callTool("check_badge", { id: tokenAddress, ...net });
    // If the badge verdict carries explicit boolean verdict fields, any
    // false one fails the gate. (The full verdict is kept for the audit
    // log either way.)
    const b: any = badge;
    for (const field of ["valid", "verified", "ok", "is_valid", "badge_valid"]) {
      if (typeof b?.[field] === "boolean" && b[field] === false) {
        failures.push(`check_badge reports ${field}=false`);
      }
    }
    if (typeof b?.match === "boolean" && b.match === false) {
      failures.push("check_badge card hash mismatch");
    }
  } else {
    failures.push("could not resolve the agent's badge token address");
  }

  const cardRes: any = await mcp.callTool("verify_agent_card", {
    token_id: tokenId,
    fetch: true,
    ...net,
  });
  const cardMatch: boolean | null =
    typeof cardRes?.match === "boolean" ? cardRes.match : null;
  if (cardMatch === false) failures.push("Agent Card hash does not match the on-chain metadata_hash");

  const walletRes: any = await mcp.callTool("get_agent_wallet", {
    token_id: tokenId,
    ...net,
  });
  const agentWallet = pickString(walletRes, ["agent_wallet", "wallet", "address", "agentWallet"]);
  if (!agentWallet) {
    failures.push("agent has no agentWallet set on-chain");
  } else if (agentWallet !== expectedWallet) {
    failures.push(`on-chain agentWallet ${agentWallet} != payment recipient ${expectedWallet}`);
  }

  if (failures.length) throw new BadgeGateError(failures);
  return { tokenId, tokenAddress, active, agentWallet, cardMatch, badge };
}
