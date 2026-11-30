import { slugify } from "@/lib/util/text";
/**
 * Buyer-focused taxonomy. This file is the single source of truth: it is seeded into
 * category_tags (see lib/taxonomy/seed.ts) and drives the deterministic classifier.
 * Signals are keyword/phrase patterns with weights; they are data, not product lists.
 */

export type Signal = [pattern: string, weight: number];

/** `legacy`: kept so existing URLs and assignments stay valid, but hidden from navigation (superseded). */
export type SubcategoryDef = { slug: string; name: string; signals: Signal[]; legacy?: boolean };

/** Navigation grouping only (Amazon-style departments); not stored in the database. */
export const DEPARTMENTS = [
  { slug: "computing", name: "Computing" },
  { slug: "mobile", name: "Phones, Tablets & Wearables" },
  { slug: "audio-video", name: "Audio, TV & Cameras" },
  { slug: "home", name: "Smart Home & Networking" },
  { slug: "gaming", name: "Gaming" },
  { slug: "software", name: "Software & AI" },
  { slug: "accessories", name: "Accessories, Storage & Power" },
  { slug: "gadgets", name: "Drones, Gadgets & Auto" },
  { slug: "home-living", name: "Home, Sleep & Kitchen" },
  { slug: "health-fitness", name: "Health, Fitness & Personal Care" },
  { slug: "outdoor-diy", name: "Outdoor, Garden & DIY" },
  { slug: "family-travel", name: "Baby, Pets & Travel" },
  { slug: "security", name: "Security & Privacy" },
  { slug: "business", name: "Business Software" },
  { slug: "web", name: "Websites & Ecommerce" },
  { slug: "creative", name: "Design & Creative" },
] as const;
export type DepartmentSlug = (typeof DEPARTMENTS)[number]["slug"];

export type CategoryDef = {
  slug: string;
  name: string;
  description: string;
  /** Source-field values (Content API category/tags) that map directly to this category. */
  aliases: string[];
  signals: Signal[];
  /** Signals that indicate a product is an accessory *for* this category, not the category itself. */
  negativeSignals?: Signal[];
  subcategories: SubcategoryDef[];
  /** Price-tier boundaries in USD: [budgetMax, midRangeMax]. Omitted for software. */
  priceBands?: [number, number];
  software?: boolean;
  /** Platform slugs (see PLATFORMS) a product of this category can carry; empty = platform does not apply. */
  platforms: readonly string[];
  deviceType: string;
  department: DepartmentSlug;
};

const SOFTWARE_PLATFORMS = ["windows", "macos", "chromeos", "ios", "android", "linux", "web"] as const;

