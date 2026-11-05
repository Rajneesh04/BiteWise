import type { Metadata } from "next";

export const metadata: Metadata = { title: "Health disclaimer", description: "MenuGoblin gives meal-planning help, not medical or dietetic advice." };

export default function DisclaimerPage() {
  return (
    <>
      <h1>Health disclaimer</h1>
      <p className="updated">Last updated 4 November 2026</p>

      <h2>Not medical advice</h2>
      <p>
        MenuGoblin is a meal-planning tool. It is not a doctor, a registered dietitian or a medical device, and nothing it produces is medical, dietetic or
        nutritional advice for your individual situation.
      </p>
      <p>
        If you have a medical condition (for example diabetes, kidney disease or high blood pressure), take medication affected by diet, are pregnant or
        breastfeeding, or have a history of disordered eating, talk to a doctor or registered dietitian before following any meal plan or calorie target.
      </p>

      <h2>Nutrition numbers are estimates</h2>
      <p>
        Calories and macros are calculated from ingredient weights and reference nutrition tables. Real values vary with brands, ripeness, cooking method and
        portioning, and some ingredients may not have reference data. Treat the numbers as estimates.
      </p>

      <h2>Allergies and foods to avoid</h2>
      <p>
        Allergies and avoid lists are checked against ingredient names. That cannot catch every hidden source, such as ingredients inside sauces, stocks or spice
        mixes, or cross-contact during manufacturing. Always read product labels and use your own judgement. If you have a severe allergy, don&apos;t rely on
        MenuGoblin to keep you safe.
      </p>

      <h2>AI-written recipes</h2>
      <p>
        Recipes are written by an AI model and checked automatically, but they can still contain mistakes in quantities, steps or timings. Cook food thoroughly,
        follow safe food-handling practice, and don&apos;t follow a step that looks wrong.
      </p>
    </>
  );
}
