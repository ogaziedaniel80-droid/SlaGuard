import crypto from "node:crypto";

export interface AdapterReading {
  observedValue: bigint;
  breachUnits: number;
  source: "prometheus" | "datadog" | "webhook";
  rawMetric?: number;
}

export interface PrometheusQueryParams {
  baseUrl: string;
  query: string;
  scaleFactor?: number;
  bearerToken?: string;
}

/**
 * Queries a Prometheus HTTP API (`/api/v1/query`) and converts the instant
 * scalar/vector result into an integer `observedValue` scaled by `scaleFactor`.
 */
export async function queryPrometheusMetric(
  params: PrometheusQueryParams,
  fetchFn: typeof fetch = fetch,
): Promise<AdapterReading> {
  const url = new URL("/api/v1/query", params.baseUrl);
  url.searchParams.set("query", params.query);

  const headers: Record<string, string> = {};
  if (params.bearerToken) {
    headers.authorization = `Bearer ${params.bearerToken}`;
  }

  const res = await fetchFn(url.toString(), { headers });
  if (!res.ok) {
    throw new Error(`Prometheus query failed with HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    status?: string;
    data?: {
      resultType?: string;
      result?: Array<{ value?: [number, string] }> | [number, string];
    };
  };

  if (json.status !== "success" || !json.data) {
    throw new Error("Prometheus returned non-success payload");
  }

  let rawStr: string | undefined;
  if (json.data.resultType === "scalar" && Array.isArray(json.data.result)) {
    rawStr = String((json.data.result as [number, string])[1]);
  } else if (Array.isArray(json.data.result) && json.data.result.length > 0) {
    const first = json.data.result[0] as { value?: [number, string] };
    rawStr = first.value?.[1];
  }

  if (rawStr === undefined) {
    throw new Error("Prometheus query returned empty result");
  }
  const num = Number(rawStr);
  if (!Number.isFinite(num)) {
    throw new Error(`Non-finite Prometheus metric value: ${rawStr}`);
  }

  const scale = params.scaleFactor ?? 1;
  return {
    observedValue: BigInt(Math.round(num * scale)),
    breachUnits: 1,
    source: "prometheus",
    rawMetric: num,
  };
}

export interface DatadogQueryParams {
  site?: string;
  query: string;
  apiKey: string;
  appKey: string;
  windowSecs?: number;
  scaleFactor?: number;
}

/**
 * Queries Datadog Metrics v1 API (`/api/v1/query`) over the trailing window
 * and returns the latest pointlist value scaled to integer units.
 */
export async function queryDatadogMetric(
  params: DatadogQueryParams,
  fetchFn: typeof fetch = fetch,
): Promise<AdapterReading> {
  const now = Math.floor(Date.now() / 1000);
  const from = now - (params.windowSecs ?? 300);
  const site = params.site ?? "datadoghq.com";
  const url = new URL(`https://api.${site}/api/v1/query`);
  url.searchParams.set("from", String(from));
  url.searchParams.set("to", String(now));
  url.searchParams.set("query", params.query);

  const res = await fetchFn(url.toString(), {
    headers: {
      "DD-API-KEY": params.apiKey,
      "DD-APPLICATION-KEY": params.appKey,
    },
  });
  if (!res.ok) {
    throw new Error(`Datadog query failed with HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    series?: Array<{ pointlist?: Array<[number, number | null]> }>;
  };
  const points = json.series?.[0]?.pointlist ?? [];
  const latest = [...points].reverse().find((p) => p[1] !== null && Number.isFinite(p[1]));
  if (!latest || latest[1] === null) {
    throw new Error("Datadog query returned no valid data points");
  }

  const scale = params.scaleFactor ?? 1;
  return {
    observedValue: BigInt(Math.round(latest[1] * scale)),
    breachUnits: 1,
    source: "datadog",
    rawMetric: latest[1],
  };
}

/**
 * Verifies an HMAC-SHA256 webhook signature (`sha256=<hex>` or `<hex>`) using
 * constant-time comparison for IoT/MQTT/carrier webhook ingestion.
 */
export function verifyHmacSignature(
  rawBody: string | Buffer,
  secret: string,
  signatureHeader: string | undefined,
): boolean {
  if (!signatureHeader || !secret) return false;
  const cleanHex = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice(7)
    : signatureHeader;
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHex)) return false;

  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest();
  const actual = Buffer.from(cleanHex, "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export interface ErpCreditNotePayload {
  creditNoteId: string;
  slaId: number;
  client: string;
  amountStroops: string;
  amountUsdc: string;
  txHash: string;
  timestamp: number;
}

/**
 * Builds and dispatches an ERP/Invoicing credit-note webhook (NetSuite/SAP/Stripe
 * compatible) with an HMAC-SHA256 `X-SlaGuard-Signature` header.
 */
export async function dispatchErpCreditNote(
  webhookUrl: string,
  secret: string,
  payload: ErpCreditNotePayload,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; signature: string }> {
  const body = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");

  const res = await fetchFn(webhookUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-slaguard-signature": `sha256=${sig}`,
    },
    body,
  });

  return {
    ok: res.ok,
    status: res.status,
    signature: sig,
  };
}
