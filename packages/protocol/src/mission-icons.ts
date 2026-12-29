import type { MissionColor } from "./missions.ts";

/**
 * The line icons a project can have. One is stored in `icon` as its emoji followed by U+FE0E, so an app
 * from before shows the emoji. An emoji without U+FE0E is the person's own and stays an emoji.
 */
export interface MissionIcon {
  emoji: string;
  /** Its name in Lucide. */
  icon: string;
  label: string;
  /** What a name that leads to it gets. */
  color: MissionColor;
  /** Small letters, no accents. The first row with a word is the one a name leads to. */
  words: readonly string[];
}

const row = (
  emoji: string,
  icon: string,
  label: string,
  color: MissionColor,
  words: string,
): MissionIcon => ({ emoji, icon, label, color, words: words.split(" ") });

export const missionIcons: readonly MissionIcon[] = [
  row("📁", "folder", "Folder", "grey", "folder archive misc various stuff general"),
  row(
    "💻",
    "code",
    "Code",
    "blue",
    "code coding programming program software developer development dev script refactor frontend library sdk",
  ),
  row("⌨", "terminal", "Terminal", "grey", "terminal shell cli command console bash linux"),
  row(
    "🗄",
    "database",
    "Database",
    "teal",
    "database db sql data storage backup postgres sqlite migration",
  ),
  row(
    "🔌",
    "plug",
    "Plug",
    "orange",
    "api plugin integration connector connect webhook extension mcp",
  ),
  row("🐛", "bug", "Bug", "red", "bug bugfix debug debugging crash error issue defect flaky"),
  row(
    "🔧",
    "wrench",
    "Spanner",
    "green",
    "fix repair maintenance maintain tool tools tooling setup configure config spanner wrench",
  ),
  row(
    "🔨",
    "hammer",
    "Hammer",
    "brown",
    "build builder construction renovation renovate diy hammer workshop",
  ),
  row(
    "⚙",
    "settings",
    "Gear",
    "grey",
    "settings automation automate machine engine system infrastructure infra devops gear",
  ),
  row(
    "⚡",
    "zap",
    "Lightning",
    "orange",
    "performance fast faster speed energy electricity electric power lightning quick optimize",
  ),
  row(
    "🚀",
    "rocket",
    "Rocket",
    "purple",
    "launch startup ship release rocket mvp deploy deployment",
  ),
  row("🖥", "monitor", "Screen", "blue", "desktop computer screen monitor pc windows display"),
  row("📱", "smartphone", "Phone", "blue", "phone mobile android iphone ios app smartphone tablet"),
  row(
    "🌐",
    "globe",
    "Globe",
    "teal",
    "website web site internet online browser domain global world translation translate language seo",
  ),
  row("☁", "cloud", "Cloud", "blue", "cloud hosting server weather forecast"),
  row("🤖", "bot", "Robot", "purple", "bot robot robotics ai agent agents chatbot assistant llm"),
  row(
    "🧠",
    "brain",
    "Brain",
    "pink",
    "brain mind thinking think psychology mental memory learning ml",
  ),
  row(
    "🔬",
    "microscope",
    "Microscope",
    "teal",
    "research study analysis investigate investigation microscope biology lab",
  ),
  row(
    "🧪",
    "flask-conical",
    "Flask",
    "purple",
    "test testing tests experiment science chemistry prototype trial qa flask",
  ),
  row("⚛", "atom", "Atom", "blue", "atom physics react quantum nuclear"),
  row("🧬", "dna", "DNA", "green", "dna genetics gene genealogy ancestry"),
  row(
    "🔭",
    "telescope",
    "Telescope",
    "purple",
    "telescope astronomy explore discovery vision roadmap future",
  ),
  row(
    "📊",
    "chart-column",
    "Bar chart",
    "blue",
    "chart report reporting statistics stats analytics metrics dashboard kpi survey poll",
  ),
  row(
    "📈",
    "trending-up",
    "Rising line",
    "green",
    "growth grow sales invest investment investing stocks trading trend revenue progress",
  ),
  row("🎯", "target", "Target", "red", "goal target focus objective okr strategy aim"),
  row(
    "📋",
    "clipboard-list",
    "Clipboard",
    "grey",
    "plan planning checklist requirements spec inventory clipboard audit",
  ),
  row(
    "✅",
    "list-checks",
    "Ticked list",
    "green",
    "todo task tasks chores errands organise organize productivity routine habit triage",
  ),
  row(
    "📅",
    "calendar",
    "Calendar",
    "red",
    "calendar schedule event events appointment date weekly monthly daily agenda week year",
  ),
  row("🕐", "clock", "Clock", "grey", "time clock hours overtime history timesheet"),
  row(
    "⏱",
    "timer",
    "Timer",
    "orange",
    "timer stopwatch countdown deadline sprint tracking tracker time",
  ),
  row("⏰", "alarm-clock", "Alarm clock", "red", "alarm reminder wake morning time"),
  row(
    "📝",
    "notebook-pen",
    "Notebook",
    "brown",
    "note notes notebook journal diary draft minutes exam",
  ),
  row("✏", "pencil", "Pencil", "orange", "writing write edit editing sketch pencil rewrite"),
  row("🪶", "feather", "Feather", "purple", "feather poem poetry novel story fiction author"),
  row(
    "📖",
    "book-open",
    "Open book",
    "brown",
    "book books reading read manual documentation docs guide wiki handbook recipe recipes tutorial",
  ),
  row(
    "📚",
    "library",
    "Bookshelf",
    "brown",
    "bookshelf collection catalogue catalog literature reference references knowledge",
  ),
  row(
    "🎓",
    "graduation-cap",
    "Graduation cap",
    "blue",
    "school university college course courses class lesson education thesis student degree learn teach teaching training homework dissertation",
  ),
  row(
    "📰",
    "newspaper",
    "Newspaper",
    "grey",
    "news newspaper newsletter article articles press magazine blog",
  ),
  row(
    "📄",
    "file-text",
    "Document",
    "grey",
    "document documents paper papers contract form forms pdf cv resume application page",
  ),
  row("📌", "pin", "Pin", "red", "pin board important"),
  row("🔖", "bookmark", "Bookmark", "teal", "bookmark bookmarks links save"),
  row("🏷", "tag", "Label", "orange", "tag label price prices pricing brand branding discount"),
  row(
    "💡",
    "lightbulb",
    "Light bulb",
    "orange",
    "idea ideas brainstorm concept innovation inspiration light lighting lamp",
  ),
  row(
    "🎨",
    "palette",
    "Palette",
    "pink",
    "design art redesign theme colour color colours colors creative illustration paint painting ui ux palette",
  ),
  row("🖌", "brush", "Brush", "purple", "brush decorate decoration makeup style styling"),
  row(
    "📐",
    "ruler",
    "Ruler",
    "teal",
    "ruler measure measurement architecture architect geometry layout blueprint",
  ),
  row(
    "🧩",
    "puzzle",
    "Puzzle",
    "green",
    "puzzle puzzles module component components problem problems solve",
  ),
  row(
    "📦",
    "package",
    "Parcel",
    "brown",
    "package parcel packaging delivery shipping shipment product products order orders logistics warehouse",
  ),
  row("🧊", "box", "Cube", "teal", "box cube 3d model modelling modeling printing container"),
  row("🧱", "brick-wall", "Bricks", "red", "brick bricks wall lego foundation framework platform"),
  row("🗂", "layers", "Layers", "blue", "layers stack portfolio template templates"),
  row(
    "🏠",
    "house",
    "House",
    "green",
    "home house flat apartment household mortgage rent room smarthome",
  ),
  row(
    "🏢",
    "building-2",
    "Building",
    "grey",
    "office company building business corporate property tenant landlord",
  ),
  row(
    "🏛",
    "landmark",
    "Columns",
    "brown",
    "bank museum government council tax taxes politics heritage",
  ),
  row(
    "🏪",
    "store",
    "Shop",
    "orange",
    "shop store shopfront retail ecommerce market marketplace webshop",
  ),
  row("🏭", "factory", "Factory", "grey", "factory manufacturing production industry industrial"),
  row("🛋", "sofa", "Sofa", "brown", "sofa furniture interior living bedroom"),
  row(
    "🔑",
    "key",
    "Key",
    "orange",
    "key keys password passwords login access auth authentication licence license",
  ),
  row("🔒", "lock", "Lock", "grey", "lock private privacy secret secure encryption"),
  row(
    "🛡",
    "shield",
    "Shield",
    "blue",
    "shield security protection safety insurance compliance risk gdpr",
  ),
  row(
    "⚖",
    "scale",
    "Scales",
    "brown",
    "law legal court justice compare comparison scales balance policy decision",
  ),
  row(
    "💼",
    "briefcase",
    "Briefcase",
    "brown",
    "work job jobs career client clients customer consulting freelance interview briefcase",
  ),
  row(
    "💰",
    "piggy-bank",
    "Piggy bank",
    "pink",
    "money budget savings saving finance finances financial pension",
  ),
  row(
    "💳",
    "credit-card",
    "Card",
    "blue",
    "payment payments card billing checkout subscription subscriptions pay",
  ),
  row(
    "🧾",
    "receipt",
    "Receipt",
    "green",
    "receipt receipts invoice invoices expense expenses accounting bookkeeping accounts",
  ),
  row(
    "🧮",
    "calculator",
    "Calculator",
    "grey",
    "calculator maths math calculate calculation numbers arithmetic algebra",
  ),
  row(
    "👥",
    "users",
    "People",
    "blue",
    "team people community group members hiring recruiting staff hr club friends social crm",
  ),
  row("👶", "baby", "Baby", "pink", "baby child children kid kids parenting nursery toddler"),
  row(
    "❤",
    "heart",
    "Heart",
    "red",
    "heart love wedding dating charity donation family volunteer relationship",
  ),
  row(
    "🩺",
    "stethoscope",
    "Stethoscope",
    "teal",
    "health medical doctor medicine hospital patient clinic nurse healthcare therapy",
  ),
  row("💊", "pill", "Pill", "red", "pill pills pharmacy medication drug vitamins"),
  row(
    "🏋",
    "dumbbell",
    "Dumbbell",
    "purple",
    "fitness gym workout exercise strength running marathon run yoga",
  ),
  row("🚴", "bike", "Bicycle", "green", "bike bicycle cycling cycle"),
  row(
    "⚽",
    "volleyball",
    "Ball",
    "orange",
    "football sport sports soccer tennis basketball volleyball league ball",
  ),
  row(
    "🏆",
    "trophy",
    "Trophy",
    "orange",
    "trophy competition contest tournament award awards prize win championship hackathon",
  ),
  row(
    "🎮",
    "gamepad-2",
    "Game controller",
    "purple",
    "game games gaming gamedev unity godot play controller",
  ),
  row("🎲", "dices", "Dice", "red", "dice boardgame random chance rpg campaign lottery"),
  row("🎵", "music", "Music", "pink", "music song songs band playlist concert guitar piano album"),
  row(
    "🎙",
    "mic",
    "Microphone",
    "red",
    "podcast microphone voice speech recording talk interviews transcript",
  ),
  row(
    "🎧",
    "headphones",
    "Headphones",
    "purple",
    "headphones audio sound listening support helpdesk",
  ),
  row("📷", "camera", "Camera", "grey", "camera photo photos photography photographer pictures"),
  row(
    "🖼",
    "image",
    "Picture",
    "teal",
    "image images picture gallery graphics wallpaper logo screenshot",
  ),
  row(
    "🎬",
    "clapperboard",
    "Film",
    "red",
    "film films movie movies cinema scene screenplay trailer",
  ),
  row(
    "📹",
    "video",
    "Video camera",
    "red",
    "video videos youtube streaming stream webinar animation",
  ),
  row("📺", "tv", "Television", "blue", "tv television series show episode"),
  row(
    "🎤",
    "presentation",
    "Presentation",
    "orange",
    "presentation slides deck pitch keynote workshop seminar conference",
  ),
  row(
    "📣",
    "megaphone",
    "Megaphone",
    "orange",
    "marketing announcement announce advertising ads promotion campaigns pr outreach megaphone",
  ),
  row(
    "✉",
    "mail",
    "Letter",
    "blue",
    "mail email emails letter letters inbox invitation invitations post",
  ),
  row(
    "💬",
    "message-circle",
    "Speech bubble",
    "teal",
    "chat message messages messaging conversation feedback comment comments forum discussion discord slack",
  ),
  row("📞", "phone", "Telephone", "green", "call calls telephone hotline"),
  row(
    "🔔",
    "bell",
    "Bell",
    "orange",
    "bell notification notifications alert alerts oncall monitoring",
  ),
  row("🔍", "search", "Magnifier", "grey", "search find finder lookup review seek hunt"),
  row("👁", "eye", "Eye", "teal", "eye watch observe accessibility visual preview"),
  row("🗺", "map", "Map", "green", "map maps itinerary route routes navigation geography"),
  row("📍", "map-pin", "Place", "red", "place location address local city town meetup"),
  row(
    "🧭",
    "compass",
    "Compass",
    "teal",
    "compass direction adventure hiking hike expedition orienteering",
  ),
  row(
    "✈",
    "plane",
    "Plane",
    "blue",
    "travel trip flight flights holiday holidays vacation airport plane visa tour journey",
  ),
  row("🚗", "car", "Car", "red", "car cars vehicle driving garage auto ev parking"),
  row("🚆", "train-front", "Train", "purple", "train trains railway transport commute metro tram"),
  row("⛵", "sailboat", "Sailing boat", "blue", "boat sailing sail yacht sea ocean"),
  row("⛺", "tent", "Tent", "green", "tent camping camp outdoor outdoors festival scouts"),
  row("⛰", "mountain", "Mountain", "grey", "mountain mountains climbing ski skiing snowboard alps"),
  row("🌳", "tree-pine", "Tree", "green", "tree trees forest nature park woods environment"),
  row(
    "🌱",
    "sprout",
    "Seedling",
    "green",
    "garden gardening plant plants seed seeds farm farming vegetables allotment sustainability",
  ),
  row("🌸", "flower-2", "Flower", "pink", "flower flowers florist spring bouquet beauty"),
  row("🍃", "leaf", "Leaf", "green", "leaf green eco climate organic autumn vegan"),
  row("☀", "sun", "Sun", "orange", "sun summer solar sunny sunrise sunset"),
  row("🌙", "moon", "Moon", "purple", "moon night sleep dream dreams overnight"),
  row("❄", "snowflake", "Snowflake", "teal", "snow winter snowflake cold frozen ice freeze"),
  row("🔥", "flame", "Flame", "orange", "fire flame hot heating burn incident urgent bbq"),
  row("💧", "droplet", "Drop", "blue", "water drop plumbing rain leak bathroom pool"),
  row("🌡", "thermometer", "Thermometer", "red", "thermometer temperature fever heat"),
  row("🐾", "paw-print", "Paw", "brown", "pet pets dog dogs puppy animal animals vet zoo wildlife"),
  row("🐱", "cat", "Cat", "orange", "cat cats kitten"),
  row("🐟", "fish", "Fish", "blue", "fish fishing aquarium seafood"),
  row("🐦", "bird", "Bird", "teal", "bird birds birdwatching"),
  row("☕", "coffee", "Cup", "pink", "tea coffee cafe cup breakfast drink drinks"),
  row(
    "🍴",
    "utensils",
    "Cutlery",
    "orange",
    "food cooking cook meal meals dinner lunch restaurant kitchen menu eat catering diet nutrition",
  ),
  row("🍕", "pizza", "Pizza", "red", "pizza takeaway snack"),
  row("🎂", "cake", "Cake", "pink", "cake birthday baking bake bakery dessert anniversary"),
  row("🍷", "wine", "Wine glass", "purple", "wine bar cocktail cocktails beer pub brewing tasting"),
  row(
    "🛒",
    "shopping-cart",
    "Shopping trolley",
    "teal",
    "shopping cart groceries grocery buy buying purchase trolley",
  ),
  row(
    "👕",
    "shirt",
    "Shirt",
    "blue",
    "shirt clothes clothing fashion wardrobe outfit laundry sewing knitting",
  ),
  row("🎁", "gift", "Present", "red", "gift gifts present presents christmas xmas giveaway"),
  row("🎉", "party-popper", "Party", "pink", "party celebration celebrate parties"),
  row("🧳", "luggage", "Suitcase", "brown", "luggage packing suitcase moving move relocation"),
  row("🚩", "flag", "Flag", "red", "flag milestone country election"),
  row(
    "⭐",
    "star",
    "Star",
    "orange",
    "star favourite favorite favourites rating reviews quality vip",
  ),
  row("👻", "ghost", "Ghost", "purple", "ghost halloween spooky horror"),
  row("👋", "hand", "Hand", "orange", "hello welcome onboarding hand greeting introduction"),
  row(
    "♻",
    "recycle",
    "Recycling",
    "green",
    "recycle recycling reuse waste cleanup clean cleaning declutter",
  ),
  row("🔗", "link", "Chain link", "blue", "link chain blockchain crypto bitcoin"),
  row(
    "🌿",
    "git-branch",
    "Branch",
    "purple",
    "git github gitlab repo repository branch opensource version",
  ),
  row("💾", "save", "Disk", "grey", "disk save archive firmware retro"),
  row("🖨", "printer", "Printer", "grey", "printer print scanner flyer poster"),
  row(
    "📡",
    "satellite-dish",
    "Dish",
    "teal",
    "satellite radio network networking wifi signal router iot",
  ),
];

