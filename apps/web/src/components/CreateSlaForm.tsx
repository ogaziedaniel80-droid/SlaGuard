import { STROOPS_PER_USDC } from "@slaguard/sdk";
import { PlusCircle } from "lucide-react";
import { useState } from "react";
import { api, type Oracle } from "../lib/api.ts";

interface CreateSlaFormProps {
  oracles: Oracle[];
  walletAddress: string;
  onCreated: () => Promise<void>;
}

export function CreateSlaForm({
  oracles,
  walletAddress,
  onCreated,
}: CreateSlaFormProps) {
  const [title, setTitle] = useState("");
  const [client, setClient] = useState("GCLIENTNEWB2BSLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX");
  const [oracleId, setOracleId] = useState(oracles[0]?.id ?? 1);
  const [metricType, setMetricType] = useState<"CloudUptime" | "FreightDelivery" | "ColdChainTemp">("CloudUptime");
  const [thresholdLabel, setThresholdLabel] = useState(">= 99.99% uptime");
  const [rebatePct, setRebatePct] = useState("5");
  const [collateralUsdc, setCollateralUsdc] = useState("2500");
  const [durationDays, setDurationDays] = useState("30");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const collateralStroops = (
        BigInt(Math.round(Number(collateralUsdc))) * STROOPS_PER_USDC
      ).toString();
      await api.createSla({
        title,
        provider: walletAddress,
        client,
        oracleId,
        metricType,
        thresholdLabel,
        thresholdBps: 9990,
        rebateBpsPerUnit: Math.round(Number(rebatePct) * 100),
        collateralStroops,
        durationDays: Number(durationDays),
      });
      setTitle("");
      setMsg("SLA agreement created and USDC collateral locked.");
      await onCreated();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to create SLA");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mx-auto max-w-2xl space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-6"
    >
      <h2 className="text-base font-semibold text-white">
        Post USDC Collateral for New B2B SLA
      </h2>
      <p className="text-xs text-slate-400">
        Lock collateral in `sla-vault` and bind a verified telemetry oracle pubkey to enforce automatic rebates.
      </p>

      <div>
        <label className="block text-xs text-slate-300">Agreement Title</label>
        <input
          required
          placeholder="e.g. EU-West Kubernetes 99.99% Uptime SLA"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="block text-xs text-slate-300">Metric Type</label>
          <select
            value={metricType}
            onChange={(e) => setMetricType(e.target.value as typeof metricType)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            <option value="CloudUptime">CloudUptime</option>
            <option value="ColdChainTemp">ColdChainTemp</option>
            <option value="FreightDelivery">FreightDelivery</option>
          </select>
        </div>
        <div>
          <label className="block text-xs text-slate-300">Verified Telemetry Oracle</label>
          <select
            value={oracleId}
            onChange={(e) => setOracleId(Number(e.target.value))}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            {oracles.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} ({o.category})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className="block text-xs text-slate-300">Client Stellar Address</label>
        <input
          required
          value={client}
          onChange={(e) => setClient(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label className="block text-xs text-slate-300">Threshold Label</label>
          <input
            required
            value={thresholdLabel}
            onChange={(e) => setThresholdLabel(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
        </div>
        <div>
          <label className="block text-xs text-slate-300">Collateral (USDC)</label>
          <input
            type="number"
            min="10"
            value={collateralUsdc}
            onChange={(e) => setCollateralUsdc(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
        </div>
        <div>
          <label className="block text-xs text-slate-300">Rebate / Breach (%)</label>
          <input
            type="number"
            min="1"
            max="100"
            value={rebatePct}
            onChange={(e) => setRebatePct(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
        </div>
      </div>

      <div>
        <label className="block text-xs text-slate-300">Coverage Window (Days)</label>
        <input
          type="number"
          min="1"
          max="365"
          value={durationDays}
          onChange={(e) => setDurationDays(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        />
      </div>

      <button
        type="submit"
        disabled={busy}
        className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
      >
        <PlusCircle className="h-4 w-4" />
        Lock SLA Collateral
      </button>

      {msg && <p className="text-xs text-emerald-300">{msg}</p>}
    </form>
  );
}
