import { describe, expect, it } from "vitest";
import { configToYaml } from "../../generator/yaml";
import { sanitizeMihomoProxyNode } from "../../mihomo/proxy-sanitizer";
import type { ClashConfig } from "../../types/config";
import { parseClashYaml } from "../clash-yaml";
import { parseAnyTLS } from "./anytls";
import { parseHysteria } from "./hysteria";
import { parseHysteria2 } from "./hysteria2";
import { parseNetch } from "./netch";
import { countUnrecognizedParams } from "./raw-query";
import { parseHttp, parseSsh } from "./simple-proxy";
import { parseSnell } from "./snell";
import { parseSS } from "./ss";
import { parseSSR } from "./ssr";
import { parseTrojan } from "./trojan";
import { parseTuic } from "./tuic";
import { parseVLESS } from "./vless";
import { parseVMess } from "./vmess";
import { parseWireGuard } from "./wireguard";

const UUID = "11111111-1111-4111-8111-111111111111";
const REALITY_PBK = "A".repeat(43);

function toYaml(node: unknown): string {
  return configToYaml({
    proxies: [node],
    "proxy-groups": [],
    "rule-providers": {},
    rules: [],
  } as unknown as ClashConfig);
}

describe("parser fidelity: common dialer params", () => {
  it("vless reads udp/tfo/mptcp/ip-version and xtls outside Shadowrocket links", () => {
    const node = parseVLESS(
      `vless://${UUID}@v.example.com:443?security=tls&type=tcp&udp=0&tfo=1&mptcp=1&ip-version=ipv6-prefer&xtls=2&unknown-param=keepme#V`
    );
    expect(node).toMatchObject({
      udp: false,
      tfo: true,
      mptcp: true,
      "ip-version": "ipv6-prefer",
      flow: "xtls-rprx-vision",
      _rawQuery: { "unknown-param": "keepme" },
    });
    expect(countUnrecognizedParams(node as unknown as Record<string, unknown>)).toBe(1);
  });

  it("trojan reads tls-verification/udp/tfo/mptcp/ip-version and rejects h2/http explicitly", () => {
    const node = parseTrojan(
      "trojan://secret@t.example.com:443?tls-verification=false&udp=0&tfo=1&mptcp=1&ip-version=ipv4#T"
    );
    expect(node).toMatchObject({
      "skip-cert-verify": true,
      udp: false,
      tfo: true,
      mptcp: true,
      "ip-version": "ipv4",
    });
    expect(() => parseTrojan("trojan://secret@t.example.com:443?type=h2#H2")).toThrow(
      "Mihomo trojan 仅支持 tcp/ws/grpc"
    );
    expect(() => parseTrojan("trojan://secret@t.example.com:443?type=http#HTTP")).toThrow(
      "Mihomo trojan 仅支持 tcp/ws/grpc"
    );
  });

  it("vmess keeps kcp/quic nodes with a warning instead of dropping them", () => {
    const kcp = parseVMess(`vmess://${UUID}@k.example.com:443?type=kcp#KCP`);
    expect(kcp).toMatchObject({ network: "tcp", _rawQuery: { net: "kcp" } });
    expect(kcp._warnings?.join(" ")).toContain("net=kcp");
    const quic = parseVMess(`vmess://quic:${UUID}-0@q.example.com:443/?security=aes-128-gcm#Q`);
    expect(quic).toMatchObject({ network: "tcp", _rawQuery: { net: "quic" } });
    expect(quic._warnings?.join(" ")).toContain("net=quic");
  });

  it("vmess reads security=reality pbk/sid/spx into reality-opts", () => {
    const node = parseVMess(
      `vmess://${UUID}@r.example.com:443?type=tcp&security=reality&pbk=${REALITY_PBK}&sid=0eac5672&spx=%2Fspider&sni=www.example.com#R`
    );
    expect(node).toMatchObject({
      tls: true,
      "client-fingerprint": "chrome",
      "reality-opts": { "public-key": REALITY_PBK, "short-id": "0eac5672", "spider-x": "/spider" },
    });
  });

  it("ss reads uot-version, keeps explicit tfo=false, and keeps obfs plugin opts", () => {
    const node = parseSS(
      "ss://aes-256-gcm:secret@ss.example.com:8388?uot=1&uot-version=2&tfo=0&mptcp=1&ip-version=ipv6&plugin=obfs-local%3Bobfs%3Dtls%3Bobfs-host%3Dcdn.example.com%3Bobfs-uri%3D%2Fx#SS"
    );
    expect(node).toMatchObject({
      "udp-over-tcp": true,
      "udp-over-tcp-version": 2,
      tfo: false,
      mptcp: true,
      "ip-version": "ipv6",
      plugin: "obfs",
      "plugin-opts": { mode: "tls", host: "cdn.example.com", "obfs-uri": "/x" },
    });
  });

  it("ssr reads udp/tfo/mptcp/ip-version", () => {
    const b64 = (s: string) => Buffer.from(s).toString("base64");
    const payload = `ssr.example.com:8388:origin:aes-256-cfb:plain:${b64("secret")}/?remarks=${b64("SSR")}&udp=0&tfo=1&mptcp=1&ip-version=ipv4`;
    const node = parseSSR(`ssr://${b64(payload)}`);
    expect(node).toMatchObject({ udp: false, tfo: true, mptcp: true, "ip-version": "ipv4" });
  });

  it("anytls reads tfo/mptcp/ip-version", () => {
    const node = parseAnyTLS("anytls://secret@a.example.com:443?tfo=1&mptcp=1&ip-version=ipv6-prefer#A");
    expect(node).toMatchObject({ tfo: true, mptcp: true, "ip-version": "ipv6-prefer" });
  });
});

