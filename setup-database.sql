-- ==============================================================
-- 3D 학습 게임: Supabase 데이터베이스 보안 설정 및 교사 전용 RLS 정책 SQL
-- Supabase 대시보드(Dashboard) > SQL Editor에서 실행하세요.
-- ==============================================================

-- 1. games 테이블 생성 및 기본 데이터 삽입
CREATE TABLE IF NOT EXISTS public.games (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO public.games (slug, title, is_active)
VALUES
  ('word-island', '낱말 탐험섬', true),
  ('knowledge-maze', '지식 탐험대', true)
ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title, is_active = true;

-- 2. game_records 테이블 컬럼 보완 (필요 시)
ALTER TABLE public.game_records
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}'::JSONB;

-- 3. 선생님 관리자 계정 화이트리스트 테이블 생성
--    Supabase Auth(Authentication > Users)에 선생님의 이메일 계정을 등록한 뒤,
--    아래 INSERT 문으로 해당 이메일을 teacher_admins에 추가하세요.
CREATE TABLE IF NOT EXISTS public.teacher_admins (
  email TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.teacher_admins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow teachers read own whitelist row" ON public.teacher_admins;
CREATE POLICY "Allow teachers read own whitelist row"
ON public.teacher_admins
FOR SELECT
TO authenticated
USING (lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- 예시: 실제 선생님 로그인 이메일을 추가하세요 (실행 전 본인 이메일로 변경)
-- INSERT INTO public.teacher_admins (email) VALUES ('teacher@school.kr') ON CONFLICT DO NOTHING;

-- 4. [보안 핵심] 기존 public(익명) 조회/삭제 정책 완전 제거 + 인증된 교사만 허용
ALTER TABLE public.game_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon read game_records" ON public.game_records;
DROP POLICY IF EXISTS "Allow public read access on game_records" ON public.game_records;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.game_records;
DROP POLICY IF EXISTS "Allow public delete game_records" ON public.game_records;
DROP POLICY IF EXISTS "Allow authenticated teachers read game_records" ON public.game_records;
DROP POLICY IF EXISTS "Allow authenticated teachers delete game_records" ON public.game_records;

-- 인증된 교사(teacher_admins 등록 계정)만 게임 기록 조회(SELECT) 가능
CREATE POLICY "Allow authenticated teachers read game_records"
ON public.game_records
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.teacher_admins t
    WHERE lower(t.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
);

-- 인증된 교사(teacher_admins 등록 계정)만 게임 기록 삭제(DELETE) 가능
CREATE POLICY "Allow authenticated teachers delete game_records"
ON public.game_records
FOR DELETE
TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.teacher_admins t
    WHERE lower(t.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
);

-- 참고: 학생 기록 저장(INSERT)은 Edge Function(submit-game-result, SERVICE_ROLE_KEY)만 수행하므로
-- 클라이언트(public/anon)용 INSERT/UPDATE 정책을 열지 않습니다.

-- 5. games 테이블 읽기 권한
ALTER TABLE public.games ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public read games" ON public.games;
CREATE POLICY "Allow public read games"
ON public.games
FOR SELECT
TO public
USING (true);
