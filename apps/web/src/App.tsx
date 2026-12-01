import { useCallback, useEffect, useState } from "react";
import { Activity, Layers, PlusCircle, Shield, Terminal, Wallet } from "lucide-react";
import { CreateSlaForm } from "./components/CreateSlaForm.tsx";
import { RebateExplorer } from "./components/RebateExplorer.tsx";
import { SlaPortfolio } from "./components/SlaPortfolio.tsx";
import { TelemetrySimulator } from "./components/TelemetrySimulator.tsx";
import {
  api,
  type ChainEvent,
  type DashboardStats,
  type Oracle,
  type Rebate,
  type SlaAgreement,
} from "./lib/api.ts";
import { connectStellarWallet, shortAddress, type ConnectedWallet } from "./lib/wallet.ts";

type Tab = "portfolio" | "create" | "simulator" | "explorer";

const DEFAULT_WALLET = "GPROVIDERCLOUD1SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

export default function App() {
  const [tab, setTab] = useState<Tab>("portfolio");
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [oracles, setOracles] = useState<Oracle[]>([]);
  const [slas, setSlas] = useState<SlaAgreement[]>([]);
  const [rebates, setRebates] = useState<Rebate[]>([]);
  const [events, setEvents] = useState<ChainEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [s, o, sl, r, ev] = await Promise.all([
        api.getStats(),
        api.getOracles(),
        api.getSlas(),
        api.getRebates(),
        api.getEvents(),
      ]);
      setStats(s);
      setOracles(o.oracles);
      setSlas(sl.slas);
      setRebates(r.rebates);
      setEvents(ev.events);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to reach SlaGuard API");
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleConnect = async () => {
    setWallet(await connectStellarWallet());
  };

  const nav: { id: Tab; label: string; icon: typeof Activity }[] = [
    { id: "portfolio", label: "SLA Portfolio", icon: Activity },
    { id: "create", label: "Post SLA Collateral", icon: PlusCircle },
    { id: "simulator", label: "Telemetry Breach Simulator", icon: Terminal },
    { id: "explorer", label: "Rebates & Events", icon: Layers },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-lg font-semibold tracking-tight">SlaGuard</span>
                <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/20">
                  Stellar / Soroban
                </span>
              </div>
              <p className="text-xs text-slate-400">
                SLA Collateral &amp; Automated Oracle-Attested Rebate Protocol
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {stats && (
              <span className="hidden rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 sm:inline-flex">
                Indexer: <strong className="ml-1 text-amber-400">{stats.indexer.mode}</strong>
              </span>
            )}
            <button
              onClick={handleConnect}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-100 ring-1 ring-slate-700 transition hover:bg-slate-700"
            >
              <Wallet className="h-4 w-4 text-amber-400" />
              {wallet ? `${shortAddress(wallet.address)} (${wallet.source})` : "Connect Stellar Wallet"}
            </button>
          </div>
        </div>

        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-6">
          {nav.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                tab === id
                  ? "border-amber-400 text-amber-400"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-8">
        {error && (
          <div className="mb-6 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
            API connection notice: {error}
          </div>
        )}

        {tab === "portfolio" && (
          <SlaPortfolio
            stats={stats}
            slas={slas}
            onChanged={refreshAll}
            onGoSimulator={() => setTab("simulator")}
          />
        )}

        {tab === "create" && (
          <CreateSlaForm
            oracles={oracles}
            walletAddress={wallet?.address ?? DEFAULT_WALLET}
            onCreated={async () => {
              await refreshAll();
              setTab("portfolio");
            }}
          />
        )}

        {tab === "simulator" && (
          <TelemetrySimulator slas={slas} onBreachSettled={refreshAll} />
        )}

        {tab === "explorer" && (
          <RebateExplorer rebates={rebates} events={events} />
        )}
      </main>
    </div>
  );
}