describe("parser fidelity: reality / grpc", () => {
  it("vless writes spider-x (not _spider-x) and it survives YAML generation", () => {
    const node = parseVLESS(
      `vless://${UUID}@r.example.com:443?security=reality&pbk=${REALITY_PBK}&sid=7250&spx=%2Fspider&fp=chrome#R`
    );
    expect(node["reality-opts"]).toMatchObject({ "spider-x": "/spider" });
    expect(node["reality-opts"]).not.toHaveProperty("_spider-x");
    const yaml = toYaml(node);
    expect(yaml).toContain("spider-x: /spider");
    expect(yaml).not.toContain("_spider-x");
    expect(yaml).not.toMatch(/(^|[\s{,])_[a-z]/);
  });

  it("grpc authority is a grpc-service-name source; mode goes to _rawQuery with a warning", () => {
    const byAuthority = parseVLESS(
      `vless://${UUID}@g.example.com:443?security=tls&type=grpc&authority=auth.example.com&mode=multi#G`
    );
    expect(byAuthority["grpc-opts"]).toEqual({ "grpc-service-name": "auth.example.com" });
    expect(byAuthority._rawQuery).toMatchObject({ mode: "multi" });
    expect(byAuthority._warnings?.join(" ")).toContain("grpc mode=multi");

    const byServiceName = parseTrojan(
      "trojan://secret@g.example.com:443?type=grpc&serviceName=svc&authority=auth.example.com&mode=gun#G"
    );
    expect(byServiceName["grpc-opts"]).toEqual({ "grpc-service-name": "svc" });
    expect(byServiceName._rawQuery).toMatchObject({ mode: "gun", authority: "auth.example.com" });
  });

  it("ws keeps the first host and records the rest in _rawQuery", () => {
    const node = parseVLESS(
      `vless://${UUID}@w.example.com:443?security=tls&type=ws&host=a.example.com,b.example.com&path=/ws#W`
    );
    expect(node["ws-opts"]).toMatchObject({ headers: { Host: "a.example.com" } });
    expect(node._rawQuery).toMatchObject({ host: "a.example.com,b.example.com" });
  });

  it("sanitizer renames legacy _spider-x and drops legacy _grpcType/_grpcAuthority", () => {
    const cleaned = sanitizeMihomoProxyNode({
      name: "L",
      type: "vless",
      server: "l.example.com",
      port: 443,
      uuid: UUID,
      "reality-opts": { "public-key": REALITY_PBK, "_spider-x": "/old" },
      network: "grpc",
      "grpc-opts": { _grpcType: "gun", _grpcAuthority: "legacy.example.com" },
    });
    expect(cleaned["reality-opts"]).toMatchObject({ "spider-x": "/old" });
    expect(cleaned["reality-opts"]).not.toHaveProperty("_spider-x");
    expect(cleaned["grpc-opts"]).toEqual({ "grpc-service-name": "legacy.example.com" });
    expect(cleaned._rawQuery).toMatchObject({ mode: "gun" });
  });

  it("clash-yaml import normalizes legacy _spider-x/_grpcAuthority/_obfs", () => {
    const result = parseClashYaml(`
proxies:
  - name: LegacyV
    type: vless
    server: v.example.com
    port: 443
    uuid: ${UUID}
    network: grpc
    reality-opts:
      public-key: "${REALITY_PBK}"
      _spider-x: /yaml
    grpc-opts:
      _grpcType: gun
      _grpcAuthority: yaml.example.com
  - name: LegacyH
    type: hysteria
    server: h.example.com
    port: 443
    _obfs: oldmask
`);
    const vless = result.nodes.find((n) => n.name === "LegacyV");
    expect(vless?.["reality-opts"]).toMatchObject({ "spider-x": "/yaml" });
    expect(vless?.["reality-opts"]).not.toHaveProperty("_spider-x");
    expect(vless?.["grpc-opts"]).toEqual({ "grpc-service-name": "yaml.example.com" });
    const hy = result.nodes.find((n) => n.name === "LegacyH");
    expect(hy).toMatchObject({ obfs: "oldmask" });
    expect(hy).not.toHaveProperty("_obfs");
  });
});

describe("parser fidelity: hysteria / hysteria2", () => {
  it("hysteria v1 obfs lands in YAML as top-level obfs (not _obfs)", () => {
    const node = parseHysteria("hysteria://h.example.com:8443?auth=secret&obfs=xplus-mask#H");
    expect(node).toMatchObject({ obfs: "xplus-mask" });
    expect(node).not.toHaveProperty("_obfs");
    const yaml = toYaml(node);
    expect(yaml).toContain("obfs: xplus-mask");
    expect(yaml).not.toContain("_obfs");
  });

  it("hysteria v1 maps ca/recv-window/disable-mtu-discovery/fingerprint/hop-interval/fast-open", () => {
    const node = parseHysteria(
      "hysteria://h.example.com:8443?auth=s&obfsParam=mask&ca=ca.pem&ca-str=certdata&recv-window=100&recv-window-conn=50&disable-mtu-discovery=1&fingerprint=chrome&hop-interval=20&fast-open=1&tfo=0#H"
    );
    expect(node).toMatchObject({
      obfs: "mask",
      ca: "ca.pem",
      "ca-str": "certdata",
      "recv-window": 100,
      "recv-window-conn": 50,
      "disable-mtu-discovery": true,
      fingerprint: "chrome",
      "hop-interval": 20,
      "fast-open": true,
      tfo: false,
    });
    const yaml = toYaml(node);
    expect(yaml).toContain("fingerprint: chrome");
    expect(yaml).toContain("recv-window: 100");
  });

  it("hysteria2 maps ca/cwnd/udp-mtu/receive windows; unknown obfs and hy2-only-missing fields go to _rawQuery", () => {
    const node = parseHysteria2(
      "hysteria2://secret@h2.example.com:443?obfs=weird&ca=ca.pem&cwnd=10&udp-mtu=1200&initial-stream-receive-window=1000&max-connection-receive-window=2000&recv-window=999&disable-mtu-discovery=1&fast-open=1#H2"
    );
    expect(node).toMatchObject({
      ca: "ca.pem",
      cwnd: 10,
      "udp-mtu": 1200,
      "initial-stream-receive-window": 1000,
      "max-connection-receive-window": 2000,
      tfo: true,
    });
    expect(node).not.toHaveProperty("obfs");
    expect(node._rawQuery).toMatchObject({
      obfs: "weird",
      "recv-window": "999",
      "disable-mtu-discovery": "true",
    });
    const yaml = toYaml(node);
    expect(yaml).not.toContain("obfs: weird");
    expect(yaml).not.toContain("recv-window: 999");
  });
});

describe("parser fidelity: tuic / wireguard / snell / netch / simple-proxy", () => {
  it("tuic reads max-udp-relay-packet-size, ip and ipv6", () => {
    const node = parseTuic(
      `tuic://${UUID}:secret@tu.example.com:443?max-udp-relay-packet-size=1500&ip=10.0.0.1&ipv6=fd00::1#TUIC`
    );
    expect(node).toMatchObject({ "max-udp-relay-packet-size": 1500, ip: "10.0.0.1", ipv6: "fd00::1" });
  });

  it("wireguard flag is preserved in _rawQuery instead of dropped", () => {
    const node = parseWireGuard("wg://private-key@wg.example.com:51820?flag=US&keepalive=25#WG");
    expect(node._rawQuery).toMatchObject({ flag: "US" });
  });

  it("snell keeps unknown obfs values in _rawQuery instead of dropping them", () => {
    const node = parseSnell("snell://psk@sn.example.com:443?obfs=shadow-tls&version=4#S");
    expect(node).not.toHaveProperty("obfs-opts");
    expect(node._rawQuery).toMatchObject({ obfs: "shadow-tls" });
  });

  it("netch MuxEnabled and unused FakeType go to _rawQuery", () => {
    const payload = (obj: Record<string, unknown>) =>
      `netch://${Buffer.from(JSON.stringify(obj)).toString("base64")}`;
    const ws = parseNetch(
      payload({
        Type: "VMess",
        Hostname: "n.example.com",
        Port: 443,
        UserID: UUID,
        TransferProtocol: "ws",
        FakeType: "http",
        MuxEnabled: true,
        Host: "cdn.example.com",
        Path: "/ws",
      })
    );
    expect(ws._rawQuery).toMatchObject({ MuxEnabled: "true", FakeType: "http" });
    const tcpHttp = parseNetch(
      payload({
        Type: "VMess",
        Hostname: "n.example.com",
        Port: 443,
        UserID: UUID,
        TransferProtocol: "tcp",
        FakeType: "http",
        MuxEnabled: false,
        Host: "cdn.example.com",
        Path: "/a",
      })
    );
    expect(tcpHttp).toMatchObject({ network: "http" });
    expect(tcpHttp._rawQuery).toMatchObject({ MuxEnabled: "false" });
    expect(tcpHttp._rawQuery).not.toHaveProperty("FakeType");
  });

  it("simple-proxy reads ssh private-key-passphrase and http udp", () => {
    const ssh = parseSsh("ssh://user:pass@ssh.example.com:22?private-key-passphrase=secret123#SSH");
    expect(ssh).toMatchObject({ "private-key-passphrase": "secret123" });
    const http = parseHttp("http://user:pass@h.example.com:8080?udp=1&tfo=1#H");
    expect(http).toMatchObject({ udp: true, tfo: true });
  });
});

describe("generator: _rawQuery passthrough allowlist", () => {
  it("only allowlisted safe dialer fields are expanded into YAML; unknown keys stay out", () => {
    const yaml = toYaml({
      name: "P",
      type: "ss",
      server: "p.example.com",
      port: 8388,
      cipher: "aes-256-gcm",
      password: "secret",
      _rawQuery: { mptcp: "1", "ip-version": "ipv6", "some-unknown-thing": "x" },
    });
    expect(yaml).toContain("mptcp: true");
    expect(yaml).toContain("ip-version: ipv6");
    expect(yaml).not.toContain("some-unknown-thing");
    expect(yaml).not.toContain("_rawQuery");
  });
});
