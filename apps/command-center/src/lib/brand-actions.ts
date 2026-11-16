"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { DomainError } from "@aaf/core";
import { assignChannelBrand } from "@aaf/jobs";
import { withApp } from "./runtime";
import { getEnv } from "./config";
import { authCookieOptions } from "./auth/cookie-options";
import { BRAND_COOKIE, type BrandProfile } from "./brands";

const msg = (e: unknown) => encodeURIComponent(e instanceof Error ? e.message.slice(0, 300) : "error");
const isNext = (e: unknown) => (e as { digest?: string })?.digest?.startsWith?.("NEXT_");
const list = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 20);
const back = (form: FormData, fallback: string) => {
  const to = String(form.get("back") ?? "");
  return to.startsWith("/") && !to.startsWith("//") ? to : fallback;
};

/** Switches the selected brand (only to one of this workspace's brands). */
export async function setBrandAction(form: FormData) {
  const id = String(form.get("brandId") ?? "");
  const ok = await withApp(async (app) => !!(await app.store.getBrand(app.workspaceId, id)));
  if (ok) (await cookies()).set(BRAND_COOKIE, id, authCookieOptions(getEnv().AAF_APP_ORIGIN));
  revalidatePath("/", "layout");
  // stay on the page the switch was made from (same origin only)
  const ref = (await headers()).get("referer") ?? "";
  let to = "/overview";
  try {
    const u = new URL(ref);
    if (u.host === (await headers()).get("host")) to = u.pathname + u.search;
  } catch {
    // no usable referer: go to the overview
  }
  redirect(back(form, to));
}

/** Owner/admin: a brand's identity, tone, audience, markets, pillars and publishing preferences. */
export async function saveBrandAction(form: FormData) {
  let q = "?saved=1";
  try {
    await withApp(
      async (app) => {
        if (!["owner", "admin"].includes(app.role)) throw new DomainError("forbidden", "Only the owner or an admin can edit brands");
        const id = String(form.get("brandId") ?? "");
        const b = await app.store.getBrand(app.workspaceId, id);
        if (!b) throw new DomainError("not_found", "Brand not found");
        const before = (b["profile"] ?? {}) as BrandProfile;
        const color = (k: string) => {
          const v = String(form.get(`color_${k}`) ?? "");
          return /^#[0-9a-fA-F]{6}$/.test(v) ? v : before.colors?.[k];
        };
        const website = String(form.get("website") ?? "").trim();
        const profile: BrandProfile = {
          ...before,
          description: String(form.get("description") ?? "").slice(0, 400),
          website: /^https:\/\/[^\s]+$/.test(website) ? website : website ? before.website : undefined,
          tone: String(form.get("tone") ?? "").slice(0, 400),
          audience: String(form.get("audience") ?? "").slice(0, 300),
          countries: list(form.get("countries")),
          languages: list(form.get("languages")),
          pillars: list(form.get("pillars")),
          timezone: String(form.get("timezone") ?? "Europe/Athens").slice(0, 64),
          defaultDestinations: form.getAll("defaultDestinations").map(String).slice(0, 7),
          approvalNotes: String(form.get("approvalNotes") ?? "").slice(0, 400),
          colors: { ...(before.colors ?? {}), ...Object.fromEntries(["ink", "paper", "accent"].map((k) => [k, color(k)]).filter(([, v]) => v)) },
        };
        const name = String(form.get("name") ?? "").trim().slice(0, 80) || String(b["name"]);
        await app.store.updateBrand(app.workspaceId, id, { name, profile: profile as Record<string, unknown> });
        await app.store.audit(app.workspaceId, `user:${app.user.id}`, "brand.updated", "brand", id, { name });
      },
      { mutating: true },
    );
  } catch (e) {
    if (isNext(e)) throw e;
    q = `?error=${msg(e)}`;
  }
  revalidatePath("/", "layout");
  redirect(`/brands${q}`);
}

/** Owner/admin: which brand a social account publishes for (or none). */
export async function assignChannelBrandAction(form: FormData) {
  let q = "";
  try {
    await withApp(
      (app) =>
        assignChannelBrand(
          app.store,
          app.workspaceId,
          String(form.get("channelId") ?? ""),
          String(form.get("brandId") ?? "") || null,
          { id: app.user.id, role: app.role },
        ),
      { mutating: true },
    );
  } catch (e) {
    if (isNext(e)) throw e;
    q = `?error=${msg(e)}`;
  }
  revalidatePath("/", "layout");
  redirect(back(form, "/brands") + q);
}
