import { STROOPS_PER_USDC } from "@slaguard/sdk";
import { PlusCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Oracle } from "../lib/api.ts";
import {
  DEMO_CLIENT_ADDRESS,
  signWithFreighter,
  type ConnectedWallet,
} from "../lib/wallet.ts";

interface CreateSlaFormProps {
  oracles: Oracle[];
  wallet: ConnectedWallet | null;
  isOnChainMode: boolean;
  networkPassphrase: string;
  tokenSymbol: string;
  onCreated: () => Promise<void>;
}

const DEFAULT_THRESHOLD_BY_METRIC: Record<
  "CloudUptime" | "ColdChainTemp" | "FreightDelivery" | "CustomBelow" | "CustomAbove",
  { bps: string; label: string }
> = {
  CloudUptime: { bps: "9990", label: ">= 99.90% uptime" },
  ColdChainTemp: { bps: "800", label: "<= 8.0°C continuous" },
  FreightDelivery: { bps: "2400", label: "<= 24h port clearance" },
  CustomBelow: { bps: "1000", label: ">= 1000 (min threshold)" },
  CustomAbove: { bps: "250", label: "<= 250ms p99 latency" },
};

export function CreateSlaForm({
  oracles,
  wallet,
  isOnChainMode,
  networkPassphrase,
  tokenSymbol,
  onCreated,
}: CreateSlaFormProps) {
  const [title, setTitle] = useState("");
  const [client, setClient] = useState(DEMO_CLIENT_ADDRESS);
  const [oracleId, setOracleId] = useState(oracles[0]?.id ?? 1);
  const [metricType, setMetricType] = useState<
    "CloudUptime" | "FreightDelivery" | "ColdChainTemp" | "CustomBelow" | "CustomAbove"
  >("CloudUptime");
  const [thresholdLabel, setThresholdLabel] = useState(">= 99.90% uptime");
  const [thresholdBps, setThresholdBps] = useState("9990");
  const [rebatePct, setRebatePct] = useState("5");
  const [collateralUsdc, setCollateralUsdc] = useState("2500");
  const [durationDays, setDurationDays] = useState("30");
  const [startDelayMin, setStartDelayMin] = useState("0");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (oracles.length > 0 && !oracles.some((o) => o.id === oracleId)) {
      setOracleId(oracles[0].id);
    }
  }, [oracles, oracleId]);

  const handleMetricChange = (next: typeof metricType) => {
    setMetricType(next);
    const preset = DEFAULT_THRESHOLD_BY_METRIC[next];
    setThresholdBps(preset.bps);
    setThresholdLabel(preset.label);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErrMsg(null);
    try {
      const collateralStroops = (
        BigInt(Math.round(Number(collateralUsdc))) * STROOPS_PER_USDC
      ).toString();
      const parsedThresholdBps = Math.round(Number(thresholdBps));
      const rebateBpsPerUnit = Math.round(Number(rebatePct) * 100);
      const days = Number(durationDays);
      const delayMin = Number(startDelayMin);
      const startTime =
        Number.isFinite(delayMin) && delayMin > 0
          ? Math.floor(Date.now() / 1000) + Math.round(delayMin * 60)
          : undefined;

      if (isOnChainMode) {
        if (!wallet || wallet.source !== "freighter") {
          throw new Error("Connect Freighter wallet to sign on-chain SLA creation");
        }
        const { xdr } = await api.buildCreateSlaTx({
          provider: wallet.address,
          client,
          oracleId,
          metricType,
          thresholdBps: parsedThresholdBps,
          rebateBpsPerUnit,
          collateralStroops,
          startTime,
          durationDays: days,
        });
        const signedXdr = await signWithFreighter(xdr, networkPassphrase, wallet.address);
        const submitted = await api.submitSignedTx(signedXdr);
        setMsg(`On-chain SLA created! Tx: ${submitted.hash}`);
      } else {
        if (!wallet) {
          throw new Error("Connect a wallet (Freighter or Demo) first");
        }
        await api.createSla({
          title,
          provider: wallet.address,
          client,
          oracleId,
          metricType,
          thresholdLabel,
          thresholdBps: parsedThresholdBps,
          rebateBpsPerUnit,
          collateralStroops,
          startTime,
          durationDays: days,
        });
        setMsg("SLA agreement created and collateral locked in sandbox.");
      }
      setTitle("");
      await onCreated();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to create SLA");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mx-auto max-w-2xl space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-6"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-white">
          Post {tokenSymbol} Collateral for New B2B SLA
        </h2>
        <span className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-amber-300">
          {isOnChainMode ? "On-Chain (Freighter)" : "Sandbox Mode"}
        </span>
      </div>
      <p className="text-xs text-slate-400">
        Lock collateral in `sla-vault` and bind a verified telemetry oracle from `oracle-registry` to enforce automatic rebates.
      </p>

      {!isOnChainMode && (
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
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="block text-xs text-slate-300">Metric Type</label>
          <select
            value={metricType}
            onChange={(e) => handleMetricChange(e.target.value as typeof metricType)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            <option value="CloudUptime">CloudUptime</option>
            <option value="ColdChainTemp">ColdChainTemp</option>
            <option value="FreightDelivery">FreightDelivery</option>
            <option value="CustomBelow">CustomBelow (Min Threshold)</option>
            <option value="CustomAbove">CustomAbove (Max Threshold)</option>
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
                #{o.id} {o.name} ({o.category})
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

      <div className={`grid gap-4 ${isOnChainMode ? "" : "sm:grid-cols-2"}`}>
        {!isOnChainMode && (
          <div>
            <label className="block text-xs text-slate-300">Threshold Label</label>
            <input
              required
              value={thresholdLabel}
              onChange={(e) => setThresholdLabel(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
        )}
        <div>
          <label className="block text-xs text-slate-300">
            Threshold Value (bps / metric units)
          </label>
          <input
            type="number"
            min="1"
            required
            value={thresholdBps}
            onChange={(e) => setThresholdBps(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        <div>
          <label className="block text-xs text-slate-300">Collateral ({tokenSymbol})</label>
          <input
            type="number"
            min="1"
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
        <div>
          <label className="block text-xs text-slate-300">Start Delay (Min)</label>
          <input
            type="number"
            min="0"
            value={startDelayMin}
            onChange={(e) => setStartDelayMin(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={busy}
        className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
      >
        <PlusCircle className="h-4 w-4" />
        {isOnChainMode ? "Sign & Lock Collateral On-Chain" : "Lock SLA Collateral"}
      </button>

      {msg && <p className="text-xs text-emerald-300">{msg}</p>}
      {errMsg && <p className="text-xs text-rose-300">{errMsg}</p>}
    </form>
  );
}
