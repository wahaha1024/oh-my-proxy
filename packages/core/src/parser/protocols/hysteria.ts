import type { ParsedNode } from "@subboost/core/types/node";
import { parseUrlWithNeutralScheme, safeDecodeFormUrlEncoded } from "./url-decode";
import {
  applyCommonDialerOptions,
  attachRawQuery,
  collectRawQuery,
  parseRawBoolish,
  parseRawInt,
} from "./raw-query";

function parseBoolish(value: string | null): boolean | undefined {
  return parseRawBoolish(value ?? undefined);
}

export function parseHysteria(uri: string): ParsedNode {
  if (!uri.startsWith("hysteria://") && !uri.startsWith("hy://")) {
    throw new Error("无效的 Hysteria 链接");
  }

  const normalizedUri = uri.replace(/^hy:\/\//, "hysteria://");
  const url = parseUrlWithNeutralScheme(normalizedUri);
  const params = url.searchParams;
  const server = url.hostname;
  const port = Number.parseInt(url.port || "443", 10);
  const name = safeDecodeFormUrlEncoded(url.hash.slice(1)) || `Hysteria ${server}:${port}`;

  if (!server) {
    throw new Error("Hysteria 配置缺少必要字段");
  }
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error("无效的端口号");
  }

  const node = {
    name,
    type: "hysteria",
    server,
    port,
    // obfs-protocol 是 Mihomo 的 Stash 兼容别名，等价于 protocol
    protocol: params.get("protocol") || params.get("obfs-protocol") || "udp",
  } as Record<string, unknown>;

  const auth = params.get("auth") || params.get("auth_str") || params.get("auth-str") || params.get("password") || "";
  if (auth.trim()) {
    node["auth-str"] = auth.trim();
  }

  const sni = params.get("sni") || params.get("peer") || undefined;
  if (sni) node.sni = sni;

  const insecure = parseBoolish(params.get("insecure")) ?? parseBoolish(params.get("allowInsecure"));
  if (insecure !== undefined) node["skip-cert-verify"] = insecure;

  const alpn = params.get("alpn");
  if (alpn) {
    const list = alpn.split(",").map((item) => item.trim()).filter(Boolean);
    if (list.length > 0) node.alpn = list;
  }

  const up = params.get("upmbps") || params.get("up") || undefined;
  if (up) node.up = up;
  const down = params.get("downmbps") || params.get("down") || undefined;
  if (down) node.down = down;

  const mport = params.get("mport") || params.get("ports") || undefined;
  if (mport) node.ports = mport;

  // Mihomo hysteria v1 的 obfs 是 XPlus 混淆密码串（不是类型名）：
  // obfsParam 和 obfs 都是该密码的写法，obfsParam 优先；以前 obfs 被写进
  // 顶层 _obfs，生成端会过滤所有 _ 开头 key，最终 YAML 里没有该字段。
  // 值为 salamander 这类 Hy2 类型名时也不是 v1 的合法语义，同样只当密码串处理
  // 会误导人——但它本质仍是一个可用作 XPlus 密钥的字符串，这里优先 obfsParam，
  // 单独的 obfs 若是 salamander/gecko 等类型名则进 _rawQuery 而不是冒充密码。
  const obfsParam = params.get("obfsParam") || params.get("obfs-param") || undefined;
  const obfs = params.get("obfs") || undefined;
  const obfsTypeNames = new Set(["salamander", "gecko", "none", "plain"]);
  if (obfsParam) {
    node.obfs = obfsParam;
    if (obfs && obfs !== obfsParam) {
      attachRawQuery(node, { obfs });
    }
  } else if (obfs && !obfsTypeNames.has(obfs.trim().toLowerCase())) {
    node.obfs = obfs;
  } else if (obfs) {
    attachRawQuery(node, { obfs });
  }

  const fingerprint = params.get("fingerprint") || params.get("fp") || undefined;
  if (fingerprint) node.fingerprint = fingerprint;

  const ca = params.get("ca") || undefined;
  if (ca) node.ca = ca;
  const caStr = params.get("ca-str") || params.get("ca_str") || params.get("caStr") || undefined;
  if (caStr) node["ca-str"] = caStr;

  const recvWindow = parseRawInt(params.get("recv-window") || params.get("recv_window") || params.get("recvWindow"));
  if (recvWindow !== undefined) node["recv-window"] = recvWindow;
  const recvWindowConn = parseRawInt(
    params.get("recv-window-conn") || params.get("recv_window_conn") || params.get("recvWindowConn")
  );
  if (recvWindowConn !== undefined) node["recv-window-conn"] = recvWindowConn;

  const disableMtuDiscovery = parseBoolish(
    params.get("disable-mtu-discovery") || params.get("disable_mtu_discovery") || params.get("disableMtuDiscovery")
  );
  if (disableMtuDiscovery !== undefined) node["disable-mtu-discovery"] = disableMtuDiscovery;

  const hopInterval = parseRawInt(
    params.get("hop-interval") || params.get("hop_interval") || params.get("hopInterval")
  );
  if (hopInterval !== undefined) node["hop-interval"] = hopInterval;

  // fast-open 是 Mihomo hysteria v1 的 QUIC 层字段（fast-open），与通用 dialer 的 tfo 不同，
  // 两者分开记；tfo 参数仍按通用拨号参数处理。
  const fastOpen = parseBoolish(params.get("fast-open") || params.get("fast_open") || params.get("fastOpen"));
  if (fastOpen !== undefined) node["fast-open"] = fastOpen;

  // 通用拨号参数：hysteria 基于 UDP，没有 udp 开关；tfo/mptcp/ip-version 按通用字段记
  const dialerConsumed = applyCommonDialerOptions(node, params, { skip: ["udp", "tfo"] });
  const tfo = parseBoolish(params.get("tfo"));
  if (tfo !== undefined) node.tfo = tfo;

  attachRawQuery(
    node,
    collectRawQuery(params, [
      ...dialerConsumed,
      "protocol",
      "obfs-protocol",
      "auth",
      "auth_str",
      "auth-str",
      "password",
      "sni",
      "peer",
      "insecure",
      "allowInsecure",
      "alpn",
      "upmbps",
      "up",
      "downmbps",
      "down",
      "mport",
      "ports",
      "obfsParam",
      "obfs-param",
      "obfs",
      "fingerprint",
      "fp",
      "ca",
      "ca-str",
      "ca_str",
      "caStr",
      "recv-window",
      "recv_window",
      "recvWindow",
      "recv-window-conn",
      "recv_window_conn",
      "recvWindowConn",
      "disable-mtu-discovery",
      "disable_mtu_discovery",
      "disableMtuDiscovery",
      "hop-interval",
      "hop_interval",
      "hopInterval",
      "fast-open",
      "fast_open",
      "fastOpen",
      "tfo",
      "mptcp",
      "ip-version",
      "ip_version",
      "ipVersion",
    ])
  );

  return node as unknown as ParsedNode;
}
