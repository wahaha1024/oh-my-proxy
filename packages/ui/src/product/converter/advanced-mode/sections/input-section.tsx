"use client";

import { useState } from "react";
import { AlertCircle, AlertTriangle, Check, Eye, EyeOff, Loader2, Maximize2, Server, X, ChevronUp, ChevronDown } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { Input } from "@subboost/ui/components/ui/input";
import { Textarea } from "@subboost/ui/components/ui/textarea";
import { cn } from "@subboost/ui/lib/utils";
import { buildSourceDisplayLabel } from "@subboost/ui/product/converter/source-display-label";
import { AddSourceMenu, SourceStatusPopover, SourceTypeChoices } from "@subboost/ui/product/converter/source-controls";
import { SourceImportDiff } from "@subboost/ui/product/subscription/source-import-diff";
import { useConfigStore } from "@subboost/ui/store/config-store";
import { useSubscriptionSourcesController } from "@subboost/ui/product/converter/use-subscription-sources-controller";
import { sourceTypeInfo } from "../constants";
import { SectionHeader } from "../section-header";
import { SubscriptionImportErrorBadge } from "@subboost/ui/product/converter/subscription-import-error";
import { InputSourceEditorDialog } from "./input-source-editor-dialog";

export function InputSection({
  isExpanded,
  onToggle,
}: {
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const {
    addSource,
    closeExpandedSourceEditor,
    error: globalError,
    warnings: globalWarnings,
    expandedSource,
    expandedSourcePreviewName,
    handleImportSource,
    moveSource,
    nodesBySourceId,
    removeSource,
    setExpandedSourceId,
    setShowAddMenu,
    showAddMenu,
    sources,
    toggleSourceEnabled,
    updateSource,
    updateSourceMeta,
    updateSourceType,
  } = useSubscriptionSourcesController({ mode: "advanced" });
  const sourceCount = sources.length;
  // 导入差异与回滚（Wave 2 E）：最近一次导入的差异摘要按源 id 存，行内展示。
  // 防御性默认值：旧快照/部分 mock 的 store 可能没有这三个字段。
  const configStore = useConfigStore();
  const lastSourceImportDiffs = configStore.lastSourceImportDiffs ?? {};
  const previousNodesSnapshot = configStore.previousNodesSnapshot ?? {};
  const rollbackSourceToPreviousSnapshot =
    configStore.rollbackSourceToPreviousSnapshot ?? (() => ({ restoredCount: 0, hasSnapshot: false }));
  const [rollingBackSourceId, setRollingBackSourceId] = useState<string | null>(null);

  return (
    <div>
      <SectionHeader
        icon={Server}
        title="节点导入"
        isExpanded={isExpanded}
        onToggle={onToggle}
        badge={
          sourceCount > 0 && (
            <Badge variant="outline" className="ml-auto border-blue-500/50 bg-blue-500/10 text-blue-300">
              {sourceCount} 个导入源
            </Badge>
          )
        }
      />

      {isExpanded && (
        <div className="mt-2 space-y-2 pl-6">
          {sources.map((source, index) => {
            const typeInfo = sourceTypeInfo[source.type];
            const sourceDisplayLabel = buildSourceDisplayLabel({
              typeLabel: typeInfo.label,
              tag: source.tag,
              order: index + 1,
              total: sources.length,
            });
            const sourceNodes = nodesBySourceId.get(source.id) ?? [];
            const isDisabled = source.enabled === false;
            return (
              <div key={source.id} className={cn("space-y-1", isDisabled && "opacity-50")}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <SourceTypeChoices
                      value={source.type}
                      onChange={(type) => updateSourceType(source.id, type)}
                      compact
                    />
                    <span className="text-xs text-white/50">
                      {sourceDisplayLabel}
                    </span>
                    <SourceStatusPopover source={source} nodes={sourceNodes} />
                    <Input
                      value={source.nodePrefix ?? ""}
                      onChange={(event) => updateSourceMeta(source.id, { nodePrefix: event.target.value })}
                      placeholder="节点前缀"
                      aria-label="节点前缀"
                      title="节点名前缀（可选，留空不添加）"
                      disabled={isDisabled}
                      className="h-6 w-28 text-xs"
                    />
                    {(source.errorInfo || source.error) && (
                      <SubscriptionImportErrorBadge errorInfo={source.errorInfo} errorMessage={source.error} />
                    )}
                  </div>
                  <div className="flex items-center gap-0.5">
                    <div className="flex flex-col">
                      <IconButton
                        label="上移"
                        variant="ghost"
                        onClick={() => moveSource(source.id, "up")}
                        disabled={index <= 0}
                        className="flex h-3.5 w-4 items-center justify-center text-white/30 transition-colors hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        <ChevronUp className="h-2.5 w-2.5" aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label="下移"
                        variant="ghost"
                        onClick={() => moveSource(source.id, "down")}
                        disabled={index >= sources.length - 1}
                        className="flex h-3.5 w-4 items-center justify-center text-white/30 transition-colors hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        <ChevronDown className="h-2.5 w-2.5" aria-hidden="true" />
                      </IconButton>
                    </div>
                    <IconButton
                      label="高级编辑"
                      variant="ghost"
                      onClick={() => setExpandedSourceId(source.id)}
                      className="h-6 w-6 rounded p-1 text-white/30 hover:bg-white/5 hover:text-white/50"
                    >
                      <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={source.parsing ? "导入中" : source.parsed ? "重新导入" : "导入此源"}
                      variant="ghost"
                      onClick={() => void handleImportSource(source.id)}
                      disabled={!source.content.trim() || source.parsing || isDisabled}
                      className={cn(
                        "h-6 w-6 rounded p-1 transition-colors disabled:opacity-100",
                        source.parsing
                          ? "text-indigo-400"
                          : source.parsed
                            ? "text-green-400 hover:text-green-300"
                            : source.content.trim()
                              ? "text-white/50 hover:text-indigo-400 hover:bg-indigo-500/10"
                              : "text-white/50 cursor-not-allowed"
                      )}
                      title={source.parsing ? "导入中..." : source.parsed ? "重新导入" : "导入此源"}
                    >
                      {source.parsing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </IconButton>
                    <IconButton
                      label={isDisabled ? "重新启用此源" : "禁用此源"}
                      variant="ghost"
                      onClick={() => void toggleSourceEnabled(source.id)}
                      className="h-6 w-6 rounded p-1 text-white/50 transition-colors hover:text-amber-300"
                      title={isDisabled ? "重新启用" : "禁用此源（保留配置，不参与抓取/合并）"}
                    >
                      {isDisabled ? (
                        <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </IconButton>
                    {sources.length > 1 && (
                      <IconButton
                        label="删除导入源"
                        variant="ghost"
                        onClick={() => removeSource(source.id)}
                        className="h-6 w-6 rounded p-1 text-white/50 transition-colors hover:text-red-400"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </IconButton>
                    )}
                  </div>
                </div>
                {source.type === "url" ? (
                  <Input
                    value={source.content}
                    onChange={(e) => updateSource(source.id, e.target.value)}
                    placeholder={typeInfo.placeholder}
                    disabled={isDisabled}
                    className="text-xs h-8"
                  />
                ) : (
                  <Textarea
                    value={source.content}
                    onChange={(e) => updateSource(source.id, e.target.value)}
                    placeholder={typeInfo.placeholder}
                    disabled={isDisabled}
                    className="text-xs resize-none min-h-[60px]"
                  />
                )}
                {/* 最近一次导入的差异（Wave 2 E）：有差异摘要时显示，支持回滚到上一版快照。 */}
                {lastSourceImportDiffs[source.id] ? (
                  <SourceImportDiff
                    diff={lastSourceImportDiffs[source.id]}
                    sourceName={sourceDisplayLabel}
                    hasSnapshot={Boolean(previousNodesSnapshot[source.id])}
                    rollingBack={rollingBackSourceId === source.id}
                    onRollback={() => {
                      setRollingBackSourceId(source.id);
                      try {
                        rollbackSourceToPreviousSnapshot(source.id);
                      } finally {
                        setRollingBackSourceId(null);
                      }
                    }}
                  />
                ) : null}
              </div>
            );
          })}
          {globalError && (
            <div className="flex items-center gap-2 text-xs text-red-400">
              <AlertCircle className="h-3.5 w-3.5" />
              <span className="break-all">{globalError}</span>
            </div>
          )}
          {globalWarnings.length > 0 && (
            <div className="space-y-1 rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1.5 text-xs text-amber-300">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>导入提示（{globalWarnings.length} 条）：部分参数未被识别或已按近似方式处理，节点已保留</span>
              </div>
              <ul className="space-y-0.5 pl-5">
                {globalWarnings.slice(0, 5).map((warning) => (
                  <li key={warning} className="break-all list-disc">
                    {warning}
                  </li>
                ))}
              </ul>
              {globalWarnings.length > 5 && (
                <div className="pl-5 text-amber-400/80">还有 {globalWarnings.length - 5} 条提示未展开</div>
              )}
            </div>
          )}
          <AddSourceMenu open={showAddMenu} onOpenChange={setShowAddMenu} onAdd={addSource} compact />
        </div>
      )}

      <InputSourceEditorDialog
        source={expandedSource}
        previewName={expandedSourcePreviewName}
        onClose={closeExpandedSourceEditor}
        onUpdateContent={updateSource}
        onUpdateMeta={updateSourceMeta}
      />
    </div>
  );
}
