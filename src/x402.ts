// x402 "exact" scheme payments on Concordium testnet (@x402/concordium).
//
// Client side: the payer answers an HTTP 402 challenge by building a
// signed payment payload with ExactConcordiumScheme. The transaction is
// a sponsored V1 transaction: the facilitator (fee payer) co-signs and
// submits it, so the payer only needs the asset it pays (CCD), not extra
// CCD for fees — Concordium sponsored transactions.
//
// Server/facilitator side: for this demo the facilitator runs in-process
// in the payee agent, sponsored by the project testnet account. In
// production this role belongs to a standalone facilitator service; the
// wire protocol is identical.
import { ExactConcordiumScheme as ClientScheme } from "@x402/concordium/exact/client";
import { ExactConcordiumScheme as ServerScheme } from "@x402/concordium/exact/server";
import { ExactConcordiumScheme as FacilitatorScheme } from "@x402/concordium/exact/facilitator";
import {
  CONCORDIUM_TESTNET_CAIP2,
  toConcordiumFacilitatorSigner,
} from "@x402/concordium";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { config } from "./config.js";
import type { TestnetAccount } from "./concordiumClient.js";

export const X402_NETWORK = CONCORDIUM_TESTNET_CAIP2;
export const PAYMENT_REQUIRED_HEADER = "payment-required";
export const PAYMENT_SIGNATURE_HEADER = "payment-signature";
export const PAYMENT_RESPONSE_HEADER = "payment-response";

const b64encode = (obj: unknown) =>
  Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
const b64decode = (s: string) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));

export interface PaymentRequired {
  x402Version: number;
  accepts: PaymentRequirements[];
  resource?: { url: string; description?: string; mimeType?: string };
  error?: string;
}

export function clientSchemeFor(account: TestnetAccount): ClientScheme {
  return new ClientScheme(
    { accountAddress: account.address, signer: account.signer },
    { grpcUrl: `${config.grpcHost}:${config.grpcPort}`, useTls: true },
  );
}

export function decodePaymentRequired(
  headerValue: string | null,
  bodyText: string,
): PaymentRequired | null {
  if (headerValue) {
    try {
      return b64decode(headerValue) as PaymentRequired;
    } catch {
      /* fall through to body */
    }
  }
  try {
    const body = JSON.parse(bodyText);
    if (Array.isArray(body?.accepts)) return body as PaymentRequired;
  } catch {
    /* not JSON */
  }
  return null;
}

export interface PayResult {
  response: Response;
  requirements: PaymentRequirements;
  settle: unknown;
}

/** Full client flow: GET -> 402 -> guardrails -> sign -> retry -> 200. */
export async function payResource({
  url,
  account,
  maxMicroCcd,
  expectedPayTo,
}: {
  url: string;
  account: TestnetAccount;
  maxMicroCcd: bigint;
  expectedPayTo: string;
}): Promise<PayResult> {
  const first = await fetch(url);
  if (first.status !== 402) {
    throw new Error(`Expected HTTP 402 from ${url}, got ${first.status}`);
  }
  const required = decodePaymentRequired(
    first.headers.get(PAYMENT_REQUIRED_HEADER),
    await first.text(),
  );
  if (!required) throw new Error("402 response carried no decodable payment requirements");

  const requirements = required.accepts.find(
    (a) => a.network === X402_NETWORK && a.scheme === "exact",
  );
  if (!requirements) {
    throw new Error(
      `No exact-scheme requirement for ${X402_NETWORK}; offered: ${required.accepts.map((a) => `${a.scheme}/${a.network}`).join(", ")}`,
    );
  }
  // Guardrails (carried over from the HSK payer, extended by the badge gate
  // which runs before this function is ever called).
  if (BigInt(requirements.amount) > maxMicroCcd) {
    throw new Error(
      `Guardrail: price ${requirements.amount} microCCD exceeds cap ${maxMicroCcd}`,
    );
  }
  if (requirements.payTo !== expectedPayTo) {
    throw new Error(
      `Guardrail: payTo ${requirements.payTo} != badge-verified agentWallet ${expectedPayTo}`,
    );
  }

  const scheme = clientSchemeFor(account);
  const partial = await scheme.createPaymentPayload(2, requirements);
  const payload = {
    x402Version: 2,
    accepted: requirements,
    payload: partial.payload,
    resource: required.resource,
    extensions: {},
  } as unknown as PaymentPayload;

  const second = await fetch(url, {
    headers: { [PAYMENT_SIGNATURE_HEADER]: b64encode(payload) },
  });
  if (!second.ok) {
    throw new Error(
      `Paid request failed: HTTP ${second.status} — ${(await second.text()).slice(0, 300)}`,
    );
  }
  const settleHeader = second.headers.get(PAYMENT_RESPONSE_HEADER);
  return {
    response: second,
    requirements,
    settle: settleHeader ? b64decode(settleHeader) : null,
  };
}

// ---------------------------------------------------------------------------
// Server / facilitator helpers (used by the payee agent)
// ---------------------------------------------------------------------------

export async function buildRequirements({
  payTo,
  amountMicroCcd,
  feePayer,
}: {
  payTo: string;
  amountMicroCcd: bigint;
  feePayer: string;
}): Promise<PaymentRequirements> {
  const server = new ServerScheme();
  const assetAmount = await server.parsePrice(
    { amount: amountMicroCcd.toString(), asset: "CCD" },
    X402_NETWORK,
  );
  let requirements: PaymentRequirements = {
    scheme: "exact",
    network: X402_NETWORK,
    asset: assetAmount.asset,
    amount: assetAmount.amount,
    payTo,
    maxTimeoutSeconds: 300,
    extra: { ...(assetAmount.extra ?? {}) },
  };
  requirements = await server.enhancePaymentRequirements(
    requirements,
    { x402Version: 2, scheme: "exact", network: X402_NETWORK, extra: { feePayer } },
    [],
  );
  return requirements;
}

export function paymentRequiredBody(
  requirements: PaymentRequirements,
  resourceUrl: string,
  description: string,
): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url: resourceUrl, description, mimeType: "application/json" },
    accepts: [requirements],
  };
}

export function encodePaymentRequired(pr: PaymentRequired): string {
  return b64encode(pr);
}

export function decodePaymentPayload(headerValue: string): PaymentPayload {
  return b64decode(headerValue) as PaymentPayload;
}

export function encodePaymentResponse(settle: unknown): string {
  return b64encode(settle);
}

/** Verify + settle a payment payload through the exact-scheme facilitator.
 *  The sponsor (fee payer) is the project testnet account for this demo. */
export async function settleWithFacilitator({
  payload,
  requirements,
  sponsor,
}: {
  payload: PaymentPayload;
  requirements: PaymentRequirements;
  sponsor: TestnetAccount;
}): Promise<unknown> {
  const signer = toConcordiumFacilitatorSigner(sponsor.addressString, sponsor.signer, {
    host: config.grpcHost,
    port: config.grpcPort,
    useTls: true,
    network: X402_NETWORK,
  });
  const facilitator = new FacilitatorScheme({ signer });
  const verify = await facilitator.verify(payload, requirements);
  if (!verify.isValid) {
    throw new Error(`Facilitator rejected the payment: ${verify.invalidReason ?? "unknown reason"}`);
  }
  return facilitator.settle(payload, requirements);
}
