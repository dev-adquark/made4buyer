/**
 * What the daily sync asks the price API for, per site category (lib/taxonomy/definitions.ts).
 * A category without an entry has no retail product to look up (AI tools, developer, business and
 * website software): the Find my match page keeps saying there are no reviews for it.
 */
export const CATEGORY_QUERIES: Readonly<Record<string, readonly string[]>> = {
  laptops: ["laptop", "gaming laptop"],
  phones: ["smartphone", "android phone"],
  tablets: ["tablet", "ipad"],
  accessories: ["wireless mouse", "mechanical keyboard", "usb-c hub", "power bank"],
  audio: ["headphones", "bluetooth speaker", "earbuds"],
  wearables: ["smartwatch", "fitness tracker"],
  networking: ["wifi router", "mesh wifi"],
  desktops: ["mini pc", "desktop computer"],
  "pc-components": ["graphics card", "internal ssd"],
  monitors: ["monitor", "gaming monitor"],
  printers: ["printer", "document scanner"],
  "smart-home": ["smart home camera", "smart plug"],
  cameras: ["mirrorless camera", "action camera"],
  gaming: ["gaming console", "gaming headset"],
  "tv-home-entertainment": ["4k tv", "soundbar"],
  "streaming-devices": ["streaming device"],
  "productivity-software": ["microsoft office"],
  "drones-gadgets": ["drone"],
  "automotive-tech": ["dash cam"],
  mattresses: ["mattress"],
  furniture: ["office chair", "standing desk"],
  "kitchen-appliances": ["air fryer", "coffee maker"],
  "home-appliances": ["robot vacuum", "air purifier"],
  "fitness-equipment": ["treadmill", "adjustable dumbbells"],
  "personal-care": ["electric toothbrush", "hair dryer"],
  "outdoor-garden": ["gas grill", "lawn mower"],
  "tools-diy": ["cordless drill"],
  "baby-kids": ["baby monitor", "stroller"],
  "pet-supplies": ["automatic pet feeder"],
  "luggage-travel": ["carry on suitcase"],
  "security-software": ["antivirus software"],
  "creative-software": ["photo editing software"],
};

export const categoryHasProducts = (slug: string) => Boolean(CATEGORY_QUERIES[slug]?.length);
