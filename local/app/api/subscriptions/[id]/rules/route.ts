import {
  getMaintenanceRulesResponse,
  patchMaintenanceRulesResponse,
} from "@local/lib/subscription-maintenance-handlers";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, { params }: RouteContext) {
  const { id } = await params;
  return getMaintenanceRulesResponse(id);
}

export async function PATCH(request: Request, { params }: RouteContext) {
  const { id } = await params;
  return patchMaintenanceRulesResponse(request, id);
}
