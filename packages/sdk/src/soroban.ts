import {
  Address,
  Contract,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { hexToBytes } from "./attestation.js";
import type {
  MetricTypeName,
  OnChainConfig,
  OnChainOracle,
  OnChainSla,
  OracleSignatureEntry,
  QuorumBreachAttestation,
  SignedBreachAttestation,
  SlaStatusName,
} from "./types.js";

const READ_SOURCE_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export function isValidStellarAddress(address: string): boolean {
  return StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address);
}

/**
 * Encodes a SignedBreachAttestation or QuorumBreachAttestation into a Soroban `ScVal` map
 * with alphabetically sorted keys matching `contracts/sla-vault/src/types.rs::BreachAttestation`.
 */
export function attestationToScVal(
  att: SignedBreachAttestation | QuorumBreachAttestation,
  fallbackOracleId?: bigint | number,
): xdr.ScVal {
  const entries: OracleSignatureEntry[] =
    "oracleSignatures" in att
      ? att.oracleSignatures
      : [
          {
            oracleId: fallbackOracleId ?? 1n,
            signature: att.signature,
          },
        ];

  const sigVec = entries.map((entry) => {
    const sigBytes = hexToBytes(entry.signature);
    if (sigBytes.length !== 64) {
      throw new Error(`Expected 64-byte signature, got ${sigBytes.length}`);
    }
    return xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("oracle_id"),
        val: nativeToScVal(BigInt(entry.oracleId), { type: "u64" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("signature"),
        val: xdr.ScVal.scvBytes(
          sigBytes as unknown as Parameters<typeof xdr.ScVal.scvBytes>[0],
        ),
      }),
    ]);
  });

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
      key: xdr.ScVal.scvSymbol("oracle_signatures"),
      val: xdr.ScVal.scvVec(sigVec),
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
  attestation: SignedBreachAttestation | QuorumBreachAttestation;
  fallbackOracleId?: bigint | number;
}): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.submitter);
  const contract = new Contract(params.vaultContractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "submit_breach_attestation",
        attestationToScVal(params.attestation, params.fallbackOracleId),
      ),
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
  oracleIds: Array<bigint | number>;
  quorum?: number;
  metricTypeIndex: number;
  thresholdBps: number;
  rebateBpsPerUnit: number;
  collateral: string | bigint;
  disputeWindowSecs?: number;
  startTime: number;
  endTime: number;
}): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.provider);
  const contract = new Contract(params.vaultContractId);
  const oracleVec = xdr.ScVal.scvVec(
    params.oracleIds.map((id) => nativeToScVal(BigInt(id), { type: "u64" })),
  );

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "create_sla",
        new Address(params.provider).toScVal(),
        new Address(params.client).toScVal(),
        oracleVec,
        nativeToScVal(params.quorum ?? 1, { type: "u32" }),
        xdr.ScVal.scvU32(params.metricTypeIndex),
        nativeToScVal(params.thresholdBps, { type: "u32" }),
        nativeToScVal(params.rebateBpsPerUnit, { type: "u32" }),
        nativeToScVal(BigInt(params.collateral), { type: "i128" }),
        nativeToScVal(BigInt(params.disputeWindowSecs ?? 0), { type: "u64" }),
        nativeToScVal(BigInt(params.startTime), { type: "u64" }),
        nativeToScVal(BigInt(params.endTime), { type: "u64" }),
      ),
    )
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
}

async function buildPreparedContractTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
  sourceAccount: string;
  method: string;
  args: xdr.ScVal[];
}): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.sourceAccount);
  const contract = new Contract(params.contractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(contract.call(params.method, ...params.args))
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
}

export function buildTopUpCollateralTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  provider: string;
  slaId: bigint | number;
  amount: string | bigint;
}): Promise<{ xdr: string }> {
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    sourceAccount: params.provider,
    method: "top_up_collateral",
    args: [
      nativeToScVal(BigInt(params.slaId), { type: "u64" }),
      nativeToScVal(BigInt(params.amount), { type: "i128" }),
    ],
  });
}

export function buildReleaseCollateralTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  provider: string;
  slaId: bigint | number;
}): Promise<{ xdr: string }> {
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    sourceAccount: params.provider,
    method: "release_collateral",
    args: [nativeToScVal(BigInt(params.slaId), { type: "u64" })],
  });
}

export function buildCancelSlaTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  provider: string;
  slaId: bigint | number;
}): Promise<{ xdr: string }> {
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    sourceAccount: params.provider,
    method: "cancel_sla",
    args: [nativeToScVal(BigInt(params.slaId), { type: "u64" })],
  });
}

export function buildFinalizeRebateTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  submitter: string;
  rebateId: bigint | number;
}): Promise<{ xdr: string }> {
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    sourceAccount: params.submitter,
    method: "finalize_rebate",
    args: [nativeToScVal(BigInt(params.rebateId), { type: "u64" })],
  });
}

export function buildChallengeRebateTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  provider: string;
  rebateId: bigint | number;
  reasonHashHex: string;
}): Promise<{ xdr: string }> {
  const hashBytes = hexToBytes(params.reasonHashHex);
  if (hashBytes.length !== 32) {
    throw new Error(`Expected 32-byte reasonHash, got ${hashBytes.length}`);
  }
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    sourceAccount: params.provider,
    method: "challenge_rebate",
    args: [
      nativeToScVal(BigInt(params.rebateId), { type: "u64" }),
      xdr.ScVal.scvBytes(hashBytes as unknown as Parameters<typeof xdr.ScVal.scvBytes>[0]),
    ],
  });
}

