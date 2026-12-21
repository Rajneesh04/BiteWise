// Print-styled A4 document: page 1 is the 7-day matrix in landscape, the
// following page(s) are the grocery checklist and batch-prep tips in portrait.
// Rendered client-side to a vector PDF (no screen capture).

import { Document, Font, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatQuantity, ingredientName } from "../format";
import { batchPrepTips, buildGroceryList, formatAmounts, keyIngredients, mealsOf, type GroceryGroup } from "../grocery";
import { SLOT_LABEL, cadenceLabel, dayTotals, fmtInt, sharePercents } from "../mealPlan";
import type { WeekPlan } from "../types";

let registered = false;

/** Fonts are served from /public/fonts (OFL-licensed WOFF files, see LICENSE-*.txt there). */
export function registerPdfFonts(origin: string) {
  if (registered) return;
  const f = (file: string) => `${origin}/fonts/${file}`;
  Font.register({
    family: "Instrument Serif",
    fonts: [
      { src: f("instrument-serif-latin-400-normal.woff") },
      { src: f("instrument-serif-latin-400-italic.woff"), fontStyle: "italic" },
    ],
  });
  Font.register({
    family: "Plus Jakarta Sans",
    fonts: [
      { src: f("plus-jakarta-sans-latin-400-normal.woff") },
      { src: f("plus-jakarta-sans-latin-600-normal.woff"), fontWeight: 600 },
      { src: f("plus-jakarta-sans-latin-700-normal.woff"), fontWeight: 700 },
    ],
  });
  Font.register({
    family: "JetBrains Mono",
    fonts: [{ src: f("jetbrains-mono-latin-400-normal.woff") }, { src: f("jetbrains-mono-latin-600-normal.woff"), fontWeight: 600 }],
  });
  // Dish names and ingredients should wrap at spaces, never hyphenate.
  Font.registerHyphenationCallback((word) => [word]);
  registered = true;
}

const INK = "#1c1b18";
const STONE = "#64605a";
const LINE = "#e6e2d8";
const TERRACOTTA = "#c85a32";
const SAGE = "#4a6b53";
const OCHRE_INK = "#8a5d12";
const SLATE = "#3b5266";
const SLOT_TONE = { breakfast: "#d49a35", lunch: SAGE, snack: SLATE, dinner: TERRACOTTA } as const;

const s = StyleSheet.create({
  page: { paddingVertical: 22, paddingHorizontal: 24, fontFamily: "Plus Jakarta Sans", fontSize: 7, color: INK, backgroundColor: "#ffffff" },
  serif: { fontFamily: "Instrument Serif" },
  mono: { fontFamily: "JetBrains Mono" },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", borderBottomWidth: 1.2, borderBottomColor: INK, paddingBottom: 6, marginBottom: 6 },
  title: { fontFamily: "Instrument Serif", fontSize: 24, lineHeight: 1 },
  sub: { fontSize: 7.5, color: STONE, marginTop: 6 },
  targets: { alignItems: "flex-end" },
  targetLine: { fontFamily: "JetBrains Mono", fontSize: 8, flexDirection: "row" },
  row: { flexDirection: "row" },
  labelCol: { width: 58, paddingRight: 6, paddingTop: 4 },
  dayCol: { flex: 1, paddingHorizontal: 3 },
  dayHead: { fontFamily: "Instrument Serif", fontSize: 13, paddingBottom: 2 },
  cell: { flex: 1, borderTopWidth: 0.6, borderTopColor: LINE, paddingHorizontal: 3, paddingVertical: 4 },
  dish: { fontFamily: "Instrument Serif", fontSize: 9.5, lineHeight: 1.08, marginBottom: 2 },
  meta: { fontFamily: "JetBrains Mono", fontSize: 5.8, color: STONE },
  ing: { flexDirection: "row", fontSize: 5.8, color: STONE, marginTop: 0.8 },
  ingQty: { fontFamily: "JetBrains Mono", color: INK, width: 30 },
  macro: { fontFamily: "JetBrains Mono", fontSize: 5.8, marginTop: 2.5, flexDirection: "row", flexWrap: "wrap" },
  totalCell: { flex: 1, borderTopWidth: 1.2, borderTopColor: INK, paddingHorizontal: 3, paddingTop: 4 },
  footnote: { position: "absolute", bottom: 12, left: 24, right: 24, flexDirection: "row", justifyContent: "space-between", fontSize: 6, color: STONE },
  h2: { fontFamily: "Instrument Serif", fontSize: 12.5, borderBottomWidth: 0.8, borderBottomColor: INK, paddingBottom: 1.5, marginBottom: 2, marginTop: 7 },
  gItem: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 1.7, borderBottomWidth: 0.5, borderBottomColor: LINE },
  box: { width: 7, height: 7, borderWidth: 0.8, borderColor: INK, marginRight: 6, marginTop: 1 },
  tip: { flexDirection: "row", marginTop: 2.5, fontSize: 7.8, lineHeight: 1.35, color: INK },
});

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

