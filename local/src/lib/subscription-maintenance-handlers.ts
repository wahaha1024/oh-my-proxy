import { withCurrentAdmin } from "@local/lib/api-auth";
import { LOCAL_JSON_BODY_LIMITS, apiError, json, jsonBodyError, readJsonBody } from "@local/lib/http";
import { getSubscription } from "@local/lib/subscription-service";
import {
  MaintenanceError,
  getSubscriptionGroup,
  getSubscriptionSource,
  patchSubscriptionGroup,
  patchSubscriptionRules,
  patchSubscriptionSettings,
  patchSubscriptionSource,
  refreshSubscriptionSource,
  renameSubscriptionNodes,
} from "./subscription-maintenance";

/**
 * 订阅维护 API 的路由处理器：薄层——只做鉴权、读 body、调服务、转错误。
 * 与 subscription-route-handlers.ts 的风格一致。
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function maintenanceErrorResponse(error: unknown): Response {
  if (error instanceof MaintenanceError) {
    return apiError(error.message, error.code, error.status);
  }
  return apiError(error instanceof Error ? error.message : "Invalid request.", "BAD_REQUEST", 400);
}

export async function getMaintenanceSourceResponse(id: string, sourceId: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const source = await getSubscriptionSource(admin.id, id, sourceId);
    if (!source) return apiError("Source not found.", "NOT_FOUND", 404);
    return json({ source });
  });
}

export async function patchMaintenanceSourceResponse(
  request: Request,
  id: string,
  sourceId: string,
): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const parsed = await readJsonBody(request, LOCAL_JSON_BODY_LIMITS.small);
    if (!parsed.ok) return jsonBodyError(parsed);
    try {
      const source = await patchSubscriptionSource(admin.id, id, sourceId, parsed.value);
      if (!source) return apiError("Source not found.", "NOT_FOUND", 404);
      return json({ source });
    } catch (error) {
      return maintenanceErrorResponse(error);
    }
  });
}

export async function refreshMaintenanceSourceResponse(id: string, sourceId: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const result = await refreshSubscriptionSource(admin.id, id, sourceId);
    if (!result) return apiError("Source not found.", "NOT_FOUND", 404);
    if (!result.ok) {
      return json({ ok: false, error: result.error, code: result.code, source: result.source }, result.status);
    }
    return json(result);
  });
}

export async function getMaintenanceGroupResponse(id: string, groupId: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const group = await getSubscriptionGroup(admin.id, id, groupId);
    if (!group) return apiError("Proxy group not found.", "NOT_FOUND", 404);
    return json({ group });
  });
}

export async function patchMaintenanceGroupResponse(
  request: Request,
  id: string,
  groupId: string,
): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const parsed = await readJsonBody(request, LOCAL_JSON_BODY_LIMITS.small);
    if (!parsed.ok) return jsonBodyError(parsed);
    try {
      const group = await patchSubscriptionGroup(admin.id, id, groupId, parsed.value);
      if (!group) return apiError("Proxy group not found.", "NOT_FOUND", 404);
      return json({ group });
    } catch (error) {
      return maintenanceErrorResponse(error);
    }
  });
}

export async function renameMaintenanceNodesResponse(request: Request, id: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const parsed = await readJsonBody(request, LOCAL_JSON_BODY_LIMITS.small);
    if (!parsed.ok) return jsonBodyError(parsed);
    try {
      const result = await renameSubscriptionNodes(admin.id, id, parsed.value);
      if (!result) return apiError("Subscription not found.", "NOT_FOUND", 404);
      return json(result);
    } catch (error) {
      return maintenanceErrorResponse(error);
    }
  });
}

export async function getMaintenanceRulesResponse(id: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    // 规则直接从订阅详情读：GET /api/subscriptions/[id] 的 config 已包含
    // customRules / customRuleSets / builtinRuleEdits / enabledRules / ruleOrder，
    // 这里只做订阅存在性校验并把五个字段拎出来。
    const detail = await getSubscription(admin.id, id);
    if (!detail) return apiError("Subscription not found.", "NOT_FOUND", 404);
    const config = detail.config;
    return json({
      customRules: Array.isArray(config.customRules) ? config.customRules : [],
      customRuleSets: Array.isArray(config.customRuleSets) ? config.customRuleSets : [],
      builtinRuleEdits: isRecord(config.builtinRuleEdits) ? config.builtinRuleEdits : {},
      enabledRules: Array.isArray(config.enabledRules) ? config.enabledRules : [],
      ruleOrder: Array.isArray(config.ruleOrder) ? config.ruleOrder : [],
    });
  });
}

export async function patchMaintenanceRulesResponse(request: Request, id: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const parsed = await readJsonBody(request, LOCAL_JSON_BODY_LIMITS.small);
    if (!parsed.ok) return jsonBodyError(parsed);
    try {
      const rules = await patchSubscriptionRules(admin.id, id, parsed.value);
      if (!rules) return apiError("Subscription not found.", "NOT_FOUND", 404);
      return json(rules);
    } catch (error) {
      return maintenanceErrorResponse(error);
    }
  });
}

export async function getMaintenanceSettingsResponse(id: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const detail = await getSubscription(admin.id, id);
    if (!detail) return apiError("Subscription not found.", "NOT_FOUND", 404);
    return json({
      autoUpdateInterval: detail.autoUpdateInterval,
      smartNodeMatchingEnabled: detail.config.smartNodeMatchingEnabled !== false,
    });
  });
}

export async function patchMaintenanceSettingsResponse(request: Request, id: string): Promise<Response> {
  return withCurrentAdmin(async (admin) => {
    const parsed = await readJsonBody(request, LOCAL_JSON_BODY_LIMITS.small);
    if (!parsed.ok) return jsonBodyError(parsed);
    try {
      const settings = await patchSubscriptionSettings(admin.id, id, parsed.value);
      if (!settings) return apiError("Subscription not found.", "NOT_FOUND", 404);
      return json(settings);
    } catch (error) {
      return maintenanceErrorResponse(error);
    }
  });
}
