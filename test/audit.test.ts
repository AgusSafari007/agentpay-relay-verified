import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AuditLog, GENESIS_HASH } from "../src/audit.js";

function tmpLog(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-test-"));
  return path.join(dir, "audit.jsonl");
}

test("empty log has genesis head and verifies", () => {
  const log = new AuditLog(tmpLog());
  assert.equal(log.headHash(), GENESIS_HASH);
  assert.deepEqual(log.verify(), { ok: true, checked: 0, firstBadSeq: null });
});

test("append builds a verifiable hash chain", () => {
  const file = tmpLog();
  const log = new AuditLog(file);
  const e0 = log.append("badge_check", { agent: "payee", valid: true });
  const e1 = log.append("payment", { amountMicroCcd: "100000", txHash: "abc" });
  assert.equal(e0.seq, 0);
  assert.equal(e0.prevHash, GENESIS_HASH);
  assert.equal(e1.prevHash, e0.hash);
  assert.notEqual(e0.hash, e1.hash);
  assert.equal(log.verify().ok, true);
});

test("chain survives a reload from disk", () => {
  const file = tmpLog();
  const log = new AuditLog(file);
  log.append("registration", { tokenId: "7" });
  log.append("delivery", { service: "market-snapshot" });
  const reloaded = new AuditLog(file);
  assert.equal(reloaded.length, 2);
  assert.equal(reloaded.headHash(), log.headHash());
  assert.equal(reloaded.verify().ok, true);
});

test("tampering with a stored event is detected", () => {
  const file = tmpLog();
  const log = new AuditLog(file);
  log.append("payment", { amountMicroCcd: "100000" });
  log.append("delivery", { ok: true });
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  const tampered = JSON.parse(lines[0]);
  tampered.data.amountMicroCcd = "1";
  lines[0] = JSON.stringify(tampered);
  fs.writeFileSync(file, lines.join("\n") + "\n");
  const reloaded = new AuditLog(file);
  const verdict = reloaded.verify();
  assert.equal(verdict.ok, false);
  assert.equal(verdict.firstBadSeq, 0);
});

test("anchor payload commits to head and length", () => {
  const log = new AuditLog(tmpLog());
  log.append("registration", { tokenId: "1" });
  const payload = JSON.parse(new TextDecoder().decode(log.anchorPayload()));
  assert.equal(payload.head, log.headHash());
  assert.equal(payload.events, 1);
});
