import {
  getMaintenanceSettingsResponse,
  patchMaintenanceSettingsResponse,
} from "@local/lib/subscription-maintenance-handlers";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, { params }: RouteContext) {
  const { id } = await params;
  return getMaintenanceSettingsResponse(id);
}

export async function PATCH(request: Request, { params }: RouteContext) {
  const { id } = await params;
  return patchMaintenanceSettingsResponse(request, id);
}
