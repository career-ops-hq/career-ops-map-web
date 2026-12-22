-- Dedicated pilot database. The submitted URL is held in the private
-- inbox. Only its digest crosses this boundary. A browser receipt never
-- authorizes a job, and an operator cannot fetch personal search history.
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS work (
  target TEXT PRIMARY KEY NOT NULL CHECK(length(target)=64),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  state TEXT NOT NULL CHECK(state IN
    ('queued','finding','checking','mapping','branding','indexing',
     'publishing','review','empty','paused','excluded','ready')),
  priority INTEGER NOT NULL CHECK(priority IN (0,1)),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease TEXT, expires INTEGER,
  created INTEGER NOT NULL, updated INTEGER NOT NULL,
  map_proof TEXT, mcp_edition TEXT,
  CHECK ((lease IS NULL)=(expires IS NULL)),
  CHECK ((state='ready')=(map_proof IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS work_pending ON work(state,priority,created);
CREATE INDEX IF NOT EXISTS work_interrupted ON work(expires) WHERE expires IS NOT NULL;
CREATE TABLE IF NOT EXISTS leads (
  ref TEXT PRIMARY KEY NOT NULL CHECK(length(ref)=64),
  received INTEGER NOT NULL,
  human INTEGER NOT NULL DEFAULT 0,
  catalog INTEGER NOT NULL DEFAULT 0,
  decision TEXT NOT NULL DEFAULT 'pending'
    CHECK(decision IN ('pending','eligible','excluded','review')),
  target TEXT REFERENCES work(target)
);
CREATE INDEX IF NOT EXISTS lead_tasks ON leads(target,decision);
CREATE INDEX IF NOT EXISTS lead_pending ON leads(decision,human DESC,received);
CREATE TABLE IF NOT EXISTS receipts (
  digest TEXT PRIMARY KEY NOT NULL CHECK(length(digest)=64),
  ref TEXT NOT NULL REFERENCES leads(ref),
  channel TEXT NOT NULL CHECK(channel IN ('web','cli')),
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS receipt_lifetime ON receipts(expires);
