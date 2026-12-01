import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { hexToBytes } from "./attestation.js";
import type { SignedBreachAttestation } from "./types.js";

/**
 * Encodes a SignedBreachAttestation into a Soroban `ScVal` map with
 * alphabetically sorted keys matching `contracts/sla-vault/src/types.rs::BreachAttestation`.
 */
export function attestationToScVal(att: SignedBreachAttestation): xdr.ScVal {
  const sigBytes = hexToBytes(att.signature);
  if (sigBytes.length !== 64) {
    throw new Error(`Expected 64-byte signature, got ${sigBytes.length}`);
  }

  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("attested_at"),
      val: nativeToScVal(BigInt(att.attestedAt), { type: "u64" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("breach_units"),
      val: nativeToScVal(att.breachUnits, { type: "u32" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("nonce"),
      val: nativeToScVal(BigInt(att.nonce), { type: "u64" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("observed_value"),
      val: nativeToScVal(BigInt(att.observedValue), { type: "i64" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signature"),
      val: xdr.ScVal.scvBytes(
        sigBytes as unknown as Parameters<typeof xdr.ScVal.scvBytes>[0],
      ),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("sla_id"),
      val: nativeToScVal(BigInt(att.slaId), { type: "u64" }),
    }),
  ]);
}

export async function buildSubmitBreachTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  submitter: string;
  attestation: SignedBreachAttestation;
}): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.submitter);
  const contract = new Contract(params.vaultContractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      contract.call("submit_breach_attestation", attestationToScVal(params.attestation)),
    )
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
}

export async function buildCreateSlaTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  provider: string;
  client: string;
  oraclePubkeyHex: string;
  metricTypeIndex: number;
  thresholdBps: number;
  rebateBpsPerUnit: number;
  collateral: string | bigint;
  startTime: number;
  endTime: number;
}): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.provider);
  const contract = new Contract(params.vaultContractId);
  const pubBytes = hexToBytes(params.oraclePubkeyHex);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "create_sla",
        new Address(params.provider).toScVal(),
        new Address(params.client).toScVal(),
        xdr.ScVal.scvBytes(
          pubBytes as unknown as Parameters<typeof xdr.ScVal.scvBytes>[0],
        ),
        xdr.ScVal.scvU32(params.metricTypeIndex),
        nativeToScVal(params.thresholdBps, { type: "u32" }),
        nativeToScVal(params.rebateBpsPerUnit, { type: "u32" }),
        nativeToScVal(BigInt(params.collateral), { type: "i128" }),
        nativeToScVal(BigInt(params.startTime), { type: "u64" }),
        nativeToScVal(BigInt(params.endTime), { type: "u64" }),
      ),
    )
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
}

export async function submitSignedTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  signedXdr: string;
  maxPolls?: number;
}): Promise<{ hash: string; status: string; ledger?: number }> {
  const server = new rpc.Server(params.rpcUrl);
  const tx = TransactionBuilder.fromXDR(params.signedXdr, params.networkPassphrase);
  const sendRes = await server.sendTransaction(tx);
  if (sendRes.status === "ERROR") {
    throw new Error(`Soroban sendTransaction failed: ${JSON.stringify(sendRes.errorResult)}`);
  }

  const maxPolls = params.maxPolls ?? 20;
  for (let i = 0; i < maxPolls; i++) {
    const res = await server.getTransaction(sendRes.hash);
    if (res.status === "SUCCESS") {
      return { hash: sendRes.hash, status: res.status, ledger: res.ledger };
    }
    if (res.status === "FAILED") {
      throw new Error(`Transaction ${sendRes.hash} failed on-chain`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  return { hash: sendRes.hash, status: "PENDING" };
}
