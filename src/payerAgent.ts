// Payer Agent — "Safari Research Agent".
// Buys the DataVendor Agent's pay-per-call snapshot, but only after the
// badge gate passes. Flow (the HSK payer's guardrail discipline, with the
// HSP gateway replaced by Concordium primitives):
//   1. fetch the payee's payment terms
//   2. BADGE GATE: agent Active + badge valid + card hash matches +
//      on-chain agentWallet == terms.payTo (registry.ts state + MCP)
//   3. guardrails: price within cap, terms not expired
//   4. pay: x402 exact (sponsored) — or CCD transfer in fallback mode
//   5. receive the service; every step lands in the hash-chained audit log
import { config, payeeBaseUrl } from "./config.js";
import { McpClient, REGISTRY_READ_TOOLS } from "./mcpClient.js";
import { AuditLog } from "./audit.js";
import { verifyAgentBadge } from "./badgeGate.js";
import { getGrpcClient, loadTestnetAccount, transferCcd, explorerTxUrl } from "./concordiumClient.js";
import { loadAgentsState } from "./agents.js";
import { payResource } from "./x402.js";

const log = (...a: unknown[]) => console.log("[payer]", ...a);

export async function runPayerAgent({ payeeUrl = payeeBaseUrl } = {}) {
  const account = loadTestnetAccount();
  const client = getGrpcClient();
  const audit = new AuditLog(config.auditLogPath);

  const state = loadAgentsState();
  const payee = Object.values(state).find((a) => a.role === "payee");
  if (!payee) {
    throw new Error("Payee agent is not registered yet — run `npm run register` first.");
  }

  const mcp = new McpClient(config.mcpUrl, { name: "payer-agent" });
  await mcp.connect();
  mcp.requireTools(REGISTRY_READ_TOOLS);
  log(`connected to Agent Registry MCP — ${mcp.tools.size} tools`);

  // 1. Terms
  const termsRes = await fetch(`${payeeUrl}/service/terms`);
  if (!termsRes.ok) throw new Error(`payee terms HTTP ${termsRes.status}`);
  const terms: any = await termsRes.json();
  audit.append("terms_received", {
    service: terms.service?.id,
    priceMicroCcd: terms.priceMicroCcd,
    payTo: terms.payTo,
    agentTokenId: terms.agentTokenId,
  });
  log(`terms: ${terms.priceMicroCcd} microCCD -> ${terms.payTo} (agent token ${terms.agentTokenId})`);
  if (String(terms.agentTokenId) !== String(payee.tokenId)) {
    throw new Error(`Guardrail: terms agent token ${terms.agentTokenId} != registered payee token ${payee.tokenId}`);
  }
  if (new Date(terms.termsExpireAt).getTime() < Date.now()) {
    throw new Error("Guardrail: payment terms already expired");
  }
  if (BigInt(terms.priceMicroCcd) > config.maxPaymentMicroCcd) {
    throw new Error(`Guardrail: price ${terms.priceMicroCcd} exceeds cap ${config.maxPaymentMicroCcd}`);
  }

  // 2. Badge gate — no payment leaves before this passes.
  const gate = await verifyAgentBadge(mcp, {
    tokenId: payee.tokenId,
    expectedWallet: terms.payTo,
  });
  audit.append("badge_check_passed", {
    tokenId: gate.tokenId,
    tokenAddress: gate.tokenAddress,
    active: gate.active,
    agentWallet: gate.agentWallet,
    cardMatch: gate.cardMatch,
  });
  log(`badge gate PASSED: agent ${gate.tokenId} active, agentWallet ${gate.agentWallet}, card match ${gate.cardMatch}`);

  // 3+4. Pay and receive.
  if (config.paymentMode === "ccd-transfer") {
    const txHash = await transferCcd(client, account, terms.payTo, BigInt(terms.priceMicroCcd));
    audit.append("payment_settled", {
      mode: "ccd-transfer",
      txHash,
      amountMicroCcd: terms.priceMicroCcd,
      explorer: explorerTxUrl(txHash),
    });
    log(`paid via CCD transfer: ${txHash}`);
    const res = await fetch(`${payeeUrl}/data/snapshot`, {
      headers: { "x-payment-tx": txHash },
    });
    const delivery: any = await res.json();
    if (!res.ok || !delivery.delivered) {
      throw new Error(`Service delivery failed: ${JSON.stringify(delivery)}`);
    }
    audit.append("service_delivered", { service: delivery.service, proof: delivery.proof });
    log("service delivered:", JSON.stringify(delivery.data));
    return { gate, terms, payment: { mode: "ccd-transfer", txHash }, delivery };
  }

  const { response, requirements, settle } = await payResource({
    url: `${payeeUrl}/data/snapshot`,
    account,
    maxMicroCcd: config.maxPaymentMicroCcd,
    expectedPayTo: gate.agentWallet as string,
  });
  const delivery: any = await response.json();
  if (!delivery.delivered) {
    throw new Error(`Service delivery failed: ${JSON.stringify(delivery)}`);
  }
  audit.append("payment_settled", {
    mode: "x402",
    amountMicroCcd: requirements.amount,
    asset: requirements.asset,
    settle: (settle as Record<string, unknown>) ?? {},
  });
  audit.append("service_delivered", { service: delivery.service, proof: delivery.proof });
  log(`paid via x402: ${requirements.amount} ${requirements.asset}; service delivered`);
  return { gate, terms, payment: { mode: "x402", requirements, settle }, delivery };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runPayerAgent();
  console.log(JSON.stringify(result, null, 2));
}