export const CATEGORIES: CategoryDef[] = [
  {
    slug: "laptops",
    platforms: ["windows", "macos", "chromeos", "linux"],
    department: "computing",
    name: "Laptops",
    description: "Laptops, ultrabooks, Chromebooks and mobile workstations.",
    aliases: ["laptop", "laptops", "notebooks", "computers", "notebook computers"],
    deviceType: "laptop",
    priceBands: [700, 1500],
    signals: [["laptop", 3], ["notebook", 2], ["macbook", 4], ["chromebook", 4], ["ultrabook", 4], ["thinkpad", 4], ["zenbook", 4], ["vivobook", 4], ["xps", 3], ["spectre", 3], ["envy x360", 3], ["surface laptop", 4], ["yoga slim", 4], ["rog zephyrus", 4], ["legion", 2], ["alienware m", 3], ["2-in-1", 2], ["mobile workstation", 4]],
    negativeSignals: [["laptop stand", 5], ["laptop bag", 5], ["laptop sleeve", 5], ["laptop backpack", 5], ["laptop compartment", 5], ["laptop dock", 4], ["backpack", 6], ["for macbook", 6]],
    subcategories: [
      { slug: "macbooks", name: "MacBooks", signals: [["macbook", 5]] },
      { slug: "chromebooks", name: "Chromebooks", signals: [["chromebook", 5], ["chromeos", 3]] },
      { slug: "gaming-laptops", name: "Gaming laptops", signals: [["gaming laptop", 5], ["rtx", 2], ["zephyrus", 3], ["legion", 3], ["alienware", 3], ["144hz", 1], ["240hz", 1]] },
      { slug: "business-laptops", name: "Business laptops", signals: [["business laptop", 5], ["thinkpad", 3], ["latitude", 3], ["elitebook", 3], ["vpro", 2]] },
      { slug: "2-in-1-laptops", name: "2-in-1 laptops", signals: [["2-in-1", 5], ["convertible", 3], ["x360", 3], ["detachable", 3]] },
      { slug: "ultrabooks", name: "Ultrabooks", signals: [["ultrabook", 5], ["thin and light", 3], ["ultraportable", 4]] },
    ],
  },
  {
    slug: "phones",
    platforms: ["ios", "android"],
    department: "mobile",
    name: "Phones",
    description: "Smartphones, foldables and mobile phones.",
    aliases: ["phone", "phones", "smartphone", "smartphones", "mobile", "mobile phones"],
    deviceType: "smartphone",
    priceBands: [400, 900],
    signals: [["smartphone", 4], ["phone", 2], ["iphone", 4], ["pixel", 3], ["galaxy s", 4], ["galaxy z", 4], ["galaxy a", 3], ["oneplus", 3], ["xperia", 3], ["moto g", 3], ["motorola edge", 4], ["motorola razr", 4], ["foldable", 2], ["nothing phone", 4]],
    negativeSignals: [["phone case", 5], ["screen protector", 5], ["phone charger", 4], ["phone mount", 5], ["phone stand", 5], ["magsafe charger", 4]],
    subcategories: [
      { slug: "iphones", name: "iPhones", signals: [["iphone", 5]] },
      { slug: "android-phones", name: "Android phones", signals: [["android", 3], ["pixel", 3], ["galaxy", 3], ["oneplus", 3]] },
      { slug: "foldable-phones", name: "Foldable phones", signals: [["foldable", 5], ["galaxy z fold", 5], ["galaxy z flip", 5], ["pixel fold", 5], ["razr", 3]] },
      { slug: "budget-phones", name: "Budget phones", signals: [["budget phone", 5], ["galaxy a", 3], ["moto g", 3], ["pixel a", 2]] },
    ],
  },
  {
    slug: "tablets",
    platforms: ["ios", "android", "windows", "chromeos"],
    department: "mobile",
    name: "Tablets",
    description: "Tablets and e-readers.",
    aliases: ["tablet", "tablets", "e-readers"],
    deviceType: "tablet",
    priceBands: [300, 800],
    signals: [["tablet", 3], ["ipad", 4], ["galaxy tab", 4], ["kindle", 3], ["e-reader", 3], ["surface pro", 3], ["fire hd", 3]],
    negativeSignals: [["tablet case", 5], ["ipad case", 5], ["tablet stand", 5]],
    subcategories: [
      { slug: "ipads", name: "iPads", signals: [["ipad", 5]] },
      { slug: "android-tablets", name: "Android tablets", signals: [["galaxy tab", 5], ["android tablet", 5]] },
      { slug: "e-readers", name: "E-readers", signals: [["kindle", 4], ["e-reader", 5], ["kobo", 4]] },
    ],
  },
  {
    slug: "ai-tools",
    platforms: SOFTWARE_PLATFORMS,
    department: "software",
    name: "AI Tools",
    description: "AI assistants, generative AI apps and AI productivity tools.",
    aliases: ["ai", "ai tools", "artificial intelligence", "generative ai", "ai software"],
    deviceType: "ai software",
    software: true,
    signals: [["ai assistant", 4], ["chatbot", 3], ["chatgpt", 4], ["claude", 3], ["gemini", 2], ["copilot", 2], ["llm", 3], ["large language model", 4], ["generative ai", 4], ["midjourney", 4], ["dall-e", 4], ["stable diffusion", 4], ["perplexity", 3], ["ai writing", 4], ["ai image", 4], ["ai tool", 4], ["prompt", 1]],
    subcategories: [
      { slug: "ai-assistants", name: "AI assistants", signals: [["ai assistant", 5], ["chatbot", 4], ["chatgpt", 3], ["claude", 3], ["gemini", 3]] },
      { slug: "ai-image-generators", name: "AI image generators", signals: [["image generator", 5], ["midjourney", 5], ["dall-e", 5], ["stable diffusion", 5], ["ai image", 4]] },
      { slug: "ai-writing-tools", name: "AI writing tools", signals: [["ai writing", 5], ["copywriting", 3], ["ai writer", 5], ["grammar", 2]] },
      { slug: "ai-coding-assistants", name: "AI coding assistants", signals: [["coding assistant", 5], ["github copilot", 5], ["code completion", 4], ["cursor", 3]] },
      { slug: "ai-productivity", name: "AI productivity", signals: [["meeting notes", 3], ["ai productivity", 5], ["summarize", 2], ["summaries", 2], ["transcription", 3]] },
    ],
  },
  {
    slug: "developer-software",
    platforms: SOFTWARE_PLATFORMS,
    department: "software",
    name: "Developer Software",
    description: "IDEs, developer tools, DevOps, databases and cloud platforms.",
    aliases: ["developer tools", "developer software", "dev tools", "software development", "devops", "programming"],
    deviceType: "developer software",
    software: true,
    signals: [["ide", 3], ["code editor", 4], ["vs code", 4], ["visual studio", 4], ["jetbrains", 4], ["intellij", 4], ["github", 3], ["gitlab", 3], ["docker", 4], ["kubernetes", 4], ["ci/cd", 4], ["devops", 4], ["sdk", 2], ["api client", 3], ["postgres", 3], ["database", 2], ["terminal", 2], ["git ", 2], ["developer tool", 4], ["hosting platform", 3], ["serverless", 3], ["observability", 3]],
    subcategories: [
      { slug: "ides-editors", name: "IDEs & code editors", signals: [["ide", 4], ["code editor", 5], ["vs code", 5], ["jetbrains", 5], ["intellij", 5], ["neovim", 5], ["zed", 3]] },
      { slug: "devops-ci", name: "DevOps & CI/CD", signals: [["ci/cd", 5], ["devops", 5], ["github actions", 5], ["jenkins", 5], ["kubernetes", 4], ["docker", 4]] },
      { slug: "databases", name: "Databases", signals: [["database", 4], ["postgres", 5], ["mysql", 5], ["mongodb", 5], ["redis", 4], ["sqlite", 4]] },
      { slug: "cloud-hosting", name: "Cloud & hosting", signals: [["hosting", 4], ["serverless", 4], ["cloud platform", 5], ["vercel", 4], ["netlify", 4], ["aws", 3]] },
      { slug: "api-tools", name: "API tools", signals: [["api client", 5], ["postman", 5], ["insomnia", 4], ["api testing", 5]] },
    ],
  },
  {
    slug: "accessories",
    platforms: [],
    department: "accessories",
    name: "Accessories",
    description: "Keyboards, mice, docks, storage, cables, chargers, power banks, webcams and other peripherals.",
    aliases: ["accessories", "computer accessories", "peripherals", "pc accessories", "phone accessories"],
    deviceType: "accessory",
    priceBands: [50, 150],
    signals: [["keyboard", 3], ["mechanical keyboard", 4], ["mouse", 3], ["webcam", 4], ["docking station", 4], ["dock", 2], ["usb-c hub", 4], ["hub", 1], ["charger", 3], ["power bank", 4], ["cable", 2], ["microsd", 3], ["memory card", 3], ["monitor arm", 4], ["laptop stand", 4], ["phone case", 4], ["screen protector", 4], ["stylus", 3], ["trackpad", 3], ["ssd", 2], ["external drive", 3], ["camera attachment", 6], ["phone attachment", 6]],
    subcategories: [
      { slug: "monitors", name: "Monitors", signals: [["monitor", 5], ["ultrawide", 4], ["4k display", 3]], legacy: true },
      { slug: "keyboards", name: "Keyboards", signals: [["keyboard", 5], ["mechanical keyboard", 5], ["keycaps", 3]] },
      { slug: "mice", name: "Mice & trackpads", signals: [["mouse", 5], ["trackpad", 5], ["trackball", 5]] },
      { slug: "docks-hubs", name: "Docks & hubs", signals: [["docking station", 5], ["dock", 4], ["usb-c hub", 5], ["thunderbolt dock", 5]] },
      { slug: "chargers-power", name: "Chargers & power", signals: [["charger", 5], ["power bank", 5], ["gan", 2], ["magsafe", 3]] },
      { slug: "webcams", name: "Webcams", signals: [["webcam", 5]] },
      { slug: "cases-protection", name: "Cases & protection", signals: [["case", 3], ["screen protector", 5], ["sleeve", 3]] },
      { slug: "storage-drives", name: "Storage drives", signals: [["ssd", 4], ["external drive", 5], ["hard drive", 5], ["nvme", 4], ["portable ssd", 5], ["nas", 3]] },
      { slug: "memory-cards", name: "Memory cards & flash drives", signals: [["microsd", 5], ["sd card", 5], ["memory card", 5], ["flash drive", 5], ["usb stick", 4]] },
      { slug: "cables-adapters", name: "Cables & adapters", signals: [["cable", 4], ["usb-c cable", 5], ["thunderbolt cable", 5], ["adapter", 3], ["dongle", 4]] },
      { slug: "stands-mounts", name: "Stands & mounts", signals: [["laptop stand", 5], ["monitor arm", 5], ["phone mount", 4], ["desk mount", 4]] },
    ],
  },
  {
    slug: "audio",
    platforms: [],
    department: "audio-video",
    name: "Audio",
    description: "Headphones, earbuds, speakers and microphones.",
    aliases: ["audio", "headphones", "earbuds", "speakers"],
    deviceType: "audio device",
    priceBands: [100, 250],
    signals: [["headphones", 4], ["headphone", 4], ["earbuds", 4], ["airpods", 4], ["speaker", 3], ["soundbar", 4], ["microphone", 3], ["noise cancelling", 3], ["anc", 2]],
    subcategories: [
      { slug: "headphones", name: "Headphones", signals: [["headphones", 5], ["over-ear", 4], ["on-ear", 4]] },
      { slug: "earbuds", name: "Earbuds", signals: [["earbuds", 5], ["airpods", 5], ["in-ear", 4]] },
      { slug: "speakers", name: "Speakers", signals: [["speaker", 5], ["soundbar", 5], ["bluetooth speaker", 5]] },
      { slug: "microphones", name: "Microphones", signals: [["microphone", 5], ["usb mic", 5]] },
    ],
  },
  {
    slug: "wearables",
    platforms: ["ios", "android"],
    department: "mobile",
    name: "Wearables",
    description: "Smartwatches, fitness trackers and smart rings.",
    aliases: ["wearables", "smartwatches", "fitness trackers"],
    deviceType: "wearable",
    priceBands: [150, 400],
    signals: [["smartwatch", 4], ["apple watch", 5], ["galaxy watch", 5], ["pixel watch", 5], ["fitness tracker", 4], ["fitbit", 4], ["garmin", 3], ["smart ring", 4], ["oura", 4], ["wearable", 3]],
    subcategories: [
      { slug: "smartwatches", name: "Smartwatches", signals: [["smartwatch", 5], ["apple watch", 5], ["galaxy watch", 5], ["pixel watch", 5]] },
      { slug: "fitness-trackers", name: "Fitness trackers", signals: [["fitness tracker", 5], ["fitbit", 5], ["whoop", 4]] },
      { slug: "smart-rings", name: "Smart rings", signals: [["smart ring", 5], ["oura", 5]] },
    ],
  },
  {
    slug: "networking",
    platforms: [],
    department: "home",
    name: "Networking",
    description: "Wi-Fi routers, mesh systems and network gear.",
    aliases: ["networking", "routers", "wifi", "wi-fi"],
    deviceType: "networking device",
    priceBands: [100, 300],
    signals: [["router", 4], ["mesh wi-fi", 5], ["mesh wifi", 5], ["wi-fi 7", 3], ["wi-fi 6", 3], ["access point", 4], ["modem", 3], ["network switch", 4], ["eero", 4], ["orbi", 4]],
    subcategories: [
      { slug: "routers", name: "Routers", signals: [["router", 5], ["gaming router", 5]] },
      { slug: "mesh-wifi", name: "Mesh Wi-Fi", signals: [["mesh", 5], ["eero", 4], ["orbi", 4], ["deco", 4]] },
      { slug: "switches-modems", name: "Switches & modems", signals: [["network switch", 5], ["modem", 5], ["poe", 3], ["ethernet switch", 5]] },
      { slug: "nas", name: "NAS & home servers", signals: [["nas", 5], ["synology", 5], ["qnap", 5], ["home server", 4]] },
    ],
  },
  {
    slug: "desktops",
    platforms: ["windows", "macos", "chromeos", "linux"],
    department: "computing",
    name: "Desktops & Mini PCs",
    description: "Desktop computers, all-in-ones, mini PCs and gaming PCs.",
    aliases: ["desktops", "desktop computers", "mini pcs", "all-in-ones", "gaming pcs", "computers"],
    deviceType: "desktop computer",
    priceBands: [700, 1600],
    signals: [["desktop pc", 5], ["mini pc", 5], ["all-in-one pc", 5], ["imac", 5], ["mac mini", 5], ["mac studio", 5], ["mac pro", 4], ["gaming pc", 5], ["desktop computer", 5], ["tower pc", 4], ["nuc", 3]],
    negativeSignals: [["laptop", 4], ["desktop app", 5], ["desktop mode", 4]],
    subcategories: [
      { slug: "mini-pcs", name: "Mini PCs", signals: [["mini pc", 5], ["mac mini", 5], ["nuc", 4]] },
      { slug: "all-in-ones", name: "All-in-ones", signals: [["all-in-one", 5], ["imac", 5]] },
      { slug: "gaming-pcs", name: "Gaming PCs", signals: [["gaming pc", 5], ["gaming desktop", 5]] },
      { slug: "workstations", name: "Workstations", signals: [["workstation", 5], ["mac studio", 4], ["mac pro", 4]] },
    ],
  },
  {
    slug: "pc-components",
    platforms: [],
    department: "computing",
    name: "PC Components",
    description: "Graphics cards, processors, motherboards, memory, power supplies, cases and cooling.",
    aliases: ["pc components", "components", "pc parts", "pc hardware", "graphics cards", "gpus", "cpus"],
    deviceType: "pc component",
    priceBands: [150, 500],
    signals: [["graphics card", 5], ["gpu", 3], ["geforce rtx", 4], ["radeon rx", 4], ["motherboard", 5], ["cpu cooler", 5], ["aio cooler", 5], ["power supply", 4], ["psu", 4], ["pc case", 5], ["ram kit", 5], ["ddr5", 3], ["desktop cpu", 5], ["processor review", 3]],
    negativeSignals: [["laptop", 5], ["gaming pc", 3], ["mini pc", 4], ["phone", 4]],
    subcategories: [
      { slug: "graphics-cards", name: "Graphics cards", signals: [["graphics card", 5], ["gpu", 4], ["geforce", 4], ["radeon", 4], ["rtx", 3]] },
      { slug: "processors", name: "Processors", signals: [["cpu", 4], ["processor", 3], ["ryzen", 4], ["core ultra", 4]] },
      { slug: "motherboards", name: "Motherboards", signals: [["motherboard", 5], ["chipset", 3]] },
      { slug: "memory", name: "Memory (RAM)", signals: [["ram kit", 5], ["ddr5", 4], ["memory kit", 5]] },
      { slug: "power-supplies", name: "Power supplies", signals: [["power supply", 5], ["psu", 5]] },
      { slug: "cases-cooling", name: "Cases & cooling", signals: [["pc case", 5], ["cpu cooler", 5], ["aio", 4], ["case fan", 4]] },
    ],
  },
  {
    slug: "monitors",
    platforms: [],
    department: "computing",
    name: "Monitors & Displays",
    description: "Computer monitors: office, gaming, ultrawide, OLED and portable displays.",
    aliases: ["monitors", "displays", "computer monitors", "monitors & displays", "screens"],
    deviceType: "monitor",
    priceBands: [250, 700],
    signals: [["monitor", 4], ["gaming monitor", 5], ["ultrawide", 4], ["oled monitor", 5], ["portable monitor", 5], ["4k monitor", 5], ["ultrasharp", 5], ["odyssey", 3], ["refresh rate", 1]],
    negativeSignals: [["heart rate monitor", 6], ["baby monitor", 6], ["monitor arm", 5], ["sleep monitor", 5], ["laptop", 3]],
    subcategories: [
      { slug: "gaming-monitors", name: "Gaming monitors", signals: [["gaming monitor", 5], ["240hz", 3], ["360hz", 4], ["480hz", 4]] },
      { slug: "office-monitors", name: "Office & productivity monitors", signals: [["office monitor", 5], ["usb-c monitor", 4], ["ultrasharp", 4], ["productivity", 2]] },
      { slug: "ultrawide-monitors", name: "Ultrawide monitors", signals: [["ultrawide", 5], ["21:9", 4], ["32:9", 4]] },
      { slug: "oled-monitors", name: "OLED monitors", signals: [["oled monitor", 5], ["qd-oled", 5], ["woled", 4]] },
      { slug: "portable-monitors", name: "Portable monitors", signals: [["portable monitor", 5], ["travel monitor", 5]] },
    ],
  },
  {
    slug: "printers",
    platforms: [],
    department: "computing",
    name: "Printers & Scanners",
    description: "Inkjet and laser printers, all-in-ones, photo printers and document scanners.",
    aliases: ["printers", "scanners", "printers & scanners"],
    deviceType: "printer",
    priceBands: [150, 400],
    signals: [["printer", 5], ["laser printer", 5], ["inkjet", 5], ["ink tank", 5], ["document scanner", 5], ["photo printer", 5], ["scanner", 3]],
    negativeSignals: [["3d printer", 8], ["fingerprint scanner", 6], ["barcode scanner", 3]],
    subcategories: [
      { slug: "laser-printers", name: "Laser printers", signals: [["laser printer", 5], ["laser", 3]] },
      { slug: "inkjet-printers", name: "Inkjet & ink-tank printers", signals: [["inkjet", 5], ["ink tank", 5], ["ecotank", 5], ["megatank", 5]] },
      { slug: "photo-printers", name: "Photo printers", signals: [["photo printer", 5], ["instax", 3]] },
      { slug: "scanners", name: "Scanners", signals: [["scanner", 5], ["document scanner", 5], ["scansnap", 5]] },
    ],
  },
  {
    slug: "smart-home",
    platforms: [],
    department: "home",
    name: "Smart Home",
    description: "Smart speakers and displays, lighting, plugs, security cameras, doorbells, locks, thermostats and robot vacuums.",
    aliases: ["smart home", "home automation", "smart-home"],
    deviceType: "smart home device",
    priceBands: [60, 200],
    signals: [["smart home", 4], ["smart plug", 5], ["smart bulb", 5], ["smart lighting", 5], ["philips hue", 5], ["smart speaker", 4], ["smart display", 4], ["video doorbell", 5], ["security camera", 4], ["smart lock", 5], ["thermostat", 4], ["robot vacuum", 5], ["homekit", 3], ["matter", 2], ["alexa", 2], ["google home", 3]],
    negativeSignals: [["phone", 3], ["laptop", 3]],
    subcategories: [
      { slug: "smart-speakers-displays", name: "Smart speakers & displays", signals: [["smart speaker", 5], ["smart display", 5], ["echo", 3], ["nest hub", 5], ["homepod", 5]] },
      { slug: "smart-lighting", name: "Smart lighting & plugs", signals: [["smart bulb", 5], ["philips hue", 5], ["smart plug", 5], ["smart lighting", 5]] },
      { slug: "home-security", name: "Security cameras & doorbells", signals: [["security camera", 5], ["video doorbell", 5], ["ring", 3], ["arlo", 5], ["wyze", 4]] },
      { slug: "smart-locks-thermostats", name: "Locks & thermostats", signals: [["smart lock", 5], ["thermostat", 5], ["nest learning", 5]] },
      { slug: "robot-vacuums", name: "Robot vacuums", signals: [["robot vacuum", 5], ["roomba", 5], ["roborock", 5]] },
    ],
  },
  {
    slug: "cameras",
    platforms: [],
    department: "audio-video",
    name: "Cameras & Photography",
    description: "Mirrorless and DSLR cameras, compact and action cameras, lenses and camera gear.",
    aliases: ["cameras", "photography", "cameras & photography", "camera"],
    deviceType: "camera",
    priceBands: [500, 1500],
    signals: [["mirrorless", 5], ["dslr", 5], ["action camera", 5], ["gopro", 5], ["instant camera", 5], ["compact camera", 5], ["camera lens", 4], ["full-frame", 4], ["aps-c", 4], ["canon eos", 5], ["nikon z", 5], ["fujifilm x", 4], ["sony a7", 5], ["sony alpha", 5], ["osmo action", 5], ["insta360", 5], ["vlogging camera", 5]],
    negativeSignals: [["phone", 4], ["smartphone", 5], ["security camera", 5], ["dash cam", 6], ["webcam", 5], ["camera phone", 6]],
    subcategories: [
      { slug: "mirrorless-cameras", name: "Mirrorless cameras", signals: [["mirrorless", 5], ["full-frame", 3], ["aps-c", 3]] },
      { slug: "dslr-cameras", name: "DSLR cameras", signals: [["dslr", 5]] },
      { slug: "action-cameras", name: "Action & 360 cameras", signals: [["action camera", 5], ["gopro", 5], ["insta360", 5], ["osmo action", 5]] },
      { slug: "compact-cameras", name: "Compact & instant cameras", signals: [["compact camera", 5], ["point-and-shoot", 5], ["instant camera", 5], ["instax", 4]] },
      { slug: "lenses", name: "Lenses", signals: [["lens", 4], ["camera lens", 5], ["prime lens", 5], ["zoom lens", 5]] },
    ],
  },
  {
    slug: "gaming",
    platforms: [],
    department: "gaming",
    name: "Gaming",
    description: "Consoles, handheld gaming PCs, controllers, VR headsets and gaming gear.",
    aliases: ["gaming", "video games", "consoles", "game consoles"],
    deviceType: "gaming device",
    priceBands: [100, 500],
    signals: [["console", 4], ["playstation", 5], ["ps5", 5], ["xbox", 5], ["nintendo switch", 5], ["switch 2", 4], ["steam deck", 5], ["rog ally", 5], ["legion go", 5], ["handheld gaming", 5], ["controller", 3], ["gamepad", 4], ["vr headset", 5], ["meta quest", 5]],
    negativeSignals: [["gaming laptop", 6], ["gaming monitor", 6], ["gaming mouse", 5], ["gaming keyboard", 5], ["gaming router", 5], ["gaming headset", 3], ["gaming pc", 5], ["graphics card", 5]],
    subcategories: [
      { slug: "consoles", name: "Consoles", signals: [["console", 5], ["ps5", 5], ["playstation", 5], ["xbox", 5], ["nintendo switch", 5]] },
      { slug: "handhelds", name: "Handheld gaming PCs", signals: [["steam deck", 5], ["rog ally", 5], ["legion go", 5], ["handheld", 4]] },
      { slug: "controllers", name: "Controllers", signals: [["controller", 5], ["gamepad", 5], ["dualsense", 5]] },
      { slug: "vr-headsets", name: "VR & mixed reality", signals: [["vr headset", 5], ["meta quest", 5], ["vision pro", 5], ["mixed reality", 4]] },
    ],
  },
  {
    slug: "tv-home-entertainment",
    platforms: [],
    department: "audio-video",
    name: "TV & Home Entertainment",
    description: "TVs, projectors and home-theater gear.",
    aliases: ["tv", "tvs", "televisions", "home entertainment", "home theater", "projectors"],
    deviceType: "television",
    priceBands: [500, 1500],
    signals: [["oled tv", 5], ["qled", 4], ["mini-led tv", 5], ["4k tv", 5], ["8k tv", 5], ["smart tv", 4], ["television", 4], ["projector", 5], ["home theater", 4], ["av receiver", 5]],
    negativeSignals: [["apple tv", 5], ["fire tv stick", 6], ["streaming stick", 6], ["chromecast", 5]],
    subcategories: [
      { slug: "tvs", name: "TVs", signals: [["oled tv", 5], ["qled", 5], ["mini-led", 4], ["4k tv", 5], ["smart tv", 4], ["television", 5]] },
      { slug: "projectors", name: "Projectors", signals: [["projector", 5], ["short throw", 4]] },
      { slug: "home-theater", name: "Home theater", signals: [["home theater", 5], ["av receiver", 5], ["surround sound", 4]] },
    ],
  },
  {
    slug: "streaming-devices",
    platforms: [],
    department: "audio-video",
    name: "Streaming Devices",
    description: "Streaming sticks and boxes: Roku, Fire TV, Apple TV, Google TV and more.",
    aliases: ["streaming devices", "streaming sticks", "media streamers"],
    deviceType: "streaming device",
    priceBands: [40, 120],
    signals: [["roku", 5], ["fire tv stick", 5], ["fire tv cube", 5], ["apple tv 4k", 5], ["chromecast", 5], ["google tv streamer", 5], ["streaming stick", 5], ["streaming device", 5], ["nvidia shield", 5], ["media streamer", 5]],
    negativeSignals: [["roku tv", 4], ["smart tv", 3]],
    subcategories: [
      { slug: "streaming-sticks", name: "Streaming sticks", signals: [["stick", 4], ["fire tv stick", 5], ["roku streaming stick", 5]] },
      { slug: "streaming-boxes", name: "Streaming boxes", signals: [["apple tv 4k", 5], ["fire tv cube", 5], ["google tv streamer", 5], ["nvidia shield", 5], ["roku ultra", 5]] },
    ],
  },
  {
    slug: "productivity-software",
    platforms: SOFTWARE_PLATFORMS,
    department: "software",
    name: "Office & Productivity",
    description: "Office suites, note-taking, calendars and personal productivity apps.",
    aliases: ["productivity", "productivity software", "office software", "office & productivity", "office"],
    deviceType: "productivity software",
    software: true,
    signals: [["microsoft 365", 5], ["office suite", 5], ["google workspace", 5], ["notion", 4], ["evernote", 5], ["obsidian", 4], ["onenote", 5], ["todoist", 5], ["to-do app", 5], ["calendar app", 5], ["fantastical", 5]],
    negativeSignals: [["laptop", 3], ["phone", 3]],
    subcategories: [
      { slug: "office-suites", name: "Office suites", signals: [["microsoft 365", 5], ["office suite", 5], ["google workspace", 5], ["libreoffice", 5]] },
      { slug: "note-taking", name: "Note-taking", signals: [["note-taking", 5], ["notion", 4], ["evernote", 5], ["obsidian", 5], ["onenote", 5]] },
      { slug: "project-management", name: "Project management", signals: [["project management", 5], ["trello", 5], ["asana", 5], ["clickup", 5], ["monday.com", 5], ["todoist", 4]], legacy: true },
      { slug: "cloud-storage", name: "Cloud storage", signals: [["cloud storage", 5], ["pcloud", 5], ["sync.com", 5], ["icedrive", 5], ["dropbox", 5], ["onedrive", 5], ["google drive", 5], ["box.com", 5]], legacy: true },
      { slug: "password-managers", name: "Password managers", signals: [["password manager", 5], ["1password", 5], ["bitwarden", 5], ["dashlane", 5]], legacy: true },
      { slug: "vpns", name: "VPNs", signals: [["vpn", 5], ["nordvpn", 5], ["expressvpn", 5], ["surfshark", 5], ["proton vpn", 5]], legacy: true },
    ],
  },
  {
    slug: "drones-gadgets",
    platforms: [],
    department: "gadgets",
    name: "Drones & Tech Gadgets",
    description: "Drones, gimbals, 3D printers, item trackers, and other tech gadgets.",
    aliases: ["drones", "gadgets", "tech gadgets", "drones & gadgets", "3d printers"],
    deviceType: "gadget",
    priceBands: [150, 600],
    signals: [["drone", 5], ["dji mini", 5], ["dji air", 5], ["dji mavic", 5], ["gimbal", 4], ["3d printer", 5], ["bambu lab", 5], ["prusa", 5], ["item tracker", 5], ["airtag", 4], ["tile tracker", 5], ["gadget", 2], ["e-bike", 3], ["electric scooter", 3]],
    negativeSignals: [["phone", 3]],
    subcategories: [
      { slug: "drones", name: "Drones", signals: [["drone", 5], ["dji mini", 5], ["dji air", 5], ["dji mavic", 5], ["fpv", 4]] },
      { slug: "gimbals", name: "Gimbals & stabilizers", signals: [["gimbal", 5], ["stabilizer", 4], ["osmo mobile", 5]] },
      { slug: "3d-printers", name: "3D printers", signals: [["3d printer", 5], ["bambu lab", 5], ["prusa", 5], ["filament", 3]] },
      { slug: "trackers", name: "Item trackers", signals: [["airtag", 5], ["item tracker", 5], ["tile tracker", 5], ["smarttag", 5]] },
    ],
  },
  {
    slug: "automotive-tech",
    platforms: [],
    department: "gadgets",
    name: "Automotive Tech",
    description: "Dash cams, CarPlay and Android Auto units, car chargers and EV chargers.",
    aliases: ["automotive", "car tech", "automotive tech", "car electronics"],
    deviceType: "car electronics",
    priceBands: [100, 400],
    signals: [["dash cam", 5], ["dashcam", 5], ["carplay", 4], ["android auto", 4], ["head unit", 5], ["car charger", 5], ["ev charger", 5], ["home ev charger", 5], ["obd", 4], ["car mount", 4], ["jump starter", 5]],
    negativeSignals: [["phone", 2]],
    subcategories: [
      { slug: "dash-cams", name: "Dash cams", signals: [["dash cam", 5], ["dashcam", 5]] },
      { slug: "car-infotainment", name: "CarPlay & Android Auto", signals: [["carplay", 5], ["android auto", 5], ["head unit", 5]] },
      { slug: "ev-chargers", name: "EV chargers", signals: [["ev charger", 5], ["home ev charger", 5], ["level 2 charger", 5]] },
      { slug: "car-accessories", name: "Car chargers & mounts", signals: [["car charger", 5], ["car mount", 5], ["jump starter", 5]] },
    ],
  },
  {
    slug: "mattresses",
    platforms: [],
    department: "home-living",
    name: "Mattresses & Sleep",
    description: "Mattresses, mattress toppers, pillows and bedding.",
    aliases: ["mattresses", "mattress", "sleep", "bedding", "beds", "mattresses & sleep"],
    deviceType: "mattress",
    priceBands: [500, 1300],
    signals: [["mattress", 5], ["memory foam mattress", 5], ["hybrid mattress", 5], ["innerspring", 5], ["mattress topper", 5], ["pillow", 3], ["duvet", 4], ["comforter", 4], ["bed sheets", 4], ["weighted blanket", 4], ["bed frame", 4], ["adjustable base", 4]],
    negativeSignals: [["air mattress pump", 3], ["sleep tracker", 5], ["sleep tracking", 4]],
    subcategories: [
      { slug: "foam-mattresses", name: "Memory foam mattresses", signals: [["memory foam", 5], ["foam mattress", 5]] },
      { slug: "hybrid-mattresses", name: "Hybrid mattresses", signals: [["hybrid mattress", 5], ["pocketed coil", 4], ["innerspring", 4]] },
      { slug: "toppers", name: "Mattress toppers", signals: [["mattress topper", 5], ["topper", 4]] },
      { slug: "pillows", name: "Pillows", signals: [["pillow", 5]] },
      { slug: "bedding", name: "Bedding", signals: [["duvet", 5], ["comforter", 5], ["bed sheets", 5], ["weighted blanket", 5]] },
      { slug: "beds-frames", name: "Beds & frames", signals: [["bed frame", 5], ["adjustable base", 5], ["platform bed", 5]] },
    ],
  },
  {
    slug: "furniture",
    platforms: [],
    department: "home-living",
    name: "Furniture",
    description: "Office chairs, standing desks, gaming chairs, sofas and storage furniture.",
    aliases: ["furniture", "home furniture", "office furniture"],
    deviceType: "furniture",
    priceBands: [250, 700],
    signals: [["office chair", 5], ["ergonomic chair", 5], ["standing desk", 5], ["gaming chair", 5], ["desk chair", 5], ["sofa", 5], ["couch", 4], ["sectional", 4], ["bookshelf", 4], ["dresser", 4], ["herman miller", 5], ["steelcase", 5]],
    negativeSignals: [["laptop", 3], ["monitor arm", 4]],
    subcategories: [
      { slug: "office-chairs", name: "Office chairs", signals: [["office chair", 5], ["ergonomic chair", 5], ["desk chair", 5], ["herman miller", 4], ["steelcase", 4]] },
      { slug: "desks", name: "Desks & standing desks", signals: [["standing desk", 5], ["sit-stand", 5], ["desk", 3]] },
      { slug: "gaming-chairs", name: "Gaming chairs", signals: [["gaming chair", 5], ["secretlab", 5]] },
      { slug: "sofas", name: "Sofas & seating", signals: [["sofa", 5], ["couch", 5], ["sectional", 5], ["recliner", 4]] },
      { slug: "storage-furniture", name: "Storage furniture", signals: [["bookshelf", 5], ["dresser", 5], ["wardrobe", 5], ["shelving", 4]] },
    ],
  },
  {
    slug: "kitchen-appliances",
    platforms: [],
    department: "home-living",
    name: "Kitchen Appliances",
    description: "Coffee machines, air fryers, blenders, mixers, multicookers and other kitchen appliances.",
    aliases: ["kitchen", "kitchen appliances", "small appliances", "cookware"],
    deviceType: "kitchen appliance",
    priceBands: [80, 300],
    signals: [["air fryer", 5], ["espresso machine", 5], ["coffee maker", 5], ["coffee machine", 5], ["blender", 5], ["stand mixer", 5], ["food processor", 5], ["multicooker", 5], ["pressure cooker", 5], ["instant pot", 5], ["toaster", 4], ["kettle", 4], ["microwave", 4], ["slow cooker", 5], ["cookware", 4], ["knife set", 4], ["ninja", 2], ["breville", 4], ["kitchenaid", 4], ["nespresso", 5]],
    negativeSignals: [["phone", 3], ["laptop", 3]],
    subcategories: [
      { slug: "coffee-machines", name: "Coffee & espresso machines", signals: [["espresso machine", 5], ["coffee maker", 5], ["coffee machine", 5], ["nespresso", 5], ["grinder", 3]] },
      { slug: "air-fryers", name: "Air fryers", signals: [["air fryer", 5]] },
      { slug: "blenders-mixers", name: "Blenders & mixers", signals: [["blender", 5], ["stand mixer", 5], ["food processor", 5], ["hand mixer", 5]] },
      { slug: "cookers", name: "Multicookers & pressure cookers", signals: [["multicooker", 5], ["pressure cooker", 5], ["instant pot", 5], ["slow cooker", 5], ["rice cooker", 5]] },
      { slug: "small-appliances", name: "Toasters, kettles & microwaves", signals: [["toaster", 5], ["kettle", 5], ["microwave", 5], ["toaster oven", 5]] },
      { slug: "cookware-knives", name: "Cookware & knives", signals: [["cookware", 5], ["frying pan", 5], ["cast iron", 4], ["knife set", 5], ["chef's knife", 5]] },
    ],
  },
  {
    slug: "home-appliances",
    platforms: [],
    department: "home-living",
    name: "Home Appliances",
    description: "Vacuums, air purifiers, fans, heaters, humidifiers, washers, dryers and refrigerators.",
    aliases: ["home appliances", "appliances", "large appliances", "household appliances"],
    deviceType: "home appliance",
    priceBands: [150, 600],
    signals: [["stick vacuum", 5], ["cordless vacuum", 5], ["upright vacuum", 5], ["vacuum cleaner", 5], ["air purifier", 5], ["dehumidifier", 5], ["humidifier", 5], ["space heater", 5], ["tower fan", 5], ["air conditioner", 5], ["washing machine", 5], ["washer", 3], ["tumble dryer", 5], ["clothes dryer", 5], ["dishwasher", 5], ["refrigerator", 5], ["fridge", 4], ["steam mop", 5], ["dyson", 3]],
    negativeSignals: [["robot vacuum", 6], ["hair dryer", 6], ["hand dryer", 4]],
    subcategories: [
      { slug: "vacuums", name: "Vacuum cleaners", signals: [["stick vacuum", 5], ["cordless vacuum", 5], ["upright vacuum", 5], ["vacuum cleaner", 5], ["steam mop", 4]] },
      { slug: "air-quality", name: "Air purifiers & humidifiers", signals: [["air purifier", 5], ["dehumidifier", 5], ["humidifier", 5]] },
      { slug: "heating-cooling", name: "Heating & cooling", signals: [["space heater", 5], ["tower fan", 5], ["air conditioner", 5], ["fan heater", 5]] },
      { slug: "laundry", name: "Washers & dryers", signals: [["washing machine", 5], ["washer", 4], ["tumble dryer", 5], ["clothes dryer", 5]] },
      { slug: "fridges-dishwashers", name: "Fridges & dishwashers", signals: [["refrigerator", 5], ["fridge", 5], ["dishwasher", 5], ["freezer", 4]] },
    ],
  },
  {
    slug: "fitness-equipment",
    platforms: [],
    department: "health-fitness",
    name: "Fitness Equipment",
    description: "Treadmills, exercise bikes, rowers, weights and home-gym gear.",
    aliases: ["fitness", "fitness equipment", "exercise equipment", "home gym", "sports"],
    deviceType: "fitness equipment",
    priceBands: [200, 1000],
    signals: [["treadmill", 5], ["exercise bike", 5], ["indoor bike", 5], ["spin bike", 5], ["rowing machine", 5], ["rower", 4], ["elliptical", 5], ["dumbbells", 5], ["kettlebell", 5], ["home gym", 5], ["smart gym", 5], ["peloton", 4], ["yoga mat", 5], ["massage gun", 4], ["walking pad", 5]],
    negativeSignals: [["fitness tracker", 6], ["smartwatch", 5], ["fitbit", 5]],
    subcategories: [
      { slug: "treadmills", name: "Treadmills & walking pads", signals: [["treadmill", 5], ["walking pad", 5]] },
      { slug: "exercise-bikes", name: "Exercise bikes", signals: [["exercise bike", 5], ["indoor bike", 5], ["spin bike", 5], ["peloton bike", 5]] },
      { slug: "rowers-ellipticals", name: "Rowers & ellipticals", signals: [["rowing machine", 5], ["rower", 5], ["elliptical", 5]] },
      { slug: "strength", name: "Weights & strength", signals: [["dumbbells", 5], ["kettlebell", 5], ["power rack", 5], ["home gym", 4], ["smart gym", 4]] },
      { slug: "recovery-yoga", name: "Yoga & recovery", signals: [["yoga mat", 5], ["massage gun", 5], ["foam roller", 5]] },
    ],
  },
  {
    slug: "personal-care",
    platforms: [],
    department: "health-fitness",
    name: "Personal Care",
    description: "Electric toothbrushes, shavers, trimmers, hair dryers and stylers, and health devices.",
    aliases: ["personal care", "grooming", "beauty tech", "health devices", "health & personal care"],
    deviceType: "personal care device",
    priceBands: [50, 200],
    signals: [["electric toothbrush", 5], ["water flosser", 5], ["electric shaver", 5], ["shaver", 4], ["beard trimmer", 5], ["trimmer", 3], ["hair dryer", 5], ["hair straightener", 5], ["curling iron", 5], ["airwrap", 5], ["epilator", 5], ["ipl", 3], ["blood pressure monitor", 5], ["smart scale", 4], ["thermometer", 4], ["oral-b", 5], ["philips sonicare", 5]],
    negativeSignals: [["smartwatch", 5], ["lawn trimmer", 6], ["hedge trimmer", 6], ["string trimmer", 6]],
    subcategories: [
      { slug: "oral-care", name: "Toothbrushes & flossers", signals: [["electric toothbrush", 5], ["water flosser", 5], ["oral-b", 5], ["sonicare", 5]] },
      { slug: "shavers-trimmers", name: "Shavers & trimmers", signals: [["shaver", 5], ["beard trimmer", 5], ["trimmer", 4], ["epilator", 5]] },
      { slug: "hair-tools", name: "Hair dryers & stylers", signals: [["hair dryer", 5], ["hair straightener", 5], ["curling iron", 5], ["airwrap", 5]] },
      { slug: "health-devices", name: "Health devices", signals: [["blood pressure monitor", 5], ["smart scale", 5], ["thermometer", 5], ["pulse oximeter", 5]] },
    ],
  },
  {
    slug: "outdoor-garden",
    platforms: [],
    department: "outdoor-diy",
    name: "Outdoor & Garden",
    description: "Lawn mowers, grills, pizza ovens, pressure washers, garden tools and camping gear.",
    aliases: ["outdoor", "garden", "outdoor & garden", "lawn & garden", "camping"],
    deviceType: "outdoor equipment",
    priceBands: [150, 600],
    signals: [["lawn mower", 5], ["robot mower", 5], ["robotic lawn mower", 5], ["grill", 4], ["bbq", 4], ["pizza oven", 5], ["pressure washer", 5], ["leaf blower", 5], ["hedge trimmer", 5], ["string trimmer", 5], ["chainsaw", 5], ["patio", 3], ["camping", 4], ["tent", 4], ["sleeping bag", 5], ["cooler", 3], ["portable power station", 4]],
    negativeSignals: [["phone", 3], ["laptop", 3]],
    subcategories: [
      { slug: "lawn-care", name: "Lawn mowers & lawn care", signals: [["lawn mower", 5], ["robot mower", 5], ["robotic lawn mower", 5], ["string trimmer", 4]] },
      { slug: "grills-ovens", name: "Grills & pizza ovens", signals: [["grill", 5], ["bbq", 5], ["pizza oven", 5], ["smoker", 4]] },
      { slug: "garden-tools", name: "Garden power tools", signals: [["pressure washer", 5], ["leaf blower", 5], ["hedge trimmer", 5], ["chainsaw", 5]] },
      { slug: "camping", name: "Camping gear", signals: [["camping", 5], ["tent", 5], ["sleeping bag", 5], ["cooler", 4], ["portable power station", 4]] },
    ],
  },
  {
    slug: "tools-diy",
    platforms: [],
    department: "outdoor-diy",
    name: "Tools & DIY",
    description: "Power tools, hand tools, measuring tools and workshop gear.",
    aliases: ["tools", "diy", "power tools", "tools & home improvement", "home improvement"],
    deviceType: "tool",
    priceBands: [80, 300],
    signals: [["cordless drill", 5], ["drill", 4], ["impact driver", 5], ["circular saw", 5], ["jigsaw", 4], ["power tool", 5], ["tool kit", 5], ["multimeter", 5], ["stud finder", 5], ["laser level", 5], ["workbench", 4], ["dewalt", 5], ["milwaukee", 4], ["makita", 5], ["ryobi", 5]],
    negativeSignals: [["developer tool", 6], ["ai tool", 6], ["drill down", 4]],
    subcategories: [
      { slug: "power-tools", name: "Power tools", signals: [["cordless drill", 5], ["drill", 4], ["impact driver", 5], ["circular saw", 5], ["jigsaw", 5], ["power tool", 5]] },
      { slug: "hand-tools", name: "Hand tools & tool kits", signals: [["tool kit", 5], ["screwdriver set", 5], ["wrench", 4], ["hand tool", 5]] },
      { slug: "measuring-tools", name: "Measuring tools", signals: [["multimeter", 5], ["stud finder", 5], ["laser level", 5], ["laser measure", 5]] },
    ],
  },
  {
    slug: "baby-kids",
    platforms: [],
    department: "family-travel",
    name: "Baby & Kids",
    description: "Strollers, car seats, baby monitors, high chairs and kids' tech.",
    aliases: ["baby", "kids", "baby & kids", "baby products", "toys"],
    deviceType: "baby product",
    priceBands: [100, 400],
    signals: [["stroller", 5], ["pram", 5], ["car seat", 5], ["baby monitor", 5], ["high chair", 5], ["crib", 5], ["bassinet", 5], ["breast pump", 5], ["baby carrier", 5], ["kids tablet", 4], ["kids smartwatch", 4], ["toddler", 3]],
    negativeSignals: [["laptop", 3]],
    subcategories: [
      { slug: "strollers-car-seats", name: "Strollers & car seats", signals: [["stroller", 5], ["pram", 5], ["car seat", 5]] },
      { slug: "baby-monitors", name: "Baby monitors", signals: [["baby monitor", 5], ["nanit", 5], ["owlet", 5]] },
      { slug: "nursery", name: "Nursery & feeding", signals: [["crib", 5], ["bassinet", 5], ["high chair", 5], ["breast pump", 5], ["bottle warmer", 5]] },
      { slug: "kids-tech", name: "Kids' tech", signals: [["kids tablet", 5], ["kids smartwatch", 5], ["kids headphones", 5]] },
    ],
  },
  {
    slug: "pet-supplies",
    platforms: [],
    department: "family-travel",
    name: "Pet Supplies",
    description: "Pet cameras, automatic feeders, litter boxes, GPS collars and pet beds.",
    aliases: ["pets", "pet supplies", "pet products", "pet tech"],
    deviceType: "pet product",
    priceBands: [50, 200],
    signals: [["pet camera", 5], ["dog camera", 5], ["automatic feeder", 5], ["pet feeder", 5], ["litter box", 5], ["self-cleaning litter", 5], ["gps dog collar", 5], ["dog tracker", 5], ["pet fountain", 5], ["dog bed", 5], ["cat tree", 5], ["furbo", 5]],
    subcategories: [
      { slug: "pet-tech", name: "Pet cameras & trackers", signals: [["pet camera", 5], ["dog camera", 5], ["gps dog collar", 5], ["dog tracker", 5], ["furbo", 5]] },
      { slug: "feeding", name: "Feeders & fountains", signals: [["automatic feeder", 5], ["pet feeder", 5], ["pet fountain", 5]] },
      { slug: "litter", name: "Litter boxes", signals: [["litter box", 5], ["self-cleaning litter", 5]] },
      { slug: "pet-beds", name: "Beds & furniture", signals: [["dog bed", 5], ["cat tree", 5], ["pet bed", 5]] },
    ],
  },
  {
    slug: "luggage-travel",
    platforms: [],
    department: "family-travel",
    name: "Luggage & Travel",
    description: "Suitcases, carry-ons, travel backpacks and travel accessories.",
    aliases: ["luggage", "travel", "luggage & travel", "suitcases", "bags"],
    deviceType: "luggage",
    priceBands: [100, 350],
    signals: [["suitcase", 5], ["carry-on", 5], ["luggage", 5], ["checked bag", 5], ["travel backpack", 5], ["duffel", 4], ["packing cubes", 5], ["travel pillow", 5], ["away luggage", 5], ["samsonite", 5], ["backpack", 4], ["foldsack", 5], ["rucksack", 4], ["daypack", 4], ["messenger", 5], ["city crescent", 5], ["sling", 3], ["pouch", 4], ["messenger bag", 5], ["sling bag", 5], ["crossbody bag", 4], ["tech pouch", 4]],
    subcategories: [
      { slug: "suitcases", name: "Suitcases & carry-ons", signals: [["suitcase", 5], ["carry-on", 5], ["checked bag", 5], ["hardside", 4]] },
      { slug: "travel-bags", name: "Travel backpacks & duffels", signals: [["travel backpack", 8], ["duffel", 5], ["weekender", 4]] },
      { slug: "backpacks", name: "Backpacks", signals: [["backpack", 5], ["foldsack", 5], ["rucksack", 5], ["daypack", 5]] },
      { slug: "messenger-sling", name: "Messenger & sling bags", signals: [["messenger bag", 6], ["messenger", 3], ["sling bag", 6], ["sling", 4], ["crossbody", 4]] },
      { slug: "pouches", name: "Pouches & organizers", signals: [["pouch", 5], ["tech organizer", 5], ["dopp kit", 4]] },
      { slug: "travel-accessories", name: "Travel accessories", signals: [["packing cubes", 5], ["travel pillow", 5], ["luggage tag", 4], ["travel adapter", 4]] },
    ],
  },
  {
    slug: "security-software",
    platforms: SOFTWARE_PLATFORMS,
    department: "security",
    name: "Security & Privacy",
    description: "VPNs, antivirus, password managers, cloud storage and online backup.",
    aliases: ["security", "privacy", "security software", "cybersecurity", "vpn", "antivirus", "cloud storage"],
    deviceType: "security software",
    software: true,
    signals: [["vpn", 5], ["nordvpn", 5], ["expressvpn", 5], ["surfshark", 5], ["proton vpn", 5], ["antivirus", 5], ["malware", 4], ["norton", 5], ["bitdefender", 5], ["kaspersky", 5], ["mcafee", 5], ["password manager", 5], ["1password", 5], ["bitwarden", 5], ["dashlane", 5], ["lastpass", 5], ["cloud storage", 5], ["pcloud", 5], ["sync.com", 5], ["icedrive", 5], ["dropbox", 5], ["onedrive", 4], ["google drive", 4], ["cloud backup", 5], ["online backup", 5], ["backblaze", 5], ["idrive", 5], ["identity theft", 4]],
    negativeSignals: [["router", 3], ["laptop", 3], ["phone", 2]],
    subcategories: [
      { slug: "vpns", name: "VPNs", signals: [["vpn", 5], ["nordvpn", 5], ["expressvpn", 5], ["surfshark", 5], ["proton vpn", 5]] },
      { slug: "antivirus", name: "Antivirus", signals: [["antivirus", 5], ["malware", 4], ["norton", 5], ["bitdefender", 5], ["kaspersky", 5], ["mcafee", 5]] },
      { slug: "password-managers", name: "Password managers", signals: [["password manager", 5], ["1password", 5], ["bitwarden", 5], ["dashlane", 5], ["lastpass", 5]] },
      { slug: "cloud-storage", name: "Cloud storage", signals: [["cloud storage", 5], ["pcloud", 5], ["sync.com", 5], ["icedrive", 5], ["dropbox", 5], ["onedrive", 5], ["google drive", 5], ["box.com", 5]] },
      { slug: "cloud-backup", name: "Cloud backup", signals: [["cloud backup", 5], ["online backup", 5], ["backblaze", 5], ["idrive", 5], ["carbonite", 5]] },
    ],
  },
  {
    slug: "business-software",
    platforms: SOFTWARE_PLATFORMS,
    department: "business",
    name: "Business Software",
    description: "Project management, CRM, email marketing, SEO, accounting and team collaboration tools.",
    aliases: ["business", "business software", "saas", "crm", "project management", "marketing software"],
    deviceType: "business software",
    software: true,
    signals: [["project management", 5], ["asana", 5], ["trello", 5], ["clickup", 5], ["monday.com", 5], ["zoho projects", 5], ["jira", 4], ["crm", 5], ["salesforce", 5], ["hubspot", 5], ["pipedrive", 5], ["email marketing", 5], ["mailchimp", 5], ["convertkit", 5], ["seo tool", 5], ["semrush", 5], ["ahrefs", 5], ["accounting software", 5], ["quickbooks", 5], ["xero", 5], ["freshbooks", 5], ["slack", 4], ["microsoft teams", 5], ["help desk", 4], ["zendesk", 5]],
    negativeSignals: [["laptop", 3], ["phone", 2]],
    subcategories: [
      { slug: "project-management", name: "Project management", signals: [["project management", 5], ["asana", 5], ["trello", 5], ["clickup", 5], ["monday.com", 5], ["zoho projects", 5], ["jira", 4], ["kanban", 3]] },
      { slug: "crm", name: "CRM", signals: [["crm", 5], ["salesforce", 5], ["hubspot", 5], ["pipedrive", 5]] },
      { slug: "email-marketing", name: "Email marketing", signals: [["email marketing", 5], ["mailchimp", 5], ["convertkit", 5], ["newsletter", 3]] },
      { slug: "seo-tools", name: "SEO tools", signals: [["seo tool", 5], ["semrush", 5], ["ahrefs", 5], ["keyword research", 4]] },
      { slug: "accounting", name: "Accounting", signals: [["accounting software", 5], ["quickbooks", 5], ["xero", 5], ["freshbooks", 5], ["invoicing", 3]] },
      { slug: "collaboration", name: "Collaboration & communication", signals: [["slack", 5], ["microsoft teams", 5], ["video conferencing", 4], ["help desk", 4], ["zendesk", 5]] },
    ],
  },
  {
    slug: "website-ecommerce",
    platforms: SOFTWARE_PLATFORMS,
    department: "web",
    name: "Websites & Ecommerce",
    description: "Website builders, ecommerce platforms, web and WordPress hosting, VPS and domains.",
    aliases: ["websites", "ecommerce", "web hosting", "hosting", "website builders", "website tools"],
    deviceType: "website platform",
    software: true,
    signals: [["website builder", 5], ["wix", 5], ["squarespace", 5], ["web hosting", 5], ["bluehost", 5], ["hostinger", 5], ["siteground", 5], ["dreamhost", 5], ["wordpress hosting", 5], ["vps hosting", 5], ["vps", 4], ["domain registrar", 5], ["namecheap", 5], ["godaddy", 5], ["shopify", 5], ["woocommerce", 5], ["bigcommerce", 5], ["ecommerce platform", 5], ["online store", 4]],
    negativeSignals: [["laptop", 3]],
    subcategories: [
      { slug: "website-builders", name: "Website builders", signals: [["website builder", 5], ["wix", 5], ["squarespace", 5], ["webflow", 4]] },
      { slug: "ecommerce-platforms", name: "Ecommerce platforms", signals: [["shopify", 5], ["woocommerce", 5], ["bigcommerce", 5], ["ecommerce platform", 5], ["online store", 4]] },
      { slug: "web-hosting", name: "Web hosting", signals: [["web hosting", 5], ["bluehost", 5], ["hostinger", 5], ["siteground", 5], ["dreamhost", 5], ["shared hosting", 5]] },
      { slug: "wordpress-hosting", name: "WordPress hosting", signals: [["wordpress hosting", 5], ["managed wordpress", 5], ["wp engine", 5], ["kinsta", 5]] },
      { slug: "vps-hosting", name: "VPS hosting", signals: [["vps hosting", 5], ["vps", 4], ["virtual private server", 5]] },
      { slug: "domains", name: "Domains", signals: [["domain registrar", 5], ["domain name", 4], ["namecheap", 5], ["godaddy", 5]] },
    ],
  },
  {
    slug: "creative-software",
    platforms: SOFTWARE_PLATFORMS,
    department: "creative",
    name: "Design & Creative",
    description: "Design, photo editing, video editing and writing software.",
    aliases: ["creative", "design", "design software", "creative software", "video editing", "photo editing"],
    deviceType: "creative software",
    software: true,
    signals: [["graphic design", 5], ["design software", 5], ["figma", 5], ["canva", 5], ["illustrator", 4], ["affinity designer", 5], ["photo editor", 5], ["photo editing", 5], ["photoshop", 5], ["lightroom", 5], ["video editor", 5], ["video editing", 5], ["premiere pro", 5], ["davinci resolve", 5], ["final cut", 5], ["writing app", 5], ["scrivener", 5], ["ulysses", 4]],
    negativeSignals: [["camera", 3], ["laptop", 3], ["monitor", 3]],
    subcategories: [
      { slug: "design-software", name: "Design software", signals: [["graphic design", 5], ["design software", 5], ["figma", 5], ["canva", 5], ["illustrator", 4], ["affinity designer", 5]] },
      { slug: "photo-editing", name: "Photo editing", signals: [["photo editor", 5], ["photo editing", 5], ["photoshop", 5], ["lightroom", 5]] },
      { slug: "video-editing", name: "Video editing", signals: [["video editor", 5], ["video editing", 5], ["premiere pro", 5], ["davinci resolve", 5], ["final cut", 5]] },
      { slug: "writing-tools", name: "Writing tools", signals: [["writing app", 5], ["scrivener", 5], ["ulysses", 4], ["distraction-free writing", 5]] },
    ],
  },
];

