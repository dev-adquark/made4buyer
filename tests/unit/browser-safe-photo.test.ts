import { describe, expect, it } from "vitest";
import { publicImageUrl } from "@/lib/pipeline/images";

const row = (sourceUrl: string) => ({ sourceType: "OFFICIAL_SITE" as const, sourceUrl, cdnUrl: null, licenseState: "PROVIDER_ASSERTED" as const, enrichmentStatus: "ENRICHED" as const });

describe("a maker photo that visitors' browsers cannot load", () => {
  it("is shown from the listed distributor, same article only", () => {
    const blocked = "https://www.fjallraven.com/4abdb6/globalassets/catalogs/fjallraven/f2/f232/f23200/f2320038/f23200388/f550/high_coast_pro_foldsack_26_23200388-550_f_main2.jpg?width=624";
    expect(publicImageUrl(row(blocked), "luggage-travel").url).toMatch(/^https:\/\/www\.fjallravenasia\.com\/.*23200388-550/);
    for (const other of ["https://www.fjallraven.com/globalassets/other_23200388-118.jpg", "https://www.aersf.com/a.jpg"]) expect(publicImageUrl(row(other), "luggage-travel").url).toBe(other);
  });
});