export interface WeekPdfInput {
  plan: WeekPlan;
  servings: number;
  onHand: string[];
  generatedAt: Date;
}

export function WeekPdfDocument({ plan, servings, onHand, generatedAt }: WeekPdfInput) {
  const slots = plan.meal_slots;
  const pct = sharePercents(slots);
  const totals = plan.days.map(dayTotals);
  const t = plan.daily_targets;
  const ingLines = slots.length >= 4 ? 5 : slots.length === 3 ? 6 : 8;
  const list = buildGroceryList(mealsOf(plan), onHand);
  const tips = batchPrepTips(list);
  const [left, right] = splitColumns(list.groups);
  const stamp = generatedAt.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const note = "Nutrition values are estimates calculated from ingredient weights and reference tables. Check labels for allergens.";

  return (
    <Document title="MenuGoblin weekly menu" author="MenuGoblin" subject="7-day meal plan and grocery checklist">
      {/* Page 1: A4 landscape matrix */}
      <Page size="A4" orientation="landscape" style={s.page}>
        <View style={s.header}>
          <View>
            <Text style={s.title}>Weekly menu</Text>
            <Text style={s.sub}>
              {cadenceLabel(slots)}, cooking for {servings}. Quantities are per recipe ({servings} serving{servings > 1 ? "s" : ""}); macros are per person.
            </Text>
          </View>
          <View style={s.targets}>
            <Text style={{ fontSize: 6.5, color: STONE, marginBottom: 2 }}>Daily target per person</Text>
            <View style={s.targetLine}>
              <Text style={{ fontWeight: 600 }}>{fmtInt(t.calories)} kcal</Text>
              <Text style={{ color: SAGE, marginLeft: 8 }}>{Math.round(t.protein_g)}g P</Text>
              <Text style={{ color: OCHRE_INK, marginLeft: 8 }}>{Math.round(t.carbs_g ?? 0)}g C</Text>
              <Text style={{ color: SLATE, marginLeft: 8 }}>{Math.round(t.fat_g ?? 0)}g F</Text>
            </View>
          </View>
        </View>

        <View style={s.row}>
          <View style={s.labelCol} />
          {plan.days.map((d) => (
            <View key={d.index} style={s.dayCol}>
              <Text style={s.dayHead}>{d.name}</Text>
            </View>
          ))}
        </View>

        <View style={{ flexGrow: 1 }}>
          {slots.map((slot) => {
            const share = plan.slot_shares.find((x) => x.slot === slot);
            return (
              <View key={slot} style={[s.row, { flex: 1 }]} wrap={false}>
                <View style={[s.labelCol, { borderTopWidth: 0.6, borderTopColor: LINE }]}>
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: SLOT_TONE[slot], marginRight: 3 }} />
                    <Text style={{ fontSize: 8, fontWeight: 600 }}>{SLOT_LABEL[slot]}</Text>
                  </View>
                  <Text style={[s.meta, { marginTop: 2, marginLeft: 7 }]}>{pct[slot]}% of day</Text>
                  {share && <Text style={[s.meta, { marginLeft: 7 }]}>{fmtInt(share.targets.calories)} kcal</Text>}
                </View>
                {plan.days.map((d) => {
                  const meal = d.meals.find((m) => m.slot === slot);
                  if (!meal) return <View key={d.index} style={s.cell} />;
                  const r = meal.recipe;
                  const m = r.nutrition?.per_serving ?? null;
                  return (
                    <View key={d.index} style={s.cell}>
                      <Text style={s.dish}>{clip(r.name, 46)}</Text>
                      <Text style={s.meta}>
                        {r.prep_minutes + r.cook_minutes} min{meal.repeat ? ", repeat" : ""}
                      </Text>
                      {keyIngredients(r, ingLines).map((i) => (
                        <View key={i.name} style={s.ing}>
                          <Text style={s.ingQty}>{formatQuantity(i.quantity, i.unit)}</Text>
                          <Text style={{ flex: 1 }}>{clip(ingredientName(i), 22)}</Text>
                        </View>
                      ))}
                      {m && (
                        <View style={s.macro}>
                          <Text style={{ fontWeight: 600 }}>{fmtInt(m.calories)} kcal</Text>
                          <Text style={{ color: SAGE, marginLeft: 3 }}>P{Math.round(m.protein_g)}</Text>
                          <Text style={{ color: OCHRE_INK, marginLeft: 3 }}>C{Math.round(m.carbs_g)}</Text>
                          <Text style={{ color: SLATE, marginLeft: 3 }}>F{Math.round(m.fat_g)}</Text>
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            );
          })}

          {/* A week saved without macros (planned as a guest, never refreshed) has no totals: skip the row. */}
          {totals.some(Boolean) && (
            <View style={s.row} wrap={false}>
              <View style={[s.labelCol, { borderTopWidth: 1.2, borderTopColor: INK }]}>
                <Text style={{ fontSize: 8, fontWeight: 600 }}>Day total</Text>
              </View>
              {plan.days.map((d, i) => {
                const tot = totals[i];
                return (
                  <View key={d.index} style={s.totalCell}>
                    {tot && (
                      <>
                        <Text style={[s.mono, { fontSize: 7.5, fontWeight: 600 }]}>{fmtInt(tot.calories)} kcal</Text>
                        <Text style={[s.mono, { fontSize: 6, marginTop: 1.5 }]}>
                          {`${Math.round(tot.protein_g)}g P • ${Math.round(tot.carbs_g)}g C • ${Math.round(tot.fat_g)}g F`}
                        </Text>
                      </>
                    )}
                  </View>
                );
              })}
            </View>
          )}
        </View>

        <View style={s.footnote} fixed>
          <Text>{note}</Text>
          <Text>MenuGoblin, {stamp}</Text>
        </View>
      </Page>

      {/* Page 2+: A4 portrait grocery checklist and prep guide */}
      <Page size="A4" orientation="portrait" style={[s.page, { paddingHorizontal: 34, paddingVertical: 30, fontSize: 8.5 }]}>
        <View style={s.header}>
          <View>
            <Text style={s.title}>Grocery checklist</Text>
            <Text style={s.sub}>
              Totals for {list.mealCount} meals over {plan.days.length} days, cooking for {servings}. {list.itemCount} items.
            </Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", gap: 22 }}>
          {[left, right].map((col, ci) => (
            <View key={ci} style={{ flex: 1 }}>
              {col.map((g) => (
                <View key={g.id} wrap={false}>
                  <Text style={s.h2}>{g.title}</Text>
                  {g.items.map((i) => (
                    <View key={i.id} style={s.gItem}>
                      <View style={s.box} />
                      <Text style={{ flex: 1 }}>
                        {i.name}
                        {i.onHand ? <Text style={{ color: SAGE, fontSize: 7 }}>  on hand</Text> : null}
                      </Text>
                      <Text style={[s.mono, { fontSize: 7.5 }]}>{formatAmounts(i)}</Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          ))}
        </View>

        <View style={{ marginTop: 12, borderTopWidth: 1.2, borderTopColor: INK, paddingTop: 5 }}>
          <Text style={{ fontFamily: "Instrument Serif", fontSize: 15 }} minPresenceAhead={40}>
            Batch prep for the week
          </Text>
          {tips.map((tip, i) => (
            <View key={i} style={s.tip} wrap={false}>
              <Text style={{ color: TERRACOTTA, width: 10 }}>•</Text>
              <Text style={{ flex: 1 }}>{tip}</Text>
            </View>
          ))}
        </View>

        <View style={s.footnote} fixed>
          <Text>{note}</Text>
          <Text render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

/** Balance grocery groups into two columns by row count, keeping group order. */
function splitColumns(groups: GroceryGroup[]): [GroceryGroup[], GroceryGroup[]] {
  const weight = (g: GroceryGroup) => g.items.length + 2;
  const total = groups.reduce((a, g) => a + weight(g), 0);
  const left: GroceryGroup[] = [];
  let acc = 0;
  let i = 0;
  while (i < groups.length && acc + weight(groups[i]) / 2 <= total / 2) {
    acc += weight(groups[i]);
    left.push(groups[i]);
    i += 1;
  }
  return [left, groups.slice(i)];
}
