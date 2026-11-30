// CLI: anchor the audit log's current head on Concordium testnet as a
// RegisterData transaction, then record the anchor in the log itself.
import { AuditLog } from "./audit.js";
import { config } from "./config.js";
import { anchorData, explorerTxUrl, getGrpcClient, loadTestnetAccount } from "./concordiumClient.js";

const audit = new AuditLog(config.auditLogPath);
const verdict = audit.verify();
if (!verdict.ok) {
  console.error(`Audit chain is BROKEN at seq ${verdict.firstBadSeq} — refusing to anchor.`);
  process.exit(1);
}
const account = loadTestnetAccount();
const client = getGrpcClient();
const txHash = await anchorData(client, account, audit.anchorPayload());
audit.append("audit_anchor", { txHash, anchoredHead: audit.headHash(), explorer: explorerTxUrl(txHash) });
console.log(`anchored ${verdict.checked} events; head committed in tx ${txHash}`);
console.log(explorerTxUrl(txHash));
