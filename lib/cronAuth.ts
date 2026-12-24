// Shared check for scheduled jobs (/api/cron/*). These routes skip the login redirect in
// proxy.ts, so the secret is the only thing protecting them. No secret set = nobody gets in.
// Callers send:  Authorization: Bearer <CRON_SECRET>
export function cronAuthorized(authHeader: string | null, secret: string | undefined): boolean {
  if (!secret) return false
  return authHeader === `Bearer ${secret}`
}
