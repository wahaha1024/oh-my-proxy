/**
 * 节点类型定义
 */

export type KnownNodeType =
  | "ss"
  | "ssr"
  | "vmess"
  | "vless"
  | "trojan"
  | "anytls"
  | "hysteria"
  | "hysteria2"
  | "tuic"
  | "wireguard"
  | "snell"
  | "socks5"
  | "socks4"
  | "http"
  | "https"
  | "ssh"
  | "direct"
  | "dns"
  | "mieru"
  | "masque"
  | "sudoku"
  | "relay";

// 支持上游 Clash/Mihomo 新增的代理类型：例如 wireguard / snell / mieru ...
// 通过 “brand string” 避免破坏已建模类型的 discriminated union 推断（type === "vless" 等仍能精确收敛）。
export type UnknownNodeType = string & { readonly __unknownNodeType: "UnknownNodeType" };
export type NodeType = KnownNodeType | UnknownNodeType;

export interface BaseNode {
  name: string;
  type: NodeType;
  server: string;
  port: number;
  // 通用拨号参数（Mihomo 各出站的通用 dialer 字段）
  tfo?: boolean;
  mptcp?: boolean;
  "ip-version"?: string;
  // 转换保真：解析器未映射/未识别的上游参数（原始字符串值），生成 YAML 时默认不透传；
  // 节点级警告（降级/近似映射时写），供导入结果提示用，同样不进 YAML。
  _rawQuery?: Record<string, string>;
  _warnings?: string[];
  // 为保持对上游订阅/YAML 的忠实性：允许携带未显式建模的额外字段（生成时会原样输出）
  [key: string]: unknown;
}

export interface EndpointOptionalNode {
  name: string;
  type: NodeType;
  server?: string;
  port?: number;
  [key: string]: unknown;
}

export interface SSNode extends BaseNode {
  type: "ss";
  cipher: string;
  password: string;
  udp?: boolean;
  "udp-over-tcp"?: boolean;
  "udp-over-tcp-version"?: number;
  tfo?: boolean;
  plugin?: string;
  "plugin-opts"?: Record<string, unknown>;
}

export interface SSRNode extends BaseNode {
  type: "ssr";
  cipher: string;
  password: string;
  protocol: string;
  "protocol-param"?: string;
  obfs: string;
  "obfs-param"?: string;
  udp?: boolean;
}

export interface VMessNode extends BaseNode {
  type: "vmess";
  uuid: string;
  alterId: number;
  cipher: string;
  "packet-encoding"?: string;
  "authenticated-length"?: boolean;
  "global-padding"?: boolean;
  udp?: boolean;
  tls?: boolean;
  "skip-cert-verify"?: boolean;
  servername?: string;
  "client-fingerprint"?: string;
  alpn?: string[];
  network?: "tcp" | "ws" | "h2" | "grpc" | "http";
  "http-opts"?: {
    method?: string;
    path?: string[];
    headers?: Record<string, string[]>;
  };
  "ws-opts"?: {
    path?: string;
    headers?: Record<string, string>;
  };
  "h2-opts"?: {
    host?: string[];
    path?: string;
  };
  "grpc-opts"?: {
    "grpc-service-name"?: string;
  };
  "reality-opts"?: {
    "public-key"?: string;
    "short-id"?: string;
    "spider-x"?: string;
    [key: string]: unknown;
  };
}

export interface XHttpDownloadSettings {
  path?: string;
  host?: string;
  headers?: Record<string, string>;
  [key: string]: unknown;
}

export interface XHttpReuseSettings {
  "max-concurrency"?: string;
  "max-connections"?: string;
  "c-max-reuse-times"?: string;
  "h-max-request-times"?: string;
  "h-max-reusable-secs"?: string;
  [key: string]: unknown;
}

