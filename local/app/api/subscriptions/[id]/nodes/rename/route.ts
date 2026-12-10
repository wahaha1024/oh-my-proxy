import { renameMaintenanceNodesResponse } from "@local/lib/subscription-maintenance-handlers";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(request: Request, { params }: RouteContext) {
  const { id } = await params;
  return renameMaintenanceNodesResponse(request, id);
}