export const INTENTS: Array<{ slug: string; name: string; signals: Signal[] }> = [
  { slug: "buy-now", name: "Buy now", signals: [["best price", 3], ["deal", 2], ["discount", 2], ["on sale", 3], ["buy", 1], ["worth buying", 3], ["should you buy", 4], ["verdict", 1]] },
  { slug: "comparison", name: "Comparison", signals: [[" vs ", 5], ["versus", 5], ["compared", 3], ["comparison", 4], ["alternatives", 3]] },
  { slug: "setup", name: "Setup", signals: [["how to", 3], ["setup", 3], ["set up", 3], ["install", 3], ["configure", 3], ["getting started", 4], ["step-by-step", 3]] },
  { slug: "productivity", name: "Productivity", signals: [["productivity", 4], ["workflow", 3], ["multitasking", 3], ["office", 2], ["note-taking", 3]] },
  { slug: "developer", name: "Developer", signals: [["developer", 4], ["programming", 4], ["coding", 3], ["software engineer", 4], ["compile", 2]] },
  { slug: "gaming", name: "Gaming", signals: [["gaming", 4], ["gamer", 4], ["fps", 2], ["esports", 4], ["frame rate", 3]] },
  { slug: "creator", name: "Creator", signals: [["creator", 4], ["video editing", 4], ["photo editing", 4], ["content creation", 4], ["streaming", 2], ["color accurate", 3]] },
  { slug: "business", name: "Business", signals: [["business", 3], ["enterprise", 4], ["professional", 2], ["team", 1], ["security features", 2], ["fleet", 2]] },
];