export interface XHttpOpts {
  path?: string;
  host?: string;
  mode?: string;
  headers?: Record<string, string>;
  "no-grpc-header"?: boolean;
  "x-padding-bytes"?: string;
  "sc-max-each-post-bytes"?: number;
  "reuse-settings"?: XHttpReuseSettings;
  "download-settings"?: XHttpDownloadSettings;
  [key: string]: unknown;
}

export interface VLESSNode extends BaseNode {
  type: "vless";
  uuid: string;
  udp?: boolean;
  tls?: boolean;
  "skip-cert-verify"?: boolean;
  servername?: string;
  // REALITY/UTLS 指纹（vless reality 必需）
  "client-fingerprint"?: string;
  alpn?: string[];
  encryption?: string;
  "packet-encoding"?: string;
  network?: "tcp" | "ws" | "h2" | "grpc" | "http" | "xhttp";
  flow?: string;
  "http-opts"?: {
    method?: string;
    path?: string[];
    headers?: Record<string, string[]>;
  };
  "ws-opts"?: {
    path?: string;
    headers?: Record<string, string>;
  };
  "h2-opts"?: {
    host?: string[];
    path?: string;
  };
  "grpc-opts"?: {
    "grpc-service-name"?: string;
  };
  "xhttp-opts"?: XHttpOpts;
  "reality-opts"?: {
    "public-key"?: string;
    "short-id"?: string;
    [key: string]: unknown;
  };
}

export interface TrojanNode extends BaseNode {
  type: "trojan";
  password: string;
  udp?: boolean;
  sni?: string;
  "skip-cert-verify"?: boolean;
  alpn?: string[];
  network?: "tcp" | "ws" | "grpc";
  "ws-opts"?: {
    path?: string;
    headers?: Record<string, string>;
  };
  "grpc-opts"?: {
    "grpc-service-name"?: string;
  };
}

export interface AnyTLSNode extends BaseNode {
  type: "anytls";
  password: string;
  udp?: boolean;
  sni?: string;
  alpn?: string[];
  "skip-cert-verify"?: boolean;
  "client-fingerprint"?: string;
  "idle-session-check-interval"?: number;
  "idle-session-timeout"?: number;
  "min-idle-session"?: number;
  "padding-scheme"?: string;
}

export interface HysteriaNode extends BaseNode {
  type: "hysteria";
  protocol?: string;
  "auth-str"?: string;
  sni?: string;
  alpn?: string[];
  "skip-cert-verify"?: boolean;
  up?: string;
  down?: string;
  ports?: string;
  /** Mihomo hysteria v1 的 obfs 是 XPlus 混淆密码串（不是类型名）。 */
  obfs?: string;
  fingerprint?: string;
  ca?: string;
  "ca-str"?: string;
  "recv-window"?: number;
  "recv-window-conn"?: number;
  "disable-mtu-discovery"?: boolean;
  /** Mihomo hysteria v1 的 fast-open（QUIC 层），与通用 dialer 的 tfo 不同。 */
  "fast-open"?: boolean;
  "hop-interval"?: number;
  tfo?: boolean;
}

export interface Hysteria2Node extends BaseNode {
  type: "hysteria2";
  password: string;
  sni?: string;
  "skip-cert-verify"?: boolean;
  alpn?: string[];
  fingerprint?: string;
  /** Mihomo hysteria2 只认 salamander（其它值进 _rawQuery，不写进 YAML）。 */
  obfs?: string;
  "obfs-password"?: string;
  up?: string;
  down?: string;
  ports?: string;
  "hop-interval"?: number | string;
  ca?: string;
  "ca-str"?: string;
  cwnd?: number;
  "udp-mtu"?: number;
  "initial-stream-receive-window"?: number;
  "max-stream-receive-window"?: number;
  "initial-connection-receive-window"?: number;
  "max-connection-receive-window"?: number;
}

