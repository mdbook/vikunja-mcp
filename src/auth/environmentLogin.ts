/**
 * Login taken from the environment (VIKUNJA_URL and VIKUNJA_API_TOKEN).
 *
 * Every client of the process shares that one login, so by default no client
 * may replace or drop it. VIKUNJA_ALLOW_AUTH_CHANGES=true lifts that.
 */

export function getEnvironmentLogin(): { apiUrl: string; apiToken: string } | null {
  const apiUrl = process.env.VIKUNJA_URL;
  const apiToken = process.env.VIKUNJA_API_TOKEN;
  return apiUrl && apiToken ? { apiUrl, apiToken } : null;
}

export function isLoginLocked(): boolean {
  return getEnvironmentLogin() !== null && process.env.VIKUNJA_ALLOW_AUTH_CHANGES !== 'true';
}
