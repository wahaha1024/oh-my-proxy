import {
  getMaintenanceSourceResponse,
  patchMaintenanceSourceResponse,
} from "@local/lib/subscription-maintenance-handlers";

type RouteContext = {
  params: Promise<{ id: string; sourceId: string }>;
};

export async function GET(_request: Request, { params }: RouteContext) {
  const { id, sourceId } = await params;
  return getMaintenanceSourceResponse(id, sourceId);
}

export async function PATCH(request: Request, { params }: RouteContext) {
  const { id, sourceId } = await params;
  return patchMaintenanceSourceResponse(request, id, sourceId);
}
