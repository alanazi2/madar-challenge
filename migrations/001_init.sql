-- مدار: الجولات المنتهية، الجلسات الجارية، الإعدادات، وعدّاد حدّ الطلبات. آمنة التكرار.
CREATE TABLE IF NOT EXISTS rounds (
  id       text PRIMARY KEY,
  day      text   NOT NULL,            -- yyyy-MM-dd بتوقيت الرياض
  ts       bigint NOT NULL,            -- Unix ms
  name     text   NOT NULL,
  phone    text   NOT NULL,            -- للإدارة فقط، لا يظهر في اللوحة العامة
  field    text   NOT NULL,
  orbit    text   NOT NULL,
  level    int    NOT NULL,
  score    int    NOT NULL,
  correct  int    NOT NULL,
  total    int    NOT NULL,
  ms       int    NOT NULL,
  hidden   boolean NOT NULL DEFAULT false,
  answers  jsonb  NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS rounds_day_idx ON rounds (day);
CREATE INDEX IF NOT EXISTS rounds_ts_idx ON rounds (ts);

-- الجلسات الجارية في القاعدة (لا حالة في ذاكرة العملية فتعمل عدة نسخ)
CREATE TABLE IF NOT EXISTS sessions (
  id      text PRIMARY KEY,
  created bigint NOT NULL,             -- Unix ms
  data    jsonb  NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_created_idx ON sessions (created);

-- إعدادات قابلة للتعديل من لوحة الإدارة (config) والتوصيات (recs)
CREATE TABLE IF NOT EXISTS app_config (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- حدّ عدد الجولات الجديدة لكل عنوان IP في الدقيقة (مشترك بين النسخ)
CREATE TABLE IF NOT EXISTS rate_hits (
  ip     text   NOT NULL,
  minute bigint NOT NULL,
  n      int    NOT NULL,
  PRIMARY KEY (ip, minute)
);
