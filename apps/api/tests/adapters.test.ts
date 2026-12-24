import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  dispatchErpCreditNote,
  queryDatadogMetric,
  queryPrometheusMetric,
  verifyHmacSignature,
} from "../src/adapters/telemetryAdapters.js";

describe("Production Telemetry & ERP Adapters", () => {
  it("queries Prometheus instant metric and scales to integer units", async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          status: "success",
          data: {
            resultType: "vector",
            result: [{ value: [1700000000, "99.42"] }],
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const reading = await queryPrometheusMetric(
      {
        baseUrl: "https://prom.example.com",
        query: "avg_over_time(up[5m]) * 100",
        scaleFactor: 100,
      },
      mockFetch,
    );
    expect(reading.source).toBe("prometheus");
    expect(reading.observedValue).toBe(9942n);
  });

  it("queries Datadog metrics API and extracts latest valid point", async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          series: [{ pointlist: [[1700000000, 12.5], [1700000060, 18.75]] }],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const reading = await queryDatadogMetric(
      {
        query: "avg:system.cpu.user{*}",
        apiKey: "dd-api",
        appKey: "dd-app",
        scaleFactor: 100,
      },
      mockFetch,
    );
    expect(reading.source).toBe("datadog");
    expect(reading.observedValue).toBe(1875n);
  });

  it("verifies HMAC-SHA256 webhook signatures and dispatches ERP credit notes", async () => {
    const secret = "super-secret-erp-key";
    const payload = JSON.stringify({ observedValue: "9850", breachUnits: 1 });
    const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");

    expect(verifyHmacSignature(payload, secret, `sha256=${sig}`)).toBe(true);
    expect(verifyHmacSignature(payload, secret, `sha256=${"0".repeat(64)}`)).toBe(false);

    let capturedSig = "";
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      capturedSig = headers["x-slaguard-signature"];
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await dispatchErpCreditNote(
      "https://erp.example.com/webhooks/credit-note",
      secret,
      {
        creditNoteId: "SLAGRD-CN-1",
        slaId: 1,
        client: "GCLIENT",
        amountStroops: "9900000",
        amountUsdc: "0.99",
        txHash: "abc123",
        timestamp: 1700000000,
      },
      mockFetch,
    );
    expect(res.ok).toBe(true);
    expect(capturedSig).toBe(`sha256=${res.signature}`);
  });
});