export interface TuicNode extends BaseNode {
  type: "tuic";
  uuid?: string;
  password?: string;
  token?: string;
  sni?: string;
  alpn?: string[];
  "congestion-controller"?: string;
  "udp-relay-mode"?: string;
  "max-udp-relay-packet-size"?: number;
  ip?: string;
  ipv6?: string;
  "request-timeout"?: number;
  "heartbeat-interval"?: number;
  "max-open-streams"?: number;
  "max-idle-time"?: number;
  tfo?: boolean;
  "reduce-rtt"?: boolean;
  "skip-cert-verify"?: boolean;
  "disable-sni"?: boolean;
}

export interface SocksNode extends BaseNode {
  type: "socks5" | "socks4";
  username?: string;
  password?: string;
  udp?: boolean;
  tls?: boolean;
  "skip-cert-verify"?: boolean;
  sni?: string;
}

export interface HttpNode extends BaseNode {
  type: "http" | "https";
  username?: string;
  password?: string;
  tls?: boolean;
  udp?: boolean;
  "skip-cert-verify"?: boolean;
  sni?: string;
  headers?: Record<string, string>;
}

export interface SshNode extends BaseNode {
  type: "ssh";
  username?: string;
  password?: string;
  "private-key"?: string;
  "private-key-passphrase"?: string;
  "host-key"?: string[];
}

export interface WireGuardNode extends BaseNode {
  type: "wireguard";
  "private-key": string;
  "public-key"?: string;
  "pre-shared-key"?: string;
  ip?: string;
  ipv6?: string;
  mtu?: number;
  keepalive?: number;
  reserved?: number[] | string;
  dns?: string[];
  peers?: Array<Record<string, unknown>>;
  "allowed-ips"?: string[];
  udp?: boolean;
}

export interface SnellNode extends BaseNode {
  type: "snell";
  psk: string;
  version?: number;
  "obfs-opts"?: {
    mode?: "http" | "tls";
    host?: string;
    path?: string;
    [key: string]: unknown;
  };
  udp?: boolean;
  reuse?: boolean;
  tfo?: boolean;
  "shadow-tls-version"?: number;
  "shadow-tls-sni"?: string;
  "shadow-tls-password"?: string;
}

export interface DirectNode extends EndpointOptionalNode {
  type: "direct";
  udp?: boolean;
}

export interface DnsNode extends EndpointOptionalNode {
  type: "dns";
  udp?: boolean;
}

export interface MieruNode extends BaseNode {
  type: "mieru";
  username?: string;
  password?: string;
  transport?: string;
  "port-range"?: string;
}

export interface MasqueNode extends BaseNode {
  type: "masque";
  username?: string;
  password?: string;
  tls?: boolean;
  "skip-cert-verify"?: boolean;
  sni?: string;
  alpn?: string[];
}

export interface SudokuNode extends BaseNode {
  type: "sudoku";
}

export interface RelayNode extends BaseNode {
  type: "relay";
  proxies: string[];
}

export type ParsedNode =
  | SSNode
  | SSRNode
  | VMessNode
  | VLESSNode
  | TrojanNode
  | AnyTLSNode
  | HysteriaNode
  | Hysteria2Node
  | TuicNode
  | WireGuardNode
  | SnellNode
  | DirectNode
  | DnsNode
  | MieruNode
  | MasqueNode
  | SudokuNode
  | SocksNode
  | HttpNode
  | SshNode
  | RelayNode
  | (BaseNode & { type: UnknownNodeType });

export interface ParseResult {
  nodes: ParsedNode[];
  errors: string[];
  /** 导入警告：未识别参数（"本节点有 N 个参数未被识别"）与降级/近似映射提示；成功解析的节点也可能带警告。 */
  warnings?: string[];
  totalParsed: number;
  totalFailed: number;
  totalWarnings?: number;
}

/**
 * 节点元信息（用于 UI 显示）
 */
export interface NodeMeta {
  region?: string;
  tags?: string[];
  latency?: number;
  isAvailable?: boolean;
}

export type NodeWithMeta = ParsedNode & {
  _meta?: NodeMeta;
};
