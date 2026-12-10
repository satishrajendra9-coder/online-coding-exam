-- Run this once against an existing coding_exam database to add Admin Testing Mode.
CREATE TABLE IF NOT EXISTS admin_test_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK (language IN ('c','cpp','java','python','javascript')),
  source_code TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(admin_id, exam_id, question_id)
);
