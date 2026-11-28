import { env } from "cloudflare:workers";
import { SignJWT } from "jose";

type Statement = {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
};
type Bindings = { DB: { prepare(sql: string): Statement }; JWT_SECRET?: string; GATE_KEY?: string };
const bindings = env as unknown as Bindings;

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ key: string }> };

function sameSecret(provided: string, expected: string): boolean {
  const a = new TextEncoder().encode(provided);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

// Secret-key entry point: a request carrying the value of the GATE_KEY secret
// receives a signed admin session (same claim shape as the password login flow)
// and is forwarded to the dashboard. Any other value answers 404 so the path
// is indistinguishable from a missing route.
export async function GET(_request: Request, { params }: RouteContext) {
  const gateKey = bindings.GATE_KEY;
  if (!gateKey || !bindings.JWT_SECRET) return new Response("Not found", { status: 404 });

  const { key } = await params;
  if (!sameSecret(decodeURIComponent(key), gateKey)) return new Response("Not found", { status: 404 });

  const admin = await bindings.DB.prepare(
    `SELECT "id", "username", "authVersion" FROM "LocalAdmin" ORDER BY "id" ASC LIMIT 1`,
  ).first<{ id: string; username: string; authVersion: number }>();
  if (!admin) return new Response(null, { status: 302, headers: { Location: "/login" } });

  const now = new Date().toISOString();
  await bindings.DB.prepare(`UPDATE "LocalAdmin" SET "lastLoginAt" = ?, "updatedAt" = ? WHERE "id" = ?`)
    .bind(now, now, admin.id)
    .run();

  const token = await new SignJWT({ username: admin.username, authVersion: admin.authVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(admin.id)
    .setIssuer("subboost-local")
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(bindings.JWT_SECRET));

  return new Response(null, {
    status: 302,
    headers: {
      Location: "/dashboard",
      "Set-Cookie": `subboost_local_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure`,
      "Cache-Control": "no-store",
    },
  });
}
