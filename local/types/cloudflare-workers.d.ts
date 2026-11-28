// Minimal ambient declaration for the Cloudflare Workers virtual module so that
// route handlers under `app/` can use runtime bindings during type checking.
// The real module is provided by the Workers runtime at build/deploy time.
declare module "cloudflare:workers" {
  export const env: Record<string, unknown>;
}