/** Follows the emoji of a line icon. Without it the emoji is the person's own. */
const asText = "\uFE0E";

const byEmoji = new Map(missionIcons.map((entry) => [entry.emoji, entry]));

/** The stored form of a line icon. */
export const storedMissionIcon = ({ emoji }: MissionIcon): string => emoji + asText;

/** The row of a stored icon. Undefined for an emoji of the person's own, an unknown one and none. */
export const missionIconOf = (icon: string): MissionIcon | undefined =>
  icon.endsWith(asText) ? byEmoji.get(icon.slice(0, -asText.length)) : undefined;

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const withoutFinalS = (word: string) =>
  word.length > 1 && word.endsWith("s") ? word.slice(0, -1) : undefined;

const rowByWord = new Map<string, MissionIcon>();
for (const entry of missionIcons)
  for (const word of entry.words) if (!rowByWord.has(word)) rowByWord.set(word, entry);

/** The look that a name leads to, with `icon` in its stored form. Both are empty when no word has one. */
export function missionLookFor(name: string): { icon: string; color: string } {
  for (const word of wordsOf(name)) {
    const found = rowByWord.get(word) ?? rowByWord.get(withoutFinalS(word) ?? "");
    if (found) return { icon: storedMissionIcon(found), color: found.color };
  }
  return { icon: "", color: "" };
}

const searchable = missionIcons.map((entry) => ({
  entry,
  words: [...entry.words, ...wordsOf(entry.label)],
}));

/** The icons that every typed word fits, in the order of the table. All of them for an empty search. */
export function searchMissionIcons(query: string): readonly MissionIcon[] {
  if (!query.trim()) return missionIcons;
  const typed = wordsOf(query);
  if (!typed.length) return [];
  return searchable
    .filter(({ words }) =>
      typed.every((part) => {
        const single = withoutFinalS(part);
        return words.some((word) => word.startsWith(part) || word === single);
      }),
    )
    .map(({ entry }) => entry);
}
