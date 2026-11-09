/** Session cookie attributes. Sign-in runs on the server and no browser Supabase client exists, so scripts never need to read these cookies. */
export function authCookieOptions(appOrigin: string | undefined) {
  return { path: "/", sameSite: "lax" as const, httpOnly: true, secure: appOrigin?.startsWith("https://") ?? false };
}
