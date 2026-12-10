import { refreshMaintenanceSourceResponse } from "@local/lib/subscription-maintenance-handlers";

type RouteContext = {
  params: Promise<{ id: string; sourceId: string }>;
};

export async function POST(_request: Request, { params }: RouteContext) {
  const { id, sourceId } = await params;
  return refreshMaintenanceSourceResponse(id, sourceId);
}
