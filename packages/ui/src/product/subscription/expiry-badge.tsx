import { cn } from "@subboost/ui/lib/utils";

/**
 * 订阅到期提示（“我的订阅”列表用）。
 *
 * 输入为秒级 UTC 时间戳（config.sources[].subscriptionUserInfo.expire /
 * 列表接口 serializeSubscriptionSummaryData 输出的 expire，即各源最早到期）。
 * 剩余天数按本地自然日算：到期日所在自然日 - 今天；不足一天按一天算，
 * 因此同一天内到期显示“今天到期”，明天到期显示“1 天后到期”。
 */

export type ExpiryBadgeState =
  | { status: "expiring"; daysLeft: number }
  | { status: "today" }
  | { status: "expired"; daysOverdue: number };

export const EXPIRY_REMINDER_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
// 与 packages/core/src/subscription/subscription-userinfo.ts 的校验口径一致。
const MIN_EXPIRE_TIMESTAMP_SECONDS = 946684800; // 2000-01-01
const MAX_EXPIRE_TIMESTAMP_SECONDS = 253402300799; // 9999-12-31

/**
 * 把秒/毫秒级 expire 归一化为秒级时间戳；无效值返回 undefined。
 * 与 core 的 normalizeExpireTimestampSeconds 同口径（该函数未导出，这里复刻）。
 */
export function normalizeExpireTimestampSeconds(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  const integer = Math.floor(value);
  if (integer > MIN_EXPIRE_TIMESTAMP_SECONDS && integer <= MAX_EXPIRE_TIMESTAMP_SECONDS) return integer;
  if (
    integer > MIN_EXPIRE_TIMESTAMP_SECONDS * 1000 &&
    integer <= MAX_EXPIRE_TIMESTAMP_SECONDS * 1000
  ) {
    return Math.floor(integer / 1000);
  }
  return undefined;
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function formatLocalDate(expireSeconds: number): string {
  const d = new Date(expireSeconds * 1000);
  if (Number.isNaN(d.getTime())) return "-";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * 计算到期提示状态。返回 null 表示无需提醒：
 * 无有效到期时间，或到期日在 3 天之后。
 */
export function getExpiryBadgeState(
  expire: unknown,
  now: Date = new Date()
): { state: ExpiryBadgeState; expireSeconds: number } | null {
  const expireSeconds = normalizeExpireTimestampSeconds(expire);
  if (expireSeconds === undefined) return null;
  const expireMs = expireSeconds * 1000;
  const nowMs = now.getTime();

  if (expireMs <= nowMs) {
    // 已过期：按已过去的整天数 + 1 计，刚过期也算“已过期 1 天”，不出现“0 天”。
    const daysOverdue = Math.floor((nowMs - expireMs) / DAY_MS) + 1;
    return { state: { status: "expired", daysOverdue }, expireSeconds };
  }

  const daysLeft = Math.round((startOfLocalDay(new Date(expireMs)) - startOfLocalDay(now)) / DAY_MS);
  if (daysLeft <= 0) return { state: { status: "today" }, expireSeconds };
  if (daysLeft <= EXPIRY_REMINDER_DAYS) return { state: { status: "expiring", daysLeft }, expireSeconds };
  return null;
}

export function ExpiryBadge({
  expire,
  now,
  className,
}: {
  expire?: unknown;
  now?: Date;
  className?: string;
}) {
  const resolved = getExpiryBadgeState(expire, now);
  if (!resolved) return null;
  const { state, expireSeconds } = resolved;

  const label =
    state.status === "expired"
      ? `已过期 ${state.daysOverdue} 天`
      : state.status === "today"
        ? "今天到期"
        : `${state.daysLeft} 天后到期`;

  // 已过期 / 今天到期用红色，3 天内用琥珀色；其余情况不渲染。
  const tone =
    state.status === "expired" || state.status === "today"
      ? "border-red-500/40 bg-red-500/10 text-red-400"
      : "border-amber-500/40 bg-amber-500/10 text-amber-300";

  return (
    <span
      title={`到期时间：${formatLocalDate(expireSeconds)}`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
        tone,
        className
      )}
    >
      {label}
    </span>
  );
}