export const PLATFORMS: Array<{ slug: string; name: string; signals: Signal[] }> = [
  { slug: "windows", name: "Windows", signals: [["windows 11", 5], ["windows 10", 5], ["windows", 3]] },
  { slug: "macos", name: "macOS", signals: [["macos", 5], ["mac os", 5], ["macbook", 4], ["imac", 4]] },
  { slug: "chromeos", name: "ChromeOS", signals: [["chromeos", 5], ["chrome os", 5], ["chromebook", 4]] },
  { slug: "ios", name: "iOS / iPadOS", signals: [["ios", 4], ["ipados", 5], ["iphone", 4], ["ipad", 3]] },
  { slug: "android", name: "Android", signals: [["android", 5], ["pixel", 2], ["galaxy", 2]] },
  { slug: "linux", name: "Linux", signals: [["linux", 5], ["ubuntu", 5], ["fedora", 5], ["debian", 5]] },
  { slug: "web", name: "Web", signals: [["web app", 5], ["browser-based", 5], ["saas", 3], ["in the browser", 4]] },
];

export const PRICE_TIERS: Array<{ slug: string; name: string; signals: Signal[] }> = [
  { slug: "budget", name: "Budget", signals: [["budget", 4], ["affordable", 3], ["cheap", 3], ["entry-level", 3], ["under $", 3]] },
  { slug: "mid-range", name: "Mid-range", signals: [["mid-range", 5], ["midrange", 5], ["value", 1]] },
  { slug: "premium", name: "Premium", signals: [["premium", 3], ["flagship", 4], ["high-end", 4], ["luxury", 3]] },
  { slug: "free", name: "Free", signals: [["free plan", 4], ["free tier", 4], ["open source", 3], ["free and open", 4]] },
  { slug: "subscription", name: "Subscription", signals: [["per month", 3], ["/month", 3], ["subscription", 3], ["per seat", 3], ["pro plan", 2]] },
];

