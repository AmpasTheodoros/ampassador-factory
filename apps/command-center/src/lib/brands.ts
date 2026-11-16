import { cookies } from "next/headers";
import type { Row } from "@aaf/database";
import type { App } from "./runtime";
import { runtimeEnv } from "./services";

/** Is this the workspace whose brands are Ampassador and Theodoros Ampas? Never inferred: named in config. */
export function ownerBrandsApply(workspaceId: string): boolean {
  const env = runtimeEnv();
  return env.AAF_BRANDS_WORKSPACE_ID === workspaceId || env.AAF_BRANDS_ALL_WORKSPACES === "1";
}

/** The brand selected in the switcher. Only an id: what it may see and do is decided against the workspace on every request. */
export const BRAND_COOKIE = "aaf_brand";

export interface BrandProfile {
  description?: string;
  website?: string;
  tone?: string;
  audience?: string;
  countries?: string[];
  languages?: string[];
  pillars?: string[];
  colors?: Record<string, string>;
  fonts?: Record<string, string>;
  logoUrl?: string;
  timezone?: string;
  /** destinations this brand normally publishes to (a preference, never a permission) */
  defaultDestinations?: string[];
  /** what an approver should keep in mind for this brand (shown on its approvals) */
  approvalNotes?: string;
}

/**
 * The workspace's brands and the selected one (the cookie's brand if it is one of this workspace's, else the primary).
 * Every content list and every new script, research setup and post uses this brand; nothing is inferred elsewhere.
 */
export async function brandContext(app: App): Promise<{ brands: Row[]; brand: Row; profile: BrandProfile }> {
  let brands = await app.store.listBrands(app.workspaceId);
  // the owner's brands exist only in the owner's workspace (AAF_BRANDS_WORKSPACE_ID); configured once, by an owner/admin
  if (
    ownerBrandsApply(app.workspaceId) &&
    !["ampassador", "theodoros-ampas"].every((slug) => brands.some((b) => b["slug"] === slug)) &&
    ["owner", "admin"].includes(app.role)
  ) {
    await app.store.configureOwnerBrands(app.workspaceId);
    brands = await app.store.listBrands(app.workspaceId);
  }
  const want = (await cookies()).get(BRAND_COOKIE)?.value;
  const brand = brands.find((b) => b["id"] === want) ?? brands.find((b) => b["isPrimary"]) ?? brands[0];
  if (!brand) throw new Error("This workspace has no brands (migration 0015 seeds them)");
  return { brands, brand, profile: (brand["profile"] ?? {}) as BrandProfile };
}
