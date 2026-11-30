// Payee Agent — "Safari DataVendor Agent".
// Sells a pay-per-call market snapshot. The paid resource is protected by
// an x402 challenge (PAYMENT_MODE=x402, sponsored settlement through the
// in-process facilitator) or, in the brief's fallback mode
// (PAYMENT_MODE=ccd-transfer), by proof of a finalized CCD transfer.
// Ported from the HSK AgentPay Relay payee; the HSP gateway checks are
// replaced by Concordium-native settlement verification.
import http from "node:http";
import { CcdAmount, TransactionHash } from "@concordium/web-sdk";
import { config } from "./config.js";
import { loadAgentsState } from "./agents.js";
import { getGrpcClient, loadTestnetAccount } from "./concordiumClient.js";
import {
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  buildRequirements,
  decodePaymentPayload,
  encodePaymentRequired,
  encodePaymentResponse,
  paymentRequiredBody,
  settleWithFacilitator,
} from "./x402.js";

export const SERVICE = {
  id: "market-snapshot",
  name: "Crypto Market Snapshot (per call)",
  merchantName: "Safari DataVendor Agent",
};

function snapshotPayload(proof: Record<string, unknown>) {
  return {
    delivered: true,
    service: SERVICE.id,
    proof,
    data: {
      pair: "CCD/USD + HSK/USDT (demo)",
      snapshot_at: new Date().toISOString(),
      note: "Demo payload from the DataVendor Agent, released only after a verified Concordium testnet settlement (AgentPay Relay: Verified Edition).",
    },
  };
}

/** Fallback-mode proof check: the payer's CCD transfer must be committed/
 *  finalized, pay at least the price, and pay the payee's agentWallet. */
async function verifyCcdTransfer(txHashHex: string, payTo: string): Promise<Record<string, unknown>> {
  const client = getGrpcClient();
  const status: any = await client.getBlockItemStatus(TransactionHash.fromHexString(txHashHex));
  const outcome = status?.outcome ?? status;
  const summary = outcome?.summary ?? outcome;
  // web-sdk v12 summary shape for a plain transfer:
  //   { type: "accountTransaction", transactionType: "transfer",
  //     transfer: { tag: "Transferred", amount: "<microCCD>", to: "<base58>" } }
  if (
    !summary ||
    summary.type !== "accountTransaction" ||
    (summary.transactionType !== "transfer" && summary.transactionType !== "transferWithMemo") ||
    summary.rejectReason
  ) {
    throw new Error(`Transaction ${txHashHex} is not a successful account transfer`);
  }
  const to = summary.transfer?.to?.toString?.() ?? String(summary.transfer?.to ?? "");
  // transfer.amount is a CcdAmount object in web-sdk v12 — convert via the
  // SDK (its toString is a CCD decimal, not microCCD).
  const rawAmount = summary.transfer?.amount;
  const amount =
    rawAmount == null
      ? 0n
      : typeof rawAmount === "object"
        ? BigInt(CcdAmount.toMicroCcd(rawAmount).toString())
        : BigInt(rawAmount);
  if (to !== payTo) throw new Error(`Transfer recipient ${to} != agentWallet ${payTo}`);
  if (amount < config.priceMicroCcd) {
    throw new Error(`Transfer amount ${amount} < price ${config.priceMicroCcd} microCCD`);
  }
  return { mode: "ccd-transfer", txHash: txHashHex, amountMicroCcd: amount.toString() };
}

export async function startPayeeAgent(port = config.payeePort) {
  const account = loadTestnetAccount();
  const state = loadAgentsState();
  const payee = Object.values(state).find((a) => a.role === "payee");
  const payTo = payee?.agentWallet ?? account.addressString;

  const server = http.createServer(async (req, res) => {
    const send = (code: number, obj: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(obj));
    };
    try {
      const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      if (req.method === "GET" && url.pathname === "/service/terms") {
        send(200, {
          service: SERVICE,
          priceMicroCcd: config.priceMicroCcd.toString(),
          asset: "CCD",
          network: "concordium:testnet",
          payTo,
          agentTokenId: payee?.tokenId ?? null,
          badgeTokenAddress: payee?.tokenAddress ?? null,
          paymentMode: config.paymentMode,
          termsExpireAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      } else if (req.method === "GET" && url.pathname === "/data/snapshot") {
        if (config.paymentMode === "ccd-transfer") {
          const txHash = req.headers["x-payment-tx"];
          if (typeof txHash !== "string" || !txHash) {
            return send(402, {
              error: "payment required",
              priceMicroCcd: config.priceMicroCcd.toString(),
              asset: "CCD",
              payTo,
              instructions:
                "Transfer the price in CCD to payTo on Concordium testnet, then retry with header x-payment-tx: <tx hash>.",
            });
          }
          const proof = await verifyCcdTransfer(txHash, payTo);
          return send(200, snapshotPayload(proof));
        }
        // x402 mode
        const requirements = await buildRequirements({
          payTo,
          amountMicroCcd: config.priceMicroCcd,
          feePayer: account.addressString,
        });
        const sigHeader = req.headers[PAYMENT_SIGNATURE_HEADER];
        if (typeof sigHeader !== "string" || !sigHeader) {
          const body = paymentRequiredBody(
            requirements,
            `http://127.0.0.1:${port}/data/snapshot`,
            SERVICE.name,
          );
          return send(402, body, {
            [PAYMENT_REQUIRED_HEADER]: encodePaymentRequired(body),
          });
        }
        const payload = decodePaymentPayload(sigHeader);
        const settle = await settleWithFacilitator({
          payload,
          requirements,
          sponsor: account,
        });
        return send(
          200,
          snapshotPayload({ mode: "x402", settle }),
          { [PAYMENT_RESPONSE_HEADER]: encodePaymentResponse(settle) },
        );
      } else if (req.method === "GET" && url.pathname === "/health") {
        send(200, { status: "ok", payTo, agentTokenId: payee?.tokenId ?? null });
      } else {
        send(404, { error: "not found" });
      }
    } catch (err: any) {
      send(500, { error: err.message });
    }
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { server, payTo };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { payTo } = await startPayeeAgent();
  console.log(
    `payee agent listening on http://127.0.0.1:${config.payeePort} (payTo ${payTo}, mode ${config.paymentMode})`,
  );
}
