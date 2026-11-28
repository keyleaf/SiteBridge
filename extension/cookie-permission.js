// Request directly from the options-page click handler to retain user activation.
export const cookiePermission = { permissions: ["cookies"] };
export function hasCookiePermission(api) {
  return api.permissions.contains(cookiePermission);
}
export function requestCookiePermission(api) {
  return api.permissions.request(cookiePermission);
}
export function removeCookiePermission(api) {
  return api.permissions.remove(cookiePermission);
}
