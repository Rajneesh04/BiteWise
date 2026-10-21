// Food photography hot-linked from Unsplash (images.unsplash.com). Chosen by
// dish keywords so a lentil soup never shows a steak.

const U = (id: string) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=900&q=70`;

export const HERO_IMAGE = U("1490645935967-10de6ba17061");

const BY_KEYWORD: [string[], string[]][] = [
  [["salad", "chaat", "kachumber"], ["1515543237350-b3eea1ec8082", "1505253716362-afaea1d3d1af", "1540189549336-e6e99c3679fe"]],
  [["pasta", "spaghetti", "penne", "macaroni"], ["1473093295043-cdd812d0e601"]],
  [["noodle", "ramen", "udon", "pho"], ["1617093727343-374698b1b08d", "1569718212165-3a8278d5f624"]],
  [["fried rice", "biryani", "pulao", "pilaf"], ["1512058564366-18510be2db19", "1603133872878-684f208fb84b"]],
  [["coconut", "thai"], ["1455619452474-d2be8b1e70cd"]],
  [["dal", "soup", "lentil", "stew"], ["1476718406336-bb5a9690ee2a", "1547592180-85f173990554"]],
  [["curry", "masala", "paneer", "tikka", "keema", "palak", "chana", "korma", "tadka"], [
    "1631452180519-c014fe946bc7",
    "1588166524941-3bf61a9c41db",
    "1585937421612-70a008356fbe",
    "1596797038530-2c107229654b",
    "1565557623262-b51c2513a641",
  ]],
  [["shakshuka", "egg", "bhurji", "omelette", "frittata"], ["1490645935967-10de6ba17061", "1590301157890-4810ed352733"]],
  [["bowl", "quinoa", "buddha", "tofu", "stir", "wok", "salmon"], ["1512621776951-a57141f2eefd", "1546069901-ba9599a7e63c", "1590301157890-4810ed352733"]],
  [["wrap", "roti", "chilla", "pancake", "flatbread", "taco"], ["1512621776951-a57141f2eefd", "1565557623262-b51c2513a641"]],
];

const BY_CUISINE: Record<string, string[]> = {
  indian: ["1588166524941-3bf61a9c41db", "1585937421612-70a008356fbe"],
  asian: ["1590301157890-4810ed352733", "1617093727343-374698b1b08d"],
  mediterranean: ["1505253716362-afaea1d3d1af", "1512621776951-a57141f2eefd"],
};
const FALLBACK = ["1546069901-ba9599a7e63c", "1504674900247-0877df9cc836"];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return Math.abs(h);
}

function candidates(name: string, cuisine: string): string[] {
  const n = name.toLowerCase();
  // Word-start matching so "veggie" doesn't match "egg".
  const has = (k: string) => new RegExp(`\\b${k}`).test(n);
  const match = BY_KEYWORD.find(([keys]) => keys.some(has));
  const pool = match?.[1] ?? BY_CUISINE[cuisine.toLowerCase()] ?? FALLBACK;
  const start = hash(n) % pool.length;
  const rotated = [...pool.slice(start), ...pool.slice(0, start)];
  // Fall back to the cuisine and generic pools if every keyword photo is taken.
  return [...rotated, ...(BY_CUISINE[cuisine.toLowerCase()] ?? []), ...FALLBACK].map(U);
}

export function recipeImage(name: string, cuisine: string, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  const list = candidates(name, cuisine);
  return list.find((u) => !used.has(u)) ?? list[0];
}

/**
 * Keep each card's photo stable and avoid duplicates on screen: existing
 * assignments are kept, new recipes get the first photo not already shown.
 */
export function assignImages(
  prev: Record<string, string>,
  recipes: { id: string; name: string; cuisine: string }[],
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const r of recipes) if (prev[r.id]) next[r.id] = prev[r.id];
  for (const r of recipes) {
    if (!next[r.id]) next[r.id] = recipeImage(r.name, r.cuisine, Object.values(next));
  }
  return next;
}
