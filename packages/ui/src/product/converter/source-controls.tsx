"use client";

import { HelpCircle, Menu, Plus } from "lucide-react";
import type { ParsedNode } from "@subboost/core/types/node";
import { Button } from "@subboost/ui/components/ui/button";
import { ChoiceChip, ChoiceGroup } from "@subboost/ui/components/ui/choice-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@subboost/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverArrow,
  PopoverContent,
  PopoverTrigger,
} from "@subboost/ui/components/ui/popover";
import { cn } from "@subboost/ui/lib/utils";
import { getSubscriptionUserInfoDisplay } from "@subboost/ui/product/subscription/subscription-userinfo-display";
import {
  SourceHealthBadge,
  SourceHealthDetails,
} from "@subboost/ui/product/subscription/source-health-badge";
import type { SourceType, SubscriptionSource } from "@subboost/ui/store/config-store";
import { sourceTypeInfo } from "./source-type-info";

const sourceTypes = Object.keys(sourceTypeInfo) as SourceType[];

export function SourceTypeChoices({
  value,
  onChange,
  compact = false,
}: {
  value: SourceType;
  onChange: (type: SourceType) => void;
  compact?: boolean;
}) {
  return (
    <ChoiceGroup label="导入源类型" className={compact ? "gap-0.5" : "gap-1"}>
      {sourceTypes.map((type) => {
        const info = sourceTypeInfo[type];
        const Icon = info.icon;
        return (
          <ChoiceChip
            key={type}
            selected={value === type}
            onClick={() => onChange(type)}
            title={info.label}
            label={
              <>
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sr-only">{info.label}</span>
              </>
            }
            className={cn(
              "min-h-0 rounded border-0 p-1",
              value === type
                ? "bg-indigo-500/20 text-indigo-400"
                : "bg-transparent text-white/30 hover:bg-white/5 hover:text-white/50"
            )}
          />
        );
      })}
    </ChoiceGroup>
  );
}

export function SourceStatusPopover({
  source,
  nodes,
}: {
  source: SubscriptionSource;
  nodes: ParsedNode[];
}) {
  const userInfo = getSubscriptionUserInfoDisplay(source.subscriptionUserInfo, nodes);
  const hasUserInfo = Boolean(userInfo && (userInfo.traffic || userInfo.expire));
  // 已禁用的源：不参与抓取/合并，显示灰色“已禁用”徽章，不显示节点数/流量弹窗，
  // 避免用户误以为它还在工作。
  if (source.enabled === false) {
    return (
      <span
        className="whitespace-nowrap rounded-full border border-white/20 bg-white/5 px-2 py-0.5 text-xs font-semibold text-white/40"
        title="已禁用：保留配置，不参与抓取/合并"
      >
        已禁用
      </span>
    );
  }
  // 节点数为 0 或来源 id 丢失时 nodeCount 为 undefined，但只要源已解析、有流量
  // 信息或有健康记录就显示弹窗，避免“节点被过滤/数量为 0 后流量也看不见”，
  // 也避免失败的源连健康原因都看不到。
  if (!source.parsed && !hasUserInfo && !source.lastFetch) return null;

  return (
    <Popover>
      <div className="flex items-center gap-1.5">
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto gap-1 whitespace-nowrap rounded-full border border-green-500/50 bg-green-500/5 px-2 py-0.5 text-xs font-semibold text-green-300 hover:bg-green-500/10"
            title="查看流量/到期"
            aria-label="查看流量/到期"
          >
            ✓ {source.nodeCount !== undefined ? `${source.nodeCount} 节点` : "订阅信息"}
            <Menu className="h-3 w-3 text-green-300/70" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <SourceHealthBadge health={source.lastFetch} />
      </div>
      <PopoverContent side="bottom" align="start" className="w-[260px] bg-black/90 p-3">
        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-green-300" aria-hidden="true" />
            <p className="font-medium text-white">订阅信息</p>
          </div>
          {hasUserInfo && userInfo ? (
            <div className="space-y-1 text-white/60">
              {userInfo.traffic ? <p>已用流量：{userInfo.traffic}</p> : null}
              {userInfo.total ? <p>总流量：{userInfo.total}</p> : null}
              {userInfo.remaining ? <p>剩余流量：{userInfo.remaining}</p> : null}
              {userInfo.expire ? <p>到期时间：{userInfo.expire}</p> : null}
              {userInfo.usagePercent !== null && userInfo.usagePercent !== undefined ? (
                <div className="space-y-1 pt-1">
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-white/10"
                    role="progressbar"
                    aria-valuenow={userInfo.usagePercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="流量已用占比"
                  >
                    <div
                      className="h-full rounded-full bg-green-400"
                      style={{ width: `${userInfo.usagePercent}%` }}
                    />
                  </div>
                  <p>已用 {userInfo.usagePercent}%</p>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="leading-relaxed text-white/60">暂无已用流量/到期时间信息</p>
          )}
          <div className="border-t border-white/10 pt-2">
            <SourceHealthDetails health={source.lastFetch} />
          </div>
        </div>
        <PopoverArrow className="fill-black/90" />
      </PopoverContent>
    </Popover>
  );
}

export function AddSourceMenu({
  open,
  onOpenChange,
  onAdd,
  compact = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (type: SourceType) => void;
  compact?: boolean;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(
            "w-full border-dashed border-white/20 text-xs text-white/50 hover:border-white/30 hover:text-white/70",
            compact ? "h-7" : "h-8"
          )}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          添加订阅/节点源
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[var(--radix-dropdown-menu-trigger-width)] border-white/10 bg-[#1a1a1a] text-white">
        {sourceTypes.map((type) => {
          const info = sourceTypeInfo[type];
          const Icon = info.icon;
          return (
            <DropdownMenuItem
              key={type}
              onSelect={() => onAdd(type)}
              className={cn("gap-3 focus:bg-white/5 focus:text-white", compact ? "py-2" : "py-2.5")}
            >
              <Icon className="h-4 w-4 text-indigo-400" aria-hidden="true" />
              <span>
                <span className="block text-xs font-medium text-white">{info.label}</span>
                {!compact ? <span className="block text-[10px] text-white/40">{info.description}</span> : null}
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
