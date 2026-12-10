-- الإدارة التي ينتمي لها المتسابق (حقل جديد في التسجيل). الجولات القديمة تبقى بقيمة فارغة. آمنة التكرار.
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS department text NOT NULL DEFAULT '';
