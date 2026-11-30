// End-to-end demo orchestrator (mirrors the HSK demo's transcript style):
//   payee up -> payer: terms -> badge gate -> payment -> settlement -> delivery
// Requires: testnet account secrets + both agents registered
// (`npm run register`). Fails fast with a pointer to STATUS.md otherwise.
import { config } from "./config.js";
import { SecretsMissingError, explorerAccountUrl } from "./concordiumClient.js";
import { AuditLog } from "./audit.js";
import { startPayeeAgent } from "./payeeAgent.js";
import { runPayerAgent } from "./payerAgent.js";

console.log("=".repeat(72));
console.log("AgentPay Relay: Verified Edition — Concordium Trusted Agents Hackathon");
console.log(`network: Concordium TESTNET | payment mode: ${config.paymentMode.toUpperCase()}`);
console.log("=".repeat(72));

try {
  const { server: payeeServer, payTo } = await startPayeeAgent();
  console.log(`[demo] payee agent up on 127.0.0.1:${config.payeePort} (payTo ${payTo})`);
  try {
    const result = await runPayerAgent();
    const audit = new AuditLog(config.auditLogPath);
    const verdict = audit.verify();
    console.log("-".repeat(72));
    console.log("DEMO RESULT");
    console.log(`  badge gate     : PASSED (agent token ${result.gate.tokenId}, card match ${result.gate.cardMatch})`);
    console.log(`  agentWallet    : ${result.gate.agentWallet}`);
    console.log(`  payment mode   : ${result.payment.mode}`);
    const p: any = result.payment;
    if (p.mode === "ccd-transfer") {
      console.log(`  payment tx     : ${p.txHash}`);
    } else {
      console.log(`  amount         : ${p.requirements.amount} ${p.requirements.asset} (micro units)`);
      console.log(`  settle         : ${JSON.stringify(p.settle)}`);
    }
    console.log(`  service output : ${JSON.stringify(result.delivery.data)}`);
    console.log(`  audit log      : ${audit.length} events, chain valid: ${verdict.ok}, head ${audit.headHash().slice(0, 16)}…`);
    console.log(`  account        : ${explorerAccountUrl(result.gate.agentWallet as string)}`);
    console.log("-".repeat(72));
    console.log("FLOW COMPLETE: terms -> badge verified -> payment settled -> service delivered -> audit logged");
  } finally {
    payeeServer.close();
  }
} catch (err: any) {
  console.error(`[demo] FAILED: ${err.message}`);
  if (err instanceof SecretsMissingError) {
    console.error("[demo] See STATUS.md for the one remaining manual step (wallet setup).");
  }
  process.exitCode = 1;
}
