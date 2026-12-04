import { describe, expect, it } from "vitest";
import { parseSubscription } from "../index";
import { collectParseWarnings } from "./raw-query";

const UUID = "11111111-1111-4111-8111-111111111111";

describe("collectParseWarnings", () => {
  it("reports unrecognized params per node with the count and keys", () => {
    const warnings = collectParseWarnings([
      { name: "V", _rawQuery: { "unknown-param": "keepme", foo: "1" } },
      { name: "Clean" },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toBe("V：有 2 个参数未被识别（unknown-param、foo）");
  });

  it("includes node _warnings with the node name prefix and dedupes", () => {
    const warnings = collectParseWarnings([
      { name: "K", _warnings: ["net=kcp 不被 Mihomo vmess 支持，已按 tcp 处理"] },
      { name: "K", _warnings: ["net=kcp 不被 Mihomo vmess 支持，已按 tcp 处理"] },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("K：net=kcp");
  });

  it("returns [] when nothing is unrecognized or warned", () => {
    expect(
      collectParseWarnings([{ name: "Clean" }, { name: "AlsoClean", _rawQuery: {} }])
    ).toEqual([]);
  });
});

describe("parseSubscription warnings", () => {
  it("vless link with an unknown query param surfaces 'N 个参数未被识别'", () => {
    const result = parseSubscription(
      `vless://${UUID}@v.example.com:443?security=tls&type=tcp&unknown-param=keepme#V`
    );
    expect(result.totalParsed).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual(["V：有 1 个参数未被识别（unknown-param）"]);
    expect(result.totalWarnings).toBe(1);
  });

  it("vmess net=kcp keeps the node and warns instead of dropping it", () => {
    const config = {
      v: "2",
      ps: "K",
      add: "k.example.com",
      port: "443",
      id: UUID,
      aid: "0",
      scy: "auto",
      net: "kcp",
      type: "none",
      host: "",
      path: "",
      tls: "tls",
      sni: "",
    };
    const link = `vmess://${Buffer.from(JSON.stringify(config)).toString("base64")}#K`;
    const result = parseSubscription(link);
    expect(result.totalParsed).toBe(1);
    expect(result.nodes[0]?.network).toBe("tcp");
    expect(result.warnings?.some((w) => w.includes("K：") && w.includes("net=kcp"))).toBe(true);
    expect(result.totalWarnings).toBeGreaterThan(0);
  });

  it("clean links produce no warnings", () => {
    const result = parseSubscription(
      `vless://${UUID}@v.example.com:443?security=tls&type=tcp#Clean`
    );
    expect(result.totalParsed).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(result.totalWarnings).toBe(0);
  });
});
