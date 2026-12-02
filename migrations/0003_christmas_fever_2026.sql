-- LEXORA Christmas Fever 2026 campaign and capped reward ledger.
CREATE TABLE IF NOT EXISTS christmas_reward_pools (
  pool_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  reward_type TEXT NOT NULL CHECK (reward_type IN ('bonus','cash')),
  budget REAL NOT NULL CHECK (budget >= 0),
  awarded REAL NOT NULL DEFAULT 0 CHECK (awarded >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS christmas_reward_claims (
  id TEXT PRIMARY KEY,
  campaign_key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  reward_key TEXT NOT NULL,
  pool_key TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  reward_type TEXT NOT NULL CHECK (reward_type IN ('bonus','cash')),
  status TEXT NOT NULL DEFAULT 'credited',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(campaign_key, user_id, reward_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (pool_key) REFERENCES christmas_reward_pools(pool_key)
);

CREATE INDEX IF NOT EXISTS idx_christmas_claims_user ON christmas_reward_claims(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_christmas_claims_pool ON christmas_reward_claims(pool_key, created_at DESC);

INSERT OR IGNORE INTO christmas_reward_pools(pool_key,label,reward_type,budget,awarded) VALUES
 ('mystery_chests','Christmas Mystery Chests','bonus',1500,0),
 ('trading_consistency','Trading Consistency Missions','bonus',1500,0),
 ('leaderboard','Christmas Leaderboard Prizes','cash',1500,0),
 ('grand_prizes','Christmas Grand Prizes','cash',1000,0),
 ('first_deposit','First Deposit Milestone','bonus',750,0),
 ('daily_missions','Daily Christmas Missions','bonus',500,0),
 ('reserve','Campaign Reserve','cash',250,0);
