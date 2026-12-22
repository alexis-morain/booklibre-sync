import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

describe("échafaudage", () => {
  it("sans MODE, 503", async () => {
    const r = await worker.fetch(new Request("https://sync.test/v1/x"), { ...env, MODE: undefined });
    expect(r.status).toBe(503);
  });
  it("avec MODE, 404 sur une route inconnue", async () => {
    const r = await worker.fetch(new Request("https://sync.test/v1/x"), env);
    expect(r.status).toBe(404);
  });
});