export const CATEGORY_BY_SLUG = new Map(CATEGORIES.map((c) => [c.slug, c]));

export function categoryName(slug: string | null | undefined): string | undefined {
  return slug ? CATEGORY_BY_SLUG.get(slug)?.name : undefined;
}

export function subcategoryName(categorySlug: string | null | undefined, slug: string | null | undefined): string | undefined {
  if (!categorySlug || !slug) return undefined;
  return CATEGORY_BY_SLUG.get(categorySlug)?.subcategories.find((s) => s.slug === slug)?.name;
}

/** The intents that describe how someone will use a product. The rest (buy now, comparison, setup) describe the article, so they are never shown publicly as "Best for" or "Use case". */
export const USAGE_INTENTS: ReadonlySet<string> = new Set(["productivity", "developer", "gaming", "creator", "business"]);

/** The signal weight a headline and summary need to state a product's use case (ingestion and display). */
export const USE_CASE_MIN_STRENGTH = 4;

/** Categories where a computing use ("Gaming", "Business") says nothing about the product: home, body, travel and outdoor goods. */
const NO_USAGE_CATEGORIES: ReadonlySet<string> = new Set(["mattresses", "furniture", "kitchen-appliances", "home-appliances", "fitness-equipment", "personal-care", "outdoor-garden", "tools-diy", "baby-kids", "pet-supplies", "luggage-travel", "automotive-tech"]);
export const usageAllowed = (categorySlug: string | null | undefined) => !NO_USAGE_CATEGORIES.has(categorySlug ?? "");