export function buildStakeOracleTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  registryContractId: string;
  owner: string;
  oracleId: bigint | number;
  amount: string | bigint;
}): Promise<{ xdr: string }> {
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.registryContractId,
    sourceAccount: params.owner,
    method: "stake_oracle",
    args: [
      nativeToScVal(BigInt(params.oracleId), { type: "u64" }),
      nativeToScVal(BigInt(params.amount), { type: "i128" }),
    ],
  });
}

export function buildRegisterOracleTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  registryContractId: string;
  owner: string;
  name: string;
  category: string;
  pubkeyHex: string;
}): Promise<{ xdr: string }> {
  const pubBytes = hexToBytes(params.pubkeyHex);
  if (pubBytes.length !== 32) {
    throw new Error(`Expected 32-byte oracle pubkey, got ${pubBytes.length}`);
  }
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.registryContractId,
    sourceAccount: params.owner,
    method: "register_oracle",
    args: [
      new Address(params.owner).toScVal(),
      nativeToScVal(params.name, { type: "string" }),
      nativeToScVal(params.category, { type: "string" }),
      xdr.ScVal.scvBytes(
        pubBytes as unknown as Parameters<typeof xdr.ScVal.scvBytes>[0],
      ),
    ],
  });
}

export function buildRotateOracleKeyTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  registryContractId: string;
  owner: string;
  oracleId: bigint | number;
  newPubkeyHex: string;
}): Promise<{ xdr: string }> {
  const pubBytes = hexToBytes(params.newPubkeyHex);
  if (pubBytes.length !== 32) {
    throw new Error(`Expected 32-byte oracle pubkey, got ${pubBytes.length}`);
  }
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.registryContractId,
    sourceAccount: params.owner,
    method: "rotate_pubkey",
    args: [
      nativeToScVal(BigInt(params.oracleId), { type: "u64" }),
      xdr.ScVal.scvBytes(
        pubBytes as unknown as Parameters<typeof xdr.ScVal.scvBytes>[0],
      ),
    ],
  });
}

export function buildSetOracleStatusTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  registryContractId: string;
  caller: string;
  oracleId: bigint | number;
  active: boolean;
}): Promise<{ xdr: string }> {
  return buildPreparedContractTx({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.registryContractId,
    sourceAccount: params.caller,
    method: "set_oracle_status",
    args: [
      new Address(params.caller).toScVal(),
      nativeToScVal(BigInt(params.oracleId), { type: "u64" }),
      nativeToScVal(params.active, { type: "bool" }),
    ],
  });
}

export async function simulateContractRead<T = unknown>(params: {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
  method: string;
  args?: xdr.ScVal[];
  sourceAccount?: string;
}): Promise<T> {
  const server = new rpc.Server(params.rpcUrl);
  const source = params.sourceAccount ?? READ_SOURCE_ACCOUNT;
  let account;
  try {
    account = await server.getAccount(source);
  } catch {
    const { Account } = await import("@stellar/stellar-sdk");
    account = new Account(source, "0");
  }
  const contract = new Contract(params.contractId);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(contract.call(params.method, ...(params.args ?? [])))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Soroban simulation failed: ${sim.error}`);
  }
  if (!sim.result) {
    throw new Error(`Soroban simulation returned no result for ${params.method}`);
  }
  return scValToNative(sim.result.retval) as T;
}

export function fetchOnChainSla(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
  slaId: bigint | number;
}): Promise<OnChainSla> {
  return simulateContractRead<OnChainSla>({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    method: "get_sla",
    args: [nativeToScVal(BigInt(params.slaId), { type: "u64" })],
  });
}

export function fetchOnChainConfig(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
}): Promise<OnChainConfig> {
  return simulateContractRead<OnChainConfig>({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    method: "get_config",
  });
}

export function normalizeMetricType(raw: unknown): MetricTypeName {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === 1 || val === "1" || val === "FreightDelivery") return "FreightDelivery";
  if (val === 2 || val === "2" || val === "ColdChainTemp") return "ColdChainTemp";
  if (val === 3 || val === "3" || val === "CustomBelow") return "CustomBelow";
  if (val === 4 || val === "4" || val === "CustomAbove") return "CustomAbove";
  return "CloudUptime";
}

export function normalizeSlaStatus(raw: unknown): SlaStatusName {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === 1 || val === "1" || val === "Settled") return "Settled";
  if (val === 2 || val === "2" || val === "Cancelled") return "Cancelled";
  return "Active";
}

export function fetchOnChainOracleCount(params: {
  rpcUrl: string;
  networkPassphrase: string;
  registryContractId: string;
}): Promise<bigint> {
  return simulateContractRead<bigint>({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.registryContractId,
    method: "oracle_count",
  });
}

export function fetchOnChainSlaCount(params: {
  rpcUrl: string;
  networkPassphrase: string;
  vaultContractId: string;
}): Promise<bigint> {
  return simulateContractRead<bigint>({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.vaultContractId,
    method: "sla_count",
  });
}

export function fetchOnChainOracle(params: {
  rpcUrl: string;
  networkPassphrase: string;
  registryContractId: string;
  oracleId: bigint | number;
}): Promise<OnChainOracle> {
  return simulateContractRead<OnChainOracle>({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    contractId: params.registryContractId,
    method: "get_oracle",
    args: [nativeToScVal(BigInt(params.oracleId), { type: "u64" })],
  });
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
