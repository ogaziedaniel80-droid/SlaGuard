import { AlertTriangle, CheckCircle2, Radio, Send, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { api, formatAsset, type SlaAgreement } from "../lib/api.ts";
import { signWithFreighter, type ConnectedWallet } from "../lib/wallet.ts";

interface TelemetrySimulatorProps {
  slas: SlaAgreement[];
  wallet: ConnectedWallet | null;
  isOnChainMode: boolean;
  enableDemoEndpoints: boolean;
  networkPassphrase: string;
  tokenSymbol: string;
  onBreachSettled: () => Promise<void>;
}

type Mode = "attest" | "ingest" | "simulate";

export function TelemetrySimulator({
  slas,
  wallet,
  isOnChainMode,
  enableDemoEndpoints,
  networkPassphrase,
  tokenSymbol,
  onBreachSettled,
}: TelemetrySimulatorProps) {
  const activeSlas = slas.filter((s) => s.status === "Active");
  const [mode, setMode] = useState<Mode>(enableDemoEndpoints ? "simulate" : "attest");
  const [slaId, setSlaId] = useState<number>(activeSlas[0]?.id ?? slas[0]?.id ?? 1);
  const [breachUnits, setBreachUnits] = useState("2");
  const [observedValue, setObservedValue] = useState("9840");
  const [nonce, setNonce] = useState("1");
  const [attestedAt, setAttestedAt] = useState(String(Math.floor(Date.now() / 1000)));
  const [signature, setSignature] = useState("");
  const [busy, setBusy] = useState(false);
  const [trace, setTrace] = useState<string[]>([]);

  useEffect(() => {
    if (!enableDemoEndpoints && mode === "simulate") {
      setMode("attest");
    }
  }, [enableDemoEndpoints, mode]);

  useEffect(() => {
    if (activeSlas.length > 0 && !activeSlas.some((s) => s.id === slaId)) {
      setSlaId(activeSlas[0].id);
    }
  }, [activeSlas, slaId]);

  const selected = slas.find((s) => s.id === slaId) ?? activeSlas[0] ?? slas[0];

  const handleAction = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      if (mode === "simulate") {
        const res = await api.simulateBreach(
          selected.id,
          Number(breachUnits),
          observedValue,
        );
        setTrace((prev) => [
          `[SLA #${selected.id}] Signed 80B Ed25519 Attestation (nonce=${res.rebate.nonce}, observed=${observedValue}, breachUnits=${breachUnits}) -> Disbursed ${formatAsset(res.rebate.payout, tokenSymbol)} to client (fee ${formatAsset(res.rebate.fee, tokenSymbol)}) | sig=${res.rebate.signature.slice(0, 18)}...`,
          ...prev,
        ]);
      } else if (mode === "ingest") {
        const res = await api.ingestTelemetry(
          selected.id,
          observedValue,
          Number(breachUnits),
        );
        if (!res.breached) {
          setTrace((prev) => [
            `[SLA #${selected.id}] Telemetry observed=${observedValue} is within SLA threshold (${selected.threshold_label}). No breach.`,
            ...prev,
          ]);
        } else if (res.rebate) {
          setTrace((prev) => [
            `[SLA #${selected.id}] Breach detected (observed=${observedValue}) -> Auto-signed & disbursed ${formatAsset(res.rebate!.payout, tokenSymbol)} (tx=${res.rebate!.tx_hash.slice(0, 12)}...)`,
            ...prev,
          ]);
        }
      } else {
        if (isOnChainMode) {
          if (!wallet || wallet.source !== "freighter") {
            throw new Error("Connect Freighter wallet to submit breach attestation on-chain");
          }
          const { xdr } = await api.buildSubmitBreachTx({
            submitter: wallet.address,
            slaId: selected.id,
            breachUnits: Number(breachUnits),
            observedValue,
            nonce: Number(nonce),
            attestedAt: Number(attestedAt),
            signature,
          });
          const signedXdr = await signWithFreighter(xdr, networkPassphrase, wallet.address);
          const submitted = await api.submitSignedTx(signedXdr);
          setTrace((prev) => [
            `[SLA #${selected.id}] On-chain submit_breach_attestation confirmed (tx=${submitted.hash})`,
            ...prev,
          ]);
        } else {
          const res = await api.submitAttestation(selected.id, {
            breachUnits: Number(breachUnits),
            observedValue,
            nonce: Number(nonce),
            attestedAt: Number(attestedAt),
            signature,
          });
          setTrace((prev) => [
            `[SLA #${selected.id}] Verified external Ed25519 attestation (nonce=${res.rebate.nonce}) -> Disbursed ${formatAsset(res.rebate.payout, tokenSymbol)}`,
            ...prev,
          ]);
        }
      }
      await onBreachSettled();
    } catch (e) {
      setTrace((prev) => [
        `[Error] ${e instanceof Error ? e.message : "Failed to process telemetry"}`,
        ...prev,
      ]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-8 lg:grid-cols-5">
      <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-2">
        <div className="flex items-center gap-2">
          <Radio className="h-5 w-5 text-amber-400" />
          <h2 className="text-base font-semibold text-white">
            Oracle Telemetry &amp; Breach Attestations
          </h2>
        </div>

        <div className="flex gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1 text-xs">
          <button
            type="button"
            onClick={() => setMode("attest")}
            className={`flex-1 rounded-md px-2 py-1.5 font-medium ${
              mode === "attest" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
            }`}
          >
            Signed Attestation
          </button>
          <button
            type="button"
            onClick={() => setMode("ingest")}
            className={`flex-1 rounded-md px-2 py-1.5 font-medium ${
              mode === "ingest" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
            }`}
          >
            Telemetry Ingest
          </button>
          {enableDemoEndpoints && (
            <button
              type="button"
              onClick={() => setMode("simulate")}
              className={`flex-1 rounded-md px-2 py-1.5 font-medium ${
                mode === "simulate" ? "bg-amber-500 text-slate-950" : "text-slate-400 hover:text-white"
              }`}
            >
              Sandbox Sim
            </button>
          )}
        </div>

        <div>
          <label className="block text-xs text-slate-300">Target Active SLA</label>
          <select
            value={selected?.id ?? ""}
            onChange={(e) => setSlaId(Number(e.target.value))}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            {activeSlas.map((s) => (
              <option key={s.id} value={s.id}>
                #{s.id} {s.title} ({s.rebate_bps_per_unit / 100}%/unit)
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-300">Breach Units</label>
            <input
              type="number"
              min="1"
              max="100"
              value={breachUnits}
              onChange={(e) => setBreachUnits(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300">
              Observed Telemetry Value
            </label>
            <input
              type="number"
              value={observedValue}
              onChange={(e) => setObservedValue(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
        </div>

        {mode === "attest" && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300">Nonce</label>
                <input
                  type="number"
                  min="1"
                  value={nonce}
                  onChange={(e) => setNonce(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300">Attested At (Unix)</label>
                <input
                  type="number"
                  value={attestedAt}
                  onChange={(e) => setAttestedAt(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs text-slate-300">
                Ed25519 Signature (128 hex chars)
              </label>
              <input
                value={signature}
                onChange={(e) => setSignature(e.target.value)}
                placeholder="64-byte hex signature..."
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
              />
            </div>
          </div>
        )}

        <button
          onClick={handleAction}
          disabled={busy || !selected || selected.status !== "Active"}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
        >
          {mode === "attest" ? (
            <>
              <ShieldCheck className="h-4 w-4" />
              {isOnChainMode ? "Submit Attestation On-Chain" : "Verify & Disburse Rebate"}
            </>
          ) : mode === "ingest" ? (
            <>
              <Send className="h-4 w-4" />
              Evaluate Telemetry &amp; Auto-Attest
            </>
          ) : (
            <>
              <AlertTriangle className="h-4 w-4" />
              Emit Signed Breach Attestation &amp; Disburse Rebate
            </>
          )}
        </button>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/60 lg:col-span-3">
        <div className="border-b border-slate-800 px-5 py-4">
          <h3 className="text-sm font-semibold text-white">
            Automated Attestation &amp; Disbursement Trace
          </h3>
        </div>
        <div className="max-h-96 divide-y divide-slate-800/70 overflow-y-auto p-3">
          {trace.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Submit an oracle attestation, ingest telemetry, or run a sandbox breach simulation to observe Ed25519 verification &amp; pro-rata rebate settlement.
            </div>
          ) : (
            trace.map((line, i) => (
              <div
                key={i}
                className="flex items-start gap-2 py-2.5 font-mono text-xs text-emerald-300"
              >
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="break-all">{line}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
