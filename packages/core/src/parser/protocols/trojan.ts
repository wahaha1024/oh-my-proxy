/**
 * Trojan 协议解析器
 * 
 * 格式: trojan://password@server:port?params#name
 */

import type { TrojanNode } from "@subboost/core/types/node";
import { buildMihomoEchOptsFromShareValue } from "@subboost/core/mihomo/ech";
import { splitWsPathEarlyData } from "../ws-early-data";
import { parseUrlWithNeutralScheme, safeDecodeFormUrlEncoded, safeDecodeURIComponent } from "./url-decode";
import {
  addNodeWarning,
  applyCommonDialerOptions,
  attachRawQuery,
  collectRawQuery,
  parseRawBoolish,
} from "./raw-query";

function parseBoolish(value: string | null): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function parseTrojan(uri: string): TrojanNode {
  if (!uri.startsWith("trojan://")) {
    throw new Error("无效的 Trojan 链接");
  }

  const url = parseUrlWithNeutralScheme(uri);
  
  // Trojan 的 password 在 URL 里属于 userinfo；未对冒号编码时会被拆分为 username/password。
  const password = (() => {
    const user = safeDecodeURIComponent(url.username);
    const pass = safeDecodeURIComponent(url.password);
    return pass ? `${user}:${pass}` : user;
  })();
  const server = url.hostname;
  const port = parseInt(url.port || "443", 10);
  const name = safeDecodeFormUrlEncoded(url.hash.slice(1)) || "Trojan 节点";

  if (!password || !server) {
    throw new Error("Trojan 配置缺少必要字段");
  }

  if (isNaN(port) || port <= 0 || port > 65535) {
    throw new Error("无效的端口号");
  }

  const params = url.searchParams;
  
  const typeRaw = params.get("type") || ((params.get("ws") === "1" || params.get("ws") === "true") ? "ws" : "tcp");
  const type = typeRaw.trim().toLowerCase();
  const sni = params.get("sni") || params.get("peer") || server;
  const alpn = params.get("alpn") || "";
  const fp =
    (params.get("fp") ||
      params.get("fingerprint") ||
      params.get("client-fingerprint") ||
      params.get("clientFingerprint") ||
      "").trim();
  const path = params.get("path") || params.get("wspath") || params.get("ws-path") || "/";
  const host = params.get("host") || params.get("obfsParam") || params.get("obfs-host") || "";
  const serviceName = params.get("serviceName") || params.get("service_name") || params.get("service-name") || "";
  const grpcMode = params.get("mode") || "";
  const grpcAuthority = params.get("authority") || "";
  const tlsVerification = parseRawBoolish(params.get("tls-verification"));
  const allowInsecure =
    parseBoolish(params.get("allowInsecure")) ||
    parseBoolish(params.get("allow_insecure")) ||
    parseBoolish(params.get("allow-insecure")) ||
    parseBoolish(params.get("insecure")) ||
    tlsVerification === false;
  const isHttpUpgrade = type === "httpupgrade";
  const echRaw = params.get("ech");

  // Mihomo trojan 只支持 tcp/ws/grpc 三种 network：h2/http 无法表示，
  // 明确报错，绝不静默降级为 tcp（h2/http 的 Trojan 需服务端配合，降级后连不上还难排查）。
  if (type === "h2" || type === "http") {
    throw new Error(
      `不支持的 Trojan 传输层: type=${type}（Mihomo trojan 仅支持 tcp/ws/grpc，h2/http 无法映射）`
    );
  }

  const node: TrojanNode = {
    name,
    type: "trojan",
    server,
    port,
    password,
    udp: true,
    sni,
  };

  if (echRaw !== null) {
    const echValue = echRaw.trim();
    (node as unknown as Record<string, unknown>)["ech-opts"] = buildMihomoEchOptsFromShareValue(echValue);
  }

  if (allowInsecure) {
    node["skip-cert-verify"] = true;
  }

  if (fp) {
    node["client-fingerprint"] = fp;
  }

  if (alpn) {
    const list = alpn.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.length > 0) node.alpn = list;
  }

  // 处理不同的传输层
  switch (type) {
    case "ws":
    case "httpupgrade": {
      node.network = "ws";
      const { path: wsPath, earlyData } = splitWsPathEarlyData(path);
      const wsHosts = host
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      // ws-opts 的 Host 只能写一个；多 host 时保留第一个，其余进 _rawQuery 保真
      if (wsHosts.length > 1) {
        attachRawQuery(node as unknown as Record<string, unknown>, { host: host.trim() });
      }
      node["ws-opts"] = {
        path: wsPath,
        headers: wsHosts[0] ? { Host: wsHosts[0] } : undefined,
        ...(earlyData !== undefined
          ? {
              "early-data-header-name": "Sec-WebSocket-Protocol",
              "max-early-data": earlyData,
            }
          : {}),
        ...(isHttpUpgrade ? { "v2ray-http-upgrade": true, "v2ray-http-upgrade-fast-open": true } : {}),
      } as TrojanNode["ws-opts"] & Record<string, unknown>;
      break;
    }

    case "grpc":
      node.network = "grpc";
      // grpc-service-name 来源优先级：serviceName > authority > path 派生；
      // mode 在 Mihomo 里没有对应字段，进 _rawQuery 保真并警告。
      node["grpc-opts"] = {
        "grpc-service-name": serviceName || grpcAuthority || path.replace(/^\//, ""),
      };
      if (grpcMode) {
        attachRawQuery(node as unknown as Record<string, unknown>, { mode: grpcMode });
        addNodeWarning(
          node as unknown as Record<string, unknown>,
          `grpc mode=${grpcMode} 无法表示为 Mihomo 字段，已保留在 _rawQuery（不影响连接）`
        );
      }
      if (grpcAuthority && serviceName) {
        attachRawQuery(node as unknown as Record<string, unknown>, { authority: grpcAuthority });
      }
      break;

    case "tcp":
    default:
      node.network = "tcp";
      // 未知 type 按 tcp 兜底是既有约定（见 more-protocols.test.ts），但要明确警告而非静默
      if (type !== "tcp") {
        addNodeWarning(
          node as unknown as Record<string, unknown>,
          `type=${type} 不被 Mihomo trojan 支持，已按 tcp 处理`
        );
        attachRawQuery(node as unknown as Record<string, unknown>, { type });
      }
      break;
  }

  // 通用拨号参数：udp（默认 true）、tfo、mptcp、ip-version
  const dialerConsumed = applyCommonDialerOptions(node as unknown as Record<string, unknown>, params);

  attachRawQuery(
    node as unknown as Record<string, unknown>,
    collectRawQuery(params, [
      ...dialerConsumed,
      "type",
      "ws",
      "sni",
      "peer",
      "alpn",
      "fp",
      "fingerprint",
      "client-fingerprint",
      "clientFingerprint",
      "path",
      "wspath",
      "ws-path",
      "host",
      "obfsParam",
      "obfs-host",
      "serviceName",
      "service_name",
      "service-name",
      "mode",
      "authority",
      "allowInsecure",
      "allow_insecure",
      "allow-insecure",
      "insecure",
      "tls-verification",
      "ech",
      "udp",
      "udp-relay",
      "udp_relay",
      "tfo",
      "fast-open",
      "fast_open",
      "fastOpen",
      "mptcp",
      "ip-version",
      "ip_version",
      "ipVersion",
    ])
  );

  return node;
}
