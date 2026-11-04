-- BiteWise accounts, saved plans, quota usage, product events and feedback.

CREATE TABLE users (
    id           uuid PRIMARY KEY,
    google_sub   text NOT NULL UNIQUE,
    email        text NOT NULL,
    name         text,
    picture      text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE guests (
    id           uuid PRIMARY KEY,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    user_id      uuid NULL REFERENCES users (id) ON DELETE SET NULL
);

CREATE TABLE plans (
    id          text PRIMARY KEY,
    owner_user  uuid NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_guest uuid NULL REFERENCES guests (id) ON DELETE CASCADE,
    -- {plan, preferences, request}
    body        jsonb NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plans_owner_user_idx ON plans (owner_user, created_at DESC);
CREATE INDEX plans_owner_guest_idx ON plans (owner_guest, created_at DESC);

CREATE TABLE usage (
    id         bigserial PRIMARY KEY,
    subject    text NOT NULL,
    kind       text NOT NULL,
    state      text NOT NULL CHECK (state IN ('pending', 'done')),
    plan_id    text NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_subject_kind_idx ON usage (subject, kind, created_at);

CREATE TABLE events (
    id       bigserial PRIMARY KEY,
    ts       timestamptz NOT NULL DEFAULT now(),
    name     text NOT NULL,
    user_id  uuid NULL,
    guest_id uuid NULL,
    props    jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX events_ts_idx ON events (ts);
CREATE INDEX events_user_ts_idx ON events (user_id, ts);

CREATE TABLE feedback (
    id       bigserial PRIMARY KEY,
    ts       timestamptz NOT NULL DEFAULT now(),
    user_id  uuid NULL,
    guest_id uuid NULL,
    rating   smallint NULL CHECK (rating BETWEEN 1 AND 5),
    category text NOT NULL,
    message  text NOT NULL,
    contact  text NULL,
    page     text NULL,
    plan_id  text NULL
);
