import { formatUsdc } from "@slaguard/sdk";
import { AlertTriangle, CheckCircle2, Radio } from "lucide-react";
import { useState } from "react";
import { api, type SlaAgreement } from "../lib/api.ts";

interface TelemetrySimulatorProps {
  slas: SlaAgreement[];
  onBreachSettled: () => Promise<void>;
}

export function TelemetrySimulator({
  slas,
  onBreachSettled,
}: TelemetrySimulatorProps) {
  const activeSlas = slas.filter((s) => s.status === "Active");
  const [slaId, setSlaId] = useState<number>(activeSlas[0]?.id ?? slas[0]?.id ?? 1);
  const [breachUnits, setBreachUnits] = useState("2");
  const [observedValue, setObservedValue] = useState("9840");
  const [busy, setBusy] = useState(false);
  const [trace, setTrace] = useState<string[]>([]);

  const selected = slas.find((s) => s.id === slaId) ?? activeSlas[0] ?? slas[0];

  const handleSimulate = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await api.simulateBreach(
        selected.id,
        Number(breachUnits),
        observedValue,
      );
      setTrace((prev) => [
        `[SLA #${selected.id}] Signed 80B Ed25519 Attestation (nonce=${res.rebate.nonce}, observed=${observedValue}, breachUnits=${breachUnits}) -> Disbursed ${formatUsdc(res.rebate.payout)} to client (fee ${formatUsdc(res.rebate.fee)}) | sig=${res.rebate.signature.slice(0, 18)}...`,
        ...prev,
      ]);
      await onBreachSettled();
    } catch (e) {
      setTrace((prev) => [
        `[Error] ${e instanceof Error ? e.message : "Failed to attest breach"}`,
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
            Oracle Telemetry Breach Simulator
          </h2>
        </div>
        <p className="text-xs text-slate-400">
          Signs a real 80-byte Ed25519 breach attestation with the SLA&apos;s registered oracle key, verifies it, and disburses a pro-rata USDC rebate automatically.
        </p>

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
              max="20"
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

        <button
          onClick={handleSimulate}
          disabled={busy || !selected || selected.status !== "Active"}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
        >
          <AlertTriangle className="h-4 w-4" />
          Emit Signed Breach Attestation &amp; Disburse Rebate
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
              Trigger a telemetry breach on the left to observe instant Ed25519 verification &amp; pro-rata rebate settlement.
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
