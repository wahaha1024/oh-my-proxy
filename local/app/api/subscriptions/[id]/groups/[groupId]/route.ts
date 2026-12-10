import {
  getMaintenanceGroupResponse,
  patchMaintenanceGroupResponse,
} from "@local/lib/subscription-maintenance-handlers";

type RouteContext = {
  params: Promise<{ id: string; groupId: string }>;
};

export async function GET(_request: Request, { params }: RouteContext) {
  const { id, groupId } = await params;
  return getMaintenanceGroupResponse(id, groupId);
}

export async function PATCH(request: Request, { params }: RouteContext) {
  const { id, groupId } = await params;
  return patchMaintenanceGroupResponse(request, id, groupId);
}
