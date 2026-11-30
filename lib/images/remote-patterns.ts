/**
 * Which remote images go through the Next.js image optimizer (/_next/image), and its settings.
 *
 * Dependency-free on purpose: next.config.ts imports IMAGES_CONFIG from this file (relative path,
 * no "@/" alias), and the client-side <SafeImg> imports the same lists to decide whether a URL
 * may be optimized. Serving through the optimizer means the browser never contacts
 * upload.wikimedia.org / images.pexels.com / a brand site directly (no third-party cookies), gets
 * AVIF/WebP, and gets widths sized to its slot.
 *
 * - Editorial hosts: Wikimedia Commons uploads and Pexels photos (the image pipeline's sources).
 * - Official brand domains: the registrable domains of the commerce brand seed
 *   (data/commerce/brands.seed.json), so a deal card can show the brand's own product photo from
 *   its own site. tests/unit/image-delivery.test.ts fails when a seed brand is missing here.
 *   A brand an admin adds later that is not listed simply gets the neutral placeholder (dealImage
 *   returns null for hosts the optimizer can't fetch): never a direct hotlink.
 *
 * The optimizer is switched on by next.config.ts (`images: IMAGES_CONFIG` + `env: { IMAGE_OPTIMIZER: "on" }`).
 * Until then <SafeImg> keeps the source-CDN srcset (lib/util/image-url.ts) for editorial images.
 */

export type ImageRemotePattern = { protocol: "https"; hostname: string; pathname?: string };

export const EDITORIAL_IMAGE_PATTERNS: readonly ImageRemotePattern[] = [
  { protocol: "https", hostname: "upload.wikimedia.org", pathname: "/wikipedia/**" },
  { protocol: "https", hostname: "images.pexels.com", pathname: "/photos/**" },
];

/** Registrable domains of the official sites of the commerce brands: the brand seed and the reviewed-price owner list (kept in sync by unit tests). */
export const OFFICIAL_IMAGE_DOMAINS: readonly string[] = [
  "1password.com", "adobe.com", "aersf.com", "anker.com", "anthropic.com", "apple.com", "asus.com", "atlassian.com", "audio-technica.com", "awaytravel.com", "westbreezetravel.com",
  "beatsbydre.com", "belkin.com", "bellroy.com", "benq.com", "bitdefender.com", "bose.com", "breville.com", "brother-usa.com", "canva.com", "casper.com", "corsair.com", "dell.com",
  "dewalt.com", "dji.com", "dropbox.com", "dyson.com", "ecobee.com", "ecoflow.com", "eero.com", "elgato.com", "epson.com", "eufy.com", "evernote.com", "figma.com", "fjallraven.com", "fujifilm.com",
  "furbo.com", "garmin.com", "geappliances.com", "github.com", "google.com", "hermanmiller.com", "hisense-usa.com", "hp.com", "hubspot.com", "hydroflask.com", "hyperx.com",
  "insta360.com", "intel.com", "irobot.com", "jackery.com", "jbl.com", "jetbrains.com", "keychron.com", "kingston.com", "kobo.com", "lg.com",
  "linksys.com", "logitech.com", "meta.com", "microsoft.com", "milwaukeetool.com", "motorola.com", "nanit.com", "netgear.com", "nikonusa.com", "nintendo.com", "nordvpn.com",
  "notion.com", "nvidia.com", "olight.com", "rision.com", "cuktech.com", "onepeloton.com", "oneplus.com", "openai.com", "peakdesign.com", "ouraring.com", "owletcare.com", "petsafe.com", "philips-hue.com", "philips.com",
  "playstation.com", "purple.com", "razer.com", "ring.com", "rivian.com", "roku.com", "ryobitools.com", "saatva.com", "samsonite.com", "samsung.com", "sandisk.com",
  "seagate.com", "sennheiser-hearing.com", "sharkninja.com", "shopify.com", "shure.com", "slack.com", "sonos.com", "squarespace.com",
  "steelcase.com", "steelseries.com", "synology.com", "tcl.com", "therabody.com", "tombihn.com", "tp-link.com", "traeger.com", "ui.com", "vercel.com", "vitamix.com", "vizio.com",
  "weber.com", "westerndigital.com", "wix.com", "wyze.com", "xbox.com", "zoom.com",
  // Owner list rows in mode "official-image" (software makers, and OFFICIAL_REGIONAL_DOMAINS below).
  "clickup.com", "expressvpn.com", "icedrive.net", "monday.com", "pcloud.com", "surfshark.com", "sync.com", "zoho.com", "ugreen.com", "fjallravenasia.com", "philips.com.au",
];

// Next.js allows at most 50 remote patterns. Only the editorial hosts (Commons, Pexels) go through the
// optimizer — they are the large, third-party images. Official brand product images (validated to be on
// the brand's own domain by lib/images/deal-image.ts) load directly from that domain.
export const IMAGE_REMOTE_PATTERNS: ImageRemotePattern[] = [...EDITORIAL_IMAGE_PATTERNS];

/** Rendered widths: device sizes for full-bleed/hero slots, image sizes for cards and thumbnails. */
export const IMAGE_DEVICE_SIZES = [480, 640, 750, 828, 1080, 1200, 1600, 1920];
export const IMAGE_SIZES = [48, 64, 96, 128, 160, 256, 384];
export const IMAGE_QUALITY = 70;

