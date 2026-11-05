-- v1.1: dishes saved to a member's account, and indexes for "My plans".
-- Never edit 0001_freemium.sql: it is applied in production and sqlx checks checksums.

CREATE TABLE saved_recipes (
    user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    recipe_id text NOT NULL,
    -- Full recipe JSON: server-calculated nutrition, no `source`.
    recipe    jsonb NOT NULL,
    saved_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, recipe_id)
);
CREATE INDEX saved_recipes_user_saved_idx ON saved_recipes (user_id, saved_at DESC);

-- GET /api/plans lists by updated_at; 0001 indexed created_at.
CREATE INDEX IF NOT EXISTS plans_owner_user_updated_idx ON plans (owner_user, updated_at DESC);
CREATE INDEX IF NOT EXISTS plans_owner_guest_updated_idx ON plans (owner_guest, updated_at DESC);

-- Deleting a plan clears usage.plan_id.
CREATE INDEX IF NOT EXISTS usage_plan_id_idx ON usage (plan_id) WHERE plan_id IS NOT NULL;
