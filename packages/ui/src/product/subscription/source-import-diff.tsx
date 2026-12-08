import * as React from "react";
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import type { SourceImportDiff } from "@subboost/core/subscription/source-node-refresh";
import { cn } from "@subboost/ui/lib/utils";

/**
 * 导入差异对比展示（Wave 2 E，分析报告第 10 项）。
 *
 * 纯展示组件，不读 store、不挂载到现有页面——由总负责人统一挂载。
 * 建议挂载位置：导入完成后显示结果的地方，例如
 * - 高级模式 input-section 附近（源编辑器下方，SourceStatusPopover 旁边），或
 * - 源列表中该源的行内（有 lastSourceImportDiffs[sourceId] 时才出现）。
 * 挂载时传入：diff = useConfigStore((s) => s.lastSourceImportDiffs?.[sourceId])、
 * hasSnapshot = Boolean(useConfigStore((s) => s.previousNodesSnapshot?.[sourceId]))、
 * onRollback = () => useConfigStore.getState().rollbackSourceToPreviousSnapshot(sourceId)。
 * 注意：lastSourceImportDiffs / previousNodesSnapshot 正式进 ConfigState 类型
 * 与保存/加载接线之前，上面两个 selector 需先按 source-actions.ts 里
 * SourceImportDiffStoreState 的说明接好（见该文件顶部的注释）。
 */

export type SourceImportDiffProps = {
  /** 最近一次导入的差异摘要；没有（null/undefined）时不渲染任何内容。 */
  diff?: SourceImportDiff | null;
  /** 源的展示名（可选，不传则只显示“本次导入”）。 */
  sourceName?: string;
  /** 是否有上一版快照；没有时回滚按钮不可用。 */
  hasSnapshot: boolean;
  /** 正在回滚时按钮显示“回滚中…”并禁用。 */
  rollingBack?: boolean;
  /** 点击“回滚到上一版”时的回调；不传则不渲染按钮。 */
  onRollback?: () => void;
  className?: string;
  /**
   * 详情（新增/删除/修改名单）默认是否展开；默认收起，避免长名单一直占位。
   * 新一次导入（takenAt 变化）时恢复为该默认值。
   */
  defaultExpanded?: boolean;
};

const MAX_SHOWN_NAMES = 10;

function NameList({ label, names }: { label: string; names: string[] }) {
  if (names.length === 0) return null;
  const shown = names.slice(0, MAX_SHOWN_NAMES);
  const rest = names.length - shown.length;
  return (
    <div>
      <span>
        {label}（{names.length}）：
      </span>
      <span>{shown.join("、")}</span>
      {rest > 0 ? <span>等 {rest} 个</span> : null}
    </div>
  );
}

export function SourceImportDiff({
  diff,
  sourceName,
  hasSnapshot,
  rollingBack = false,
  onRollback,
  className,
  defaultExpanded = false,
}: SourceImportDiffProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [dismissed, setDismissed] = useState(false);
  const takenAt = diff?.takenAt;
  // 新一次导入时恢复默认展开状态并重新显示（之前的手动收起/关闭不带到新导入）。
  useEffect(() => {
    setExpanded(defaultExpanded);
    setDismissed(false);
  }, [takenAt, defaultExpanded]);

  if (!diff || dismissed) return null;

  const total = diff.added + diff.removed + diff.modified;
  const hasNames = total > 0;
  const title = sourceName ? `本次导入「${sourceName}」` : "本次导入";

  return (
    <section
      aria-label="导入差异"
      className={cn("rounded-lg border px-3 py-2 text-sm", className)}
    >
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1">
          {title}：新增 {diff.added} 个、删除 {diff.removed} 个、修改 {diff.modified} 个
          {total === 0 ? "（无变化）" : ""}
        </p>
        {hasNames ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="shrink-0 rounded px-1 py-0.5 text-xs text-white/70 transition-colors hover:text-white"
          >
            {expanded ? (
              <span className="inline-flex items-center gap-0.5">
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                收起详情
              </span>
            ) : (
              <span className="inline-flex items-center gap-0.5">
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                展开详情
              </span>
            )}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="关闭导入差异"
          title="关闭"
          className="shrink-0 rounded p-0.5 text-white/50 transition-colors hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      {expanded && hasNames ? (
        <div>
          <NameList label="新增" names={diff.addedNames} />
          <NameList label="删除" names={diff.removedNames} />
          <NameList label="修改" names={diff.modifiedNames} />
        </div>
      ) : null}
      {onRollback ? (
        <button
          type="button"
          disabled={!hasSnapshot || rollingBack}
          onClick={onRollback}
          title={hasSnapshot ? "把该源的节点恢复到上一版快照" : "没有上一版快照，无法回滚"}
        >
          {rollingBack ? "回滚中…" : "回滚到上一版"}
        </button>
      ) : null}
      {!hasSnapshot ? <p>没有上一版快照，无法回滚。</p> : null}
    </section>
  );
}