const USAGE_WORD = () => new RegExp(`(?<![a-z0-9])(?:${INTENTS.filter((i) => USAGE_INTENTS.has(i.slug)).flatMap((i) => i.signals.map(([w]) => w)).join("|")})(?![a-z0-9])`);
const NEGATION = /\b(?:not(?! (?:only|just)\b)|no(?![\w-])|never|nor|without|isn['’]?t|aren['’]?t|wasn['’]?t|don['’]?t|doesn['’]?t|can['’]?t|cannot|won['’]?t|struggl\w*|poor(?:ly)?|bad(?:ly)?|weak|terrible|lousy|unsuit\w*|disappoint\w*|forget|avoid|skip|rather than|instead of)\b/;

/** `text` (lower case) without the clauses that deny a use: "not for gaming", "struggles with gaming". */
export function affirmedUse(text: string): string {
  const use = USAGE_WORD();
  return text.split(/[.!?;:,\n]|\b(?=(?:but|though|although|however|yet)\b)/).filter((clause) => !(use.test(clause) && NEGATION.test(clause))).join(". ");
}

/** The one filter every public "Best for" / "Use case" list goes through. */
export function usageIntents<T extends { slug: string }>(list: readonly T[], categorySlug: string | null | undefined): T[] {
  return usageAllowed(categorySlug) ? list.filter((i) => USAGE_INTENTS.has(i.slug)) : [];
}

/** Device categories a bag, a case or other carried goods can never belong to. */
export const COMPUTER_CATEGORIES: ReadonlySet<string> = new Set(["laptops", "desktops", "tablets", "phones"]);
/** Words of a product name that say it is not a computer or phone (matched as substrings, as the database does). */
export const NOT_A_COMPUTER = ["bag", "backpack", "workpack", "totepack", "messenger", "sling", "duffel", "duffle", "holdall", "weekender", "satchel", "pouch", "tote", "tech folio", "caddy", "laptop case", "laptop roller", "laptop brief", "briefcase", "foldsack", "rucksack", "daypack", "crescent", "sleeve", "suitcase", "luggage", "carry-on", "carry on", "packing cube", "tumbler", "flashlight", "power bank", "topload", "for macbook", "for ipad"];
/** Phrases holding such a word that still name a device: an extra it comes with, or a feature of a phone. */
export const stillADevice = (word: string) => [`with ${word}`, `with a ${word}`, `+ ${word}`, `${word} phone`, `${word} bundle`, ` and ${word}`, `& ${word}`, `free ${word}`, `free laptop ${word}`, `carrying ${word}`, `includes ${word}`, `including ${word}`, `${word} included`, `includes laptop ${word}`, `includes carry ${word}`, `with carry ${word}`, ...(word === "sling" ? ["slingshot"] : []), ...(word === "flashlight" || word === "power bank" ? ["smartphone", "rugged phone"] : [])];
/** Brands that make carried goods only: their model names ("City Pack", "The Large") often say nothing. */
export const CARRY_BRANDS = ["Aer", "Away", "Bellroy", "Cotopaxi", "Evergoods", "Fjallraven", "Nomatic", "Peak Design", "Samsonite", "TOM BIHN"];
const CARRY_SLUGS = new Set(CARRY_BRANDS.map((b) => slugify(b)));

export function notAComputer(productName: string, brand?: string | null): boolean {
  const name = productName.toLowerCase();
  if (brand && CARRY_SLUGS.has(slugify(brand))) return true;
  if (CARRY_BRANDS.some((b) => name.startsWith(`${b.toLowerCase()} `))) return true;
  return NOT_A_COMPUTER.some((w) => name.includes(w) && !stillADevice(w).some((e) => name.includes(e)));
}
/** A name or headline without the extras a device comes with ("… with Backpack", "Carry Bag Included"). */
export const withoutExtras = (text: string) => NOT_A_COMPUTER.flatMap((w) => stillADevice(w)).reduce((t, phrase) => t.replaceAll(phrase, " "), text.toLowerCase());

const DEVICE_NOUN = /^(?:laptop|notebook|ultrabook|chromebook|macbook|tablet|ipad|phone|smartphone|handset|computer|pc|machine|convertible|desktop)s?$/;
const CARRIED_NOUN = /^(?:backpack|daypack|rucksack|pack|sling|messenger|briefcase|sleeve|tote|duffel|duffle|bag|topload|toploader|pouch|roller|satchel|holdall|weekender|foldsack|suitcase)s?$/;
/** Words that are carried goods only after one of these ("a ballistic brief", never "a strong case for Windows"). */
const QUALIFIED_NOUN = /\b(?:(?:laptop|ballistic|leather|nylon) brief|(?:laptop|protective|folio|leather|canvas|carrying) case)$/;
const PHRASE_END = /[.,;:!?(]|\b(?:with|that|which|for|from|sold|to|and|in|on|of|by|whose|plus|offering|featuring|has|built|made|designed|you)\b/;

/**
 * Whether the headline or the summary's own description says the item is carried goods: "… backpack
 * review", "A commuter backpack …", "… with a laptop compartment". A summary describing a device
 * ("A budget laptop sold with a backpack") says the opposite.
 */
export function carriedByText(title: string | null | undefined, summary: string | null | undefined): boolean {
  const first = (summary ?? "").trim().toLowerCase().split(/(?<=[.!?])\s/)[0];
  const opening = /^(?:an?\s+|[^.,;:]{0,80}?\bis\s+an?\s+)/.exec(first);
  const phrase = opening ? first.slice(opening[0].length).split(PHRASE_END)[0].trim() : "";
  const head = phrase.split(/\s+/).pop() ?? "";
  if (DEVICE_NOUN.test(head)) return false;
  if (CARRIED_NOUN.test(head) || QUALIFIED_NOUN.test(phrase)) return true;
  if (/\b(?:laptop|macbook)[ -](?:compartment|pocket)\b/.test(first)) return true;
  const named = /([a-z-]+) review\b/.exec(withoutExtras(title ?? ""))?.[1] ?? "";
  return CARRIED_NOUN.test(named);
}

const DEVICE_WORD = "(?:smart ?phone|phone|iphone|laptop|macbook|tablet|ipad)s?";
const ADD_ON = new RegExp(`\\b(?:attachment|add-?on|accessory|dongle)s? (?:for|to) (?:(?:your|a|an|any|the) )?${DEVICE_WORD}\\b|\\b${DEVICE_WORD} (?:camera )?(?:attachment|add-?on|accessory)\\b`, "i");
/** True when a headline says the item is an add-on for a computer or phone, so not one itself. */
export const addOnHeadline = (headline: string) => ADD_ON.test(headline);

export const misfiled = (categorySlug: string | null | undefined, productName: string, brand?: string | null) => Boolean(categorySlug && COMPUTER_CATEGORIES.has(categorySlug) && notAComputer(productName, brand));

/** A stored row as shown publicly: a filing its own name rules out is hidden until reclassify corrects it. */
export function filed<T extends { categorySlug?: string | null; subcategorySlug?: string | null; productName?: string; name?: string; brand?: string | null }>(row: T): T {
  return misfiled(row.categorySlug, row.productName ?? row.name ?? "", row.brand) ? { ...row, categorySlug: null, subcategorySlug: null } : row;
}

/** The stored text an intent must be evidenced by (never the body: a passing mention there says nothing). */
export type UsageContext = { title?: string | null; productName?: string | null; summary?: string | null };

/** Whether `text` (lower case) uses a signal word as a word of its own. */
const says = (text: string, word: string) => new RegExp(`(?<![a-z0-9])${word}(?![a-z0-9])`).test(text);

type IntentTag = { isOverride?: boolean | null; source?: string | null; reviewState?: string | null; categoryTag: { slug: string } };
/** A tag an editor set, accepted or imported: it needs no evidence in the text. */
const editorTag = (t: Omit<IntentTag, "categoryTag">) => Boolean(t.isOverride || t.reviewState === "ACCEPTED" || t.source === "ADMIN" || t.source === "CSV");

/**
 * The usage-intent tags of one review that may be shown (the classifier's rule, applied at read time
 * so old rows are right before reclassify runs): the name, headline or summary names the use, or an
 * editor set it.
 */
export function shownIntentTags<T extends IntentTag>(categorySlug: string | null | undefined, tags: readonly T[], ctx: UsageContext): T[] {
  const text = affirmedUse(`${ctx.productName ?? ""}\n${ctx.title ?? ""}\n${ctx.summary ?? ""}`.toLowerCase());
  const evidenced = (slug: string) => Boolean(INTENTS.find((i) => i.slug === slug)?.signals.some(([word]) => says(text, word)));
  return usageAllowed(categorySlug) ? tags.filter((t) => USAGE_INTENTS.has(t.categoryTag.slug) && (editorTag(t) || evidenced(t.categoryTag.slug))) : [];
}

/**
 * The stored use case as shown publicly: an editor's own words, else a usage intent (never "Setup" or
 * "Comparison") that the headline or summary states strongly enough for ingestion to store it today.
 */
export function usageText(value: string | null | undefined, overrides: unknown, categorySlug: string | null | undefined, ctx: UsageContext): string | null {
  const edited = (overrides as { useCase?: { value?: string } } | null | undefined)?.useCase?.value?.trim();
  if (edited) return edited;
  if (!usageAllowed(categorySlug)) return null;
  const intent = INTENTS.find((i) => USAGE_INTENTS.has(i.slug) && i.name === value);
  const text = affirmedUse(`${ctx.title ?? ""}\n${ctx.summary ?? ""}`.toLowerCase());
  const strength = intent?.signals.reduce((sum, [word, weight]) => sum + (says(text, word) ? weight : 0), 0) ?? 0;
  return strength >= USE_CASE_MIN_STRENGTH ? value! : null;
}

type PlatformTag = { isOverride?: boolean | null; source?: string | null; reviewState?: string | null; categoryTag: { slug: string } };
export type PlatformContext = { title?: string | null; productName?: string | null; entities?: { platform?: string | null; confidences?: unknown; overrides?: unknown } | null };

const platformOf = (value: string | null | undefined) => PLATFORMS.find((p) => p.slug === value?.trim().toLowerCase() || p.name.toLowerCase() === value?.trim().toLowerCase());

/**
 * Whether a stored platform may still be shown (the classifier's rule, applied at read time so old
 * rows are right before reclassify runs): the headline names it, the source's own field stated it,
 * or an editor set it.
 */
export function platformEvidenced(slug: string, ctx: PlatformContext): boolean {
  const e = ctx.entities;
  if (platformOf((e?.overrides as { platform?: { value?: string } } | null | undefined)?.platform?.value)?.slug === slug) return true;
  if (platformOf(e?.platform)?.slug === slug && ((e?.confidences as { platform?: number } | null | undefined)?.platform ?? 0) >= 0.95) return true;
  const headline = stripPlatformNoise(`${ctx.productName ?? ""} \n ${ctx.title ?? ""}`.toLowerCase());
  return Boolean(PLATFORMS.find((p) => p.slug === slug)?.signals.some(([word]) => new RegExp(`(?<![a-z0-9])${word}(?![a-z0-9])`).test(headline)));
}

/** The platform tags of one review that may be shown. */
export function shownPlatformTags<T extends PlatformTag>(categorySlug: string | null | undefined, tags: readonly T[], ctx: PlatformContext): T[] {
  return tags.filter((t) => platformAllowed(categorySlug, t.categoryTag.slug) && (t.isOverride || t.reviewState === "ACCEPTED" || t.source === "ADMIN" || t.source === "CSV" || (!wrongSystem(categorySlug, t.categoryTag.slug, ctx.productName) && platformEvidenced(t.categoryTag.slug, ctx))));
}

/** The stored platform value as shown publicly, under the same evidence rule. */
export function shownPlatformText(categorySlug: string | null | undefined, ctx: PlatformContext): string | null {
  const value = platformText(categorySlug, ctx.entities?.platform);
  if (!value) return null;
  const known = platformOf(value);
  const edited = (ctx.entities?.overrides as { platform?: unknown } | null | undefined)?.platform;
  if (edited) return value;
  if (known) return !wrongSystem(categorySlug, known.slug, ctx.productName) && platformEvidenced(known.slug, ctx) ? value : null;
  return ((ctx.entities?.confidences as { platform?: number } | null | undefined)?.platform ?? 0) >= 0.95 ? value : null;
}

/** Phones, tablets and watches whose own name says which system they run. */
const DEVICE_SYSTEMS: Array<[system: "ios" | "android", name: RegExp]> = [
  ["ios", /\b(?:iphone|ipad|apple watch)/i],
  ["android", /\b(?:google pixel|pixel (?:\d|fold|tablet|watch)|samsung galaxy(?! book)|galaxy (?:[szamf] ?\d|z (?:fold|flip)|tab|watch|note)|motorola|moto [a-z]|razr|oneplus|nothing phone|xperia)/i],
];

/**
 * True when the product's name rules a platform out: a headline mentioning a rival ("better than the
 * iPhone?") never makes an Android device iOS, or the reverse. A name holding both rules out neither.
 */
export function wrongSystem(categorySlug: string | null | undefined, platformSlug: string, productName: string | null | undefined): boolean {
  if (!["phones", "tablets", "wearables"].includes(categorySlug ?? "") || /\s(?:vs\.?|versus)\s/i.test(productName ?? "")) return false;
  const systems = DEVICE_SYSTEMS.filter(([, re]) => re.test(productName ?? "")).map(([system]) => system);
  return systems.length === 1 && (platformSlug === "ios" || platformSlug === "android") && platformSlug !== systems[0];
}

/** Whether a platform tag may be shown or assigned for a category. */
export function platformAllowed(categorySlug: string | null | undefined, platformSlug: string): boolean {
  return Boolean(categorySlug && CATEGORY_BY_SLUG.get(categorySlug)?.platforms.includes(platformSlug));
}

/**
 * A stored platform value (a platform name, or a source's own wording) for display or storage: null
 * when the category has no platforms, or the value is a known platform the category can't carry.
 */
export function platformText(categorySlug: string | null | undefined, value: string | null | undefined): string | null {
  if (!value || !categorySlug || !CATEGORY_BY_SLUG.get(categorySlug)?.platforms.length) return null;
  const v = value.trim().toLowerCase();
  const known = PLATFORMS.find((p) => p.slug === v || p.name.toLowerCase() === v);
  return !known || platformAllowed(categorySlug, known.slug) ? value : null;
}

/** Phrases that contain a platform word without naming a platform. */
export function stripPlatformNoise(text: string): string {
  return text.replace(/\b(?:return|refund|delivery|trial) windows?\b/gi, " ");
}
