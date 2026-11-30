// Runtime configuration for AgentPay Relay: Verified Edition.
// All values come from environment variables; see .env.example.
// TESTNET ONLY: every chain-facing default in this file points at the
// Concordium testnet, and the code refuses mainnet-shaped configuration.
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const concordiumDir = path.join(os.homedir(), "workspace", "hackathons", "concordium");

export const config = {
  network: "testnet" as const,
  // Hosted Agent Registry MCP server (no private keys held server-side;
  // its builder tools return sign-ready payloads).
  mcpUrl:
    process.env.AGENT_REGISTRY_MCP_URL ||
    "https://agent-registry-mcp.concordium.com/mcp",
  grpcHost: process.env.CCD_GRPC_HOST || "grpc.testnet.concordium.com",
  grpcPort: Number(process.env.CCD_GRPC_PORT || 20000),
  explorerBase: "https://testnet.ccdscan.io",
  // Testnet account secrets live OUTSIDE this (public) repo, mode 600.
  // Expected JSON: { "accountAddress": "<base58>", "signKey": "<ed25519 seed hex>" }
  secretsPath:
    process.env.CCD_SECRETS_PATH ||
    path.join(concordiumDir, "secrets", "testnet-account.json"),
  identitySecretsPath: path.join(concordiumDir, "secrets", "identity-secrets.json"),
  identityRequestPath: path.join(concordiumDir, "secrets", "identity-request.json"),
  payeeEvmSecretsPath: path.join(concordiumDir, "secrets", "payee-evm.json"),
  // HSK airdrop wallet (testnet EVM). Read at runtime only, never logged.
  // Used exclusively to sign the CIS-8 canonical-bytes proof that binds the
  // payer agent's historical EVM address to its Concordium account.
  evmSecretsPath:
    process.env.EVM_SECRETS_PATH ||
    path.join(os.homedir(), "workspace", "airdrop-wallet", "secrets.json"),
  // Where the Agent Cards will be publicly hosted (hash-pinned on-chain,
  // so the hosted bytes must match cards/<slug>.json exactly).
  cardBaseUrl:
    process.env.AGENT_CARD_BASE_URL ||
    "https://raw.githubusercontent.com/AgusSafari007/agentpay-relay-verified/main/cards",
  payeePort: Number(process.env.PAYEE_PORT || 8793),
  // "x402" | "ccd-transfer" (fallback from the hackathon brief)
  paymentMode: (process.env.PAYMENT_MODE || "x402").toLowerCase(),
  priceMicroCcd: BigInt(process.env.PRICE_MICRO_CCD || "100000"), // 0.1 CCD per call
  maxPaymentMicroCcd: BigInt(process.env.PAYER_MAX_MICRO_CCD || "1000000"), // 1 CCD cap
  projectRoot,
  cardsDir: path.join(projectRoot, "cards"),
  runtimeDir: path.join(projectRoot, "runtime"),
  agentsStatePath: path.join(projectRoot, "runtime", "agents.json"),
  auditLogPath: path.join(projectRoot, "runtime", "audit-log.jsonl"),
};

export const payeeBaseUrl = `http://127.0.0.1:${config.payeePort}`;
