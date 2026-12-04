import { cn } from "@subboost/ui/lib/utils";

/**
 * 订阅源健康徽章与详情（Wave 2 D 路：源健康状态与刷新诊断）。
 *
 * 输入是服务端 `SavedSource.lastFetch`（见
 * packages/server-core/src/subscription/source-health.ts 的 SourceFetchHealth），
 * 这里用结构相同的本地类型接收，避免 UI 直接依赖 server-core。
 *
 * 本文件只负责展示，不挂载到任何页面。挂载建议见文件底注释与回报：
 * 挂到 packages/ui/src/product/converter/source-controls.tsx 的
 * SourceStatusPopover 里（触发按钮旁放 Badge，弹窗内放 Details）。
 */

export type SourceHealthStatus = "healthy" | "failed" | "never_fetched";

/** 与服务端 SourceFetchHealth 结构一致；字段缺失时按“未知”处理，不抛错。 */
export type SourceHealthInput = {
  status: "healthy" | "failed";
  lastFetchedAt: number;
  httpStatus?: number;
  durationMs?: number;
  nodeCount?: number;
  nodeCountChange?: number;
  error?: string;
  errorCategory?: string;
  suggestion?: string;
};

export function getSourceHealthStatus(health: unknown): SourceHealthStatus {
  if (!health || typeof health !== "object") return "never_fetched";
  const status = (health as { status?: unknown }).status;
  if (status === "failed") return "failed";
  if (status === "healthy") return "healthy";
  return "never_fetched";
}

/**
 * 归一化服务端 / 配置里读回的 lastFetch：只保留已知字段，形状非法时返回 undefined。
 * 与服务端 normalizeSourceFetchHealth 同口径（UI 不直接依赖 server-core，故这里另有一份）。
 * 供编辑器加载（rebuildSourcesFromConfig）与保存（use-subscription-link）共用。
 */
export function normalizeSourceHealthInput(value: unknown): SourceHealthInput | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.status !== "healthy" && record.status !== "failed") return undefined;
  if (typeof record.lastFetchedAt !== "number" || !Number.isFinite(record.lastFetchedAt) || record.lastFetchedAt <= 0) {
    return undefined;
  }
  const out: SourceHealthInput = {
    status: record.status,
    lastFetchedAt: record.lastFetchedAt,
  };
  if (typeof record.httpStatus === "number" && Number.isFinite(record.httpStatus)) out.httpStatus = record.httpStatus;
  if (typeof record.durationMs === "number" && Number.isFinite(record.durationMs) && record.durationMs >= 0) {
    out.durationMs = record.durationMs;
  }
  if (typeof record.nodeCount === "number" && Number.isFinite(record.nodeCount) && record.nodeCount >= 0) {
    out.nodeCount = record.nodeCount;
  }
  if (typeof record.nodeCountChange === "number" && Number.isFinite(record.nodeCountChange)) {
    out.nodeCountChange = record.nodeCountChange;
  }
  if (typeof record.error === "string" && record.error.trim()) out.error = record.error.trim().slice(0, 500);
  if (typeof record.errorCategory === "string" && record.errorCategory.trim()) {
    out.errorCategory = record.errorCategory.trim();
  }
  if (typeof record.suggestion === "string" && record.suggestion.trim()) {
    out.suggestion = record.suggestion.trim().slice(0, 500);
  }
  return out;
}

export function formatSourceHealthLabel(status: SourceHealthStatus): string {
  if (status === "healthy") return "在线";
  if (status === "failed") return "异常";
  return "从未抓取";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatLastFetchedAt(value: unknown, now: Date = new Date()): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const absolute = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours()
  )}:${pad2(date.getMinutes())}`;
  const diffMs = now.getTime() - value;
  if (diffMs < 0 || diffMs >= 24 * 60 * 60 * 1000) return absolute;
  if (diffMs < 60 * 1000) return `${absolute}（刚刚）`;
  if (diffMs < 60 * 60 * 1000) return `${absolute}（${Math.floor(diffMs / 60000)} 分钟前）`;
  return `${absolute}（${Math.floor(diffMs / 3600000)} 小时前）`;
}

export function formatSourceHealthDuration(durationMs: unknown): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return null;
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`;
  return `${(durationMs / 1000).toFixed(1)} s`;
}

export function formatNodeCountChange(change: unknown): string | null {
  if (typeof change !== "number" || !Number.isFinite(change)) return null;
  if (change > 0) return `+${change}`;
  if (change < 0) return `${change}`;
  return "不变";
}

const BADGE_TONE: Record<SourceHealthStatus, string> = {
  healthy: "border-green-500/50 bg-green-500/5 text-green-300",
  failed: "border-red-500/50 bg-red-500/5 text-red-400",
  never_fetched: "border-white/20 bg-white/5 text-white/50",
};

const DOT_TONE: Record<SourceHealthStatus, string> = {
  healthy: "bg-green-400",
  failed: "bg-red-400",
  never_fetched: "bg-white/40",
};

/**
 * 源健康徽章：在线 / 异常 / 从未抓取。
 * 失败时 title 里带可读原因，方便在源列表 hover 查看。
 */
export function SourceHealthBadge({
  health,
  className,
}: {
  health?: SourceHealthInput | null;
  className?: string;
}) {
  const status = getSourceHealthStatus(health);
  const label = formatSourceHealthLabel(status);
  const title =
    status === "failed" && health?.error
      ? `最近刷新失败：${health.error}`
      : status === "healthy" && typeof health?.nodeCount === "number"
        ? `最近刷新成功，共 ${health.nodeCount} 个节点`
        : status === "never_fetched"
          ? "该源尚未抓取过"
          : undefined;

  return (
    <span
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
        BADGE_TONE[status],
        className
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", DOT_TONE[status])} aria-hidden="true" />
      {label}
    </span>
  );
}

/**
 * 源健康详情：放在 SourceStatusPopover 弹窗内的“最近刷新”区块。
 * 无健康记录时显示一行“从未抓取”，不渲染空区块。
 */
export function SourceHealthDetails({
  health,
  now,
  className,
}: {
  health?: SourceHealthInput | null;
  now?: Date;
  className?: string;
}) {
  const status = getSourceHealthStatus(health);
  if (status === "never_fetched") {
    return (
      <div className={cn("space-y-1 text-white/60", className)}>
        <p className="font-medium text-white">最近刷新</p>
        <p>从未抓取</p>
      </div>
    );
  }
  if (!health) return null;

  const lastFetchedAt = formatLastFetchedAt(health.lastFetchedAt, now);
  const duration = formatSourceHealthDuration(health.durationMs);
  const change = formatNodeCountChange(health.nodeCountChange);
  const nodeCountText =
    typeof health.nodeCount === "number"
      ? change === null
        ? `${health.nodeCount} 个节点`
        : `${health.nodeCount} 个节点（${change}）`
      : null;

  return (
    <div className={cn("space-y-1 text-white/60", className)}>
      <p className="font-medium text-white">最近刷新</p>
      {lastFetchedAt ? <p>抓取时间：{lastFetchedAt}</p> : null}
      {duration ? <p>耗时：{duration}</p> : null}
      {typeof health.httpStatus === "number" ? <p>HTTP 状态：{health.httpStatus}</p> : null}
      {nodeCountText ? <p>节点数：{nodeCountText}</p> : null}
      {status === "failed" && health.error ? (
        <p className="leading-relaxed text-red-300/90">失败原因：{health.error}</p>
      ) : null}
      {status === "failed" && health.suggestion ? (
        <p className="leading-relaxed">建议：{health.suggestion}</p>
      ) : null}
    </div>
  );
}