/** Spread into next.config.ts as `images: IMAGES_CONFIG`. */
export const IMAGES_CONFIG = {
  formats: ["image/avif", "image/webp"] as Array<"image/avif" | "image/webp">,
  remotePatterns: IMAGE_REMOTE_PATTERNS,
  deviceSizes: IMAGE_DEVICE_SIZES,
  imageSizes: IMAGE_SIZES,
  qualities: [IMAGE_QUALITY],
  // Sources rarely change a file in place; a month keeps optimizer work (and quota) low.
  minimumCacheTTL: 2_678_400,
  // Our own placeholders are SVG and are served as-is (never through the optimizer).
  dangerouslyAllowSVG: false,
};

/** True when the optimizer is switched on by next.config.ts (inlined at build time). */
export function imageOptimizerEnabled(): boolean {
  return process.env.IMAGE_OPTIMIZER === "on";
}

function globMatch(pattern: string, value: string): boolean {
  // "**" = any number of path segments / host labels; "*" = one segment / label.
  const re = pattern
    .split(/(\*\*|\*)/)
    .map((part) => (part === "**" ? ".*" : part === "*" ? "[^/.]+" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${re}$`).test(value);
}

/** Whether a URL is served by an allowed remote pattern (https only), whether or not the optimizer is on. */
export function matchesImagePattern(src: string): boolean {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return IMAGE_REMOTE_PATTERNS.some((p) => globMatch(p.hostname, host) && (!p.pathname || globMatch(p.pathname, u.pathname)));
}

/** True for an image on a brand's official domain list (the deal-card source). */
export function onOfficialImageDomain(src: string): boolean {
  let host: string;
  try {
    host = new URL(src).hostname.toLowerCase();
  } catch {
    return false;
  }
  return OFFICIAL_IMAGE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Commerce / digital-asset CDNs that brands serve their own product photos from (Nikon:
 * commercetools, Anker/eufy: Shopify, Ring/ecobee: Contentful, Philips Hue: Signify…). A photo on
 * one of these counts as the brand's own ONLY when the brand's own product page names it in its
 * structured product data (JSON-LD Product.image, og:image, Shopify product JSON) — never a plain
 * <img> on the page (cookie banners, ads). Generic hosts anyone can upload to (cloudfront,
 * googleusercontent) are deliberately absent. "*" is one host label, "**" any number.
 */
export const OFFICIAL_IMAGE_CDN_HOSTS: readonly string[] = [
  "cdn.shopify.com",
  "images.ctfassets.net",
  "**.commercetools.com",
  "static.parastorage.com",
  "*.imgix.net",
  "*.bigcommerce.com",
  "*.static.pub",
  "cdn.cs.1worldsync.com",
  "images.contentstack.io",
  "store-images.s-microsoft.com",
  "*.amplience.net",
  "*.assetsadobe2.com",
  "*.scene7.com",
  "res.cloudinary.com",
  "www.assets.signify.com",
  "assets.signify.com",
];

/**
 * Image hosts one maker serves its own product photos from, accepted only for that maker's own
 * pages (a generic host such as googleusercontent counts for google.com and nobody else).
 */
export const MAKER_IMAGE_CDN_HOSTS: Readonly<Record<string, readonly string[]>> = {
  "google.com": ["lh3.googleusercontent.com"],
  "olight.com": ["cdn.olightstore.com"],
  "nordvpn.com": ["ic.nordcdn.com"],
  "zoho.com": ["www.zohowebstatic.com"],
};

/**
 * Other domains of one maker, used ONLY by Owner list rows in mode "official-image" (by the maker's
 * registrable domain). Each entry needs evidence from the maker itself:
 *   fjallravenasia.com  the maker's International contacts page (fjallraven.com) names it as the web
 *                       site of Fenix Outdoor Asia Pacific, its distributor (seen 2026-11-30);
 *   philips.com.au      Philips' own Australian site.
 */
export const OFFICIAL_REGIONAL_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  "fjallraven.com": ["fjallravenasia.com"],
  "philips.com": ["philips.com.au"],
};

/** Icecat's image host: product photos that brands publish to the catalogue. Mode "official-image" only. */
export const ICECAT_IMAGE_HOST = "images.icecat.biz";

const hostOn = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/**
 * The image rule of mode "official-image" (a hand-checked image, attached without reading a product
 * page): https, on the maker's own or listed regional domain (both on the reviewed list), on a host
 * listed for that maker alone, or on Icecat without any query (an access token is never stored).
 * Shared CDNs and every other host are refused. `makerDomain` is a registrable domain.
 */
export function ownerImageAllowed(src: string, makerDomain: string): boolean {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  if (/\.svg$/i.test(u.pathname) || /(content|api)[-_]token/i.test(u.search)) return false;
  const host = u.hostname.toLowerCase();
  if (host === ICECAT_IMAGE_HOST) return !u.search && !u.hash;
  const own = [makerDomain, ...(OFFICIAL_REGIONAL_DOMAINS[makerDomain] ?? [])];
  return (own.some((d) => hostOn(host, d)) && onOfficialImageDomain(src)) || onMakerImageCdn(src, makerDomain);
}

/** True for an https image on a host listed for the maker whose registrable domain is `makerDomain`. */
export function onMakerImageCdn(src: string, makerDomain: string): boolean {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  return Boolean(MAKER_IMAGE_CDN_HOSTS[makerDomain]?.includes(u.hostname.toLowerCase()));
}

/** True for an https image on one of OFFICIAL_IMAGE_CDN_HOSTS. */
export function onOfficialImageCdn(src: string): boolean {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return OFFICIAL_IMAGE_CDN_HOSTS.some((p) => globMatch(p, host));
}
