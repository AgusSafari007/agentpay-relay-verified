// Agent definitions and the runtime registration state
// (runtime/agents.json, produced by `npm run register`).
import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";
import { config } from "./config.js";

export interface AgentDefinition {
  slug: string;
  role: "payer" | "payee";
  name: string;
  description: string;
}

// The two HSK AgentPay Relay agents, carried over to Concordium:
// the Payer ("Research Agent") and the Payee ("DataVendor").
export const AGENT_DEFINITIONS: AgentDefinition[] = [
  {
    slug: "safari-research-agent",
    role: "payer",
    name: "Safari Research Agent",
    description:
      "Autonomous research agent (AgentPay Relay, HSK Chain Horizon Hackathon). " +
      "Buys pay-per-call data from other agents only after verifying their " +
      "Verified by Concordium badge and on-chain agentWallet, pays per call " +
      "with x402 sponsored transactions, and writes every action to a " +
      "hash-chained audit log anchored on Concordium testnet.",
  },
  {
    slug: "safari-datavendor-agent",
    role: "payee",
    name: "Safari DataVendor Agent",
    description:
      "Pay-per-call crypto market data vendor (AgentPay Relay, HSK Chain " +
      "Horizon Hackathon). Sells a market snapshot per call; delivers only " +
      "after a verified x402 settlement on Concordium testnet. Registered " +
      "in the CIS-8004 Agent Registry with a Verified by Concordium badge.",
  },
];

export interface RegisteredAgent {
  slug: string;
  role: "payer" | "payee";
  tokenId: string;
  tokenAddress: string | null;
  agentUri: string;
  cardHash: string;
  agentWallet: string;
  evmAddress: string | null;
  txHashes: Record<string, string>;
  registeredAt: string;
}

export function loadAgentsState(): Record<string, RegisteredAgent> {
  if (!fs.existsSync(config.agentsStatePath)) return {};
  return JSON.parse(fs.readFileSync(config.agentsStatePath, "utf8"));
}

export function saveAgentsState(state: Record<string, RegisteredAgent>): void {
  fs.mkdirSync(path.dirname(config.agentsStatePath), { recursive: true });
  fs.writeFileSync(config.agentsStatePath, JSON.stringify(state, null, 2) + "\n");
}

/** The payer agent's historical EVM identity: the HSK airdrop wallet.
 *  Read at runtime only; returns null when the file is absent. */
export function loadPayerEvmWallet(): ethers.Wallet | null {
  if (!fs.existsSync(config.evmSecretsPath)) return null;
  const raw = JSON.parse(fs.readFileSync(config.evmSecretsPath, "utf8"));
  if (!raw.private_key) return null;
  return new ethers.Wallet(raw.private_key);
}

/** The payee agent's EVM identity. In the HSK project the payee key was
 *  ephemeral (generated per demo run, never persisted), so for the
 *  Concordium edition a dedicated throwaway key is generated once and
 *  stored mode-600 OUTSIDE the public repo. It holds no funds and exists
 *  only so the payee's CIS-8 cross-chain binding has something to bind. */
export function ensurePayeeEvmWallet(): ethers.Wallet {
  if (fs.existsSync(config.payeeEvmSecretsPath)) {
    const raw = JSON.parse(fs.readFileSync(config.payeeEvmSecretsPath, "utf8"));
    return new ethers.Wallet(raw.private_key);
  }
  const random = ethers.Wallet.createRandom();
  const wallet = new ethers.Wallet(random.privateKey);
  fs.mkdirSync(path.dirname(config.payeeEvmSecretsPath), { recursive: true });
  fs.writeFileSync(
    config.payeeEvmSecretsPath,
    JSON.stringify({ address: wallet.address, private_key: wallet.privateKey }, null, 2) + "\n",
    { mode: 0o600 },
  );
  fs.chmodSync(config.payeeEvmSecretsPath, 0o600);
  return wallet;
}
