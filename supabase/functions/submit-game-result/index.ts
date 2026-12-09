import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const DEFAULT_ALLOWED_HOST_PATTERNS = [
  /^https:\/\/[a-z0-9-]+\.vercel\.app$/i,
  /^https:\/\/[a-z0-9-]+\.github\.io$/i,
  /^http:\/\/localhost(:\d{1,5})?$/i,
  /^http:\/\/127\.0\.0\.1(:\d{1,5})?$/i,
];

function resolveAllowedOrigin(reqOrigin: string | null): string | null {
  if (!reqOrigin) return null;
  const configured = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.length > 0) {
    return configured.includes(reqOrigin) ? reqOrigin : null;
  }

  for (const re of DEFAULT_ALLOWED_HOST_PATTERNS) {
    if (re.test(reqOrigin)) return reqOrigin;
  }
  return null;
}

function buildCorsHeaders(req: Request): Record<string, string> {
  const reqOrigin = req.headers.get('origin');
  const allowedOrigin = resolveAllowedOrigin(reqOrigin);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
  }
  return headers;
}

// 간단한 인스턴스 단위 과도한 요청 제한 (분당 최대 15회)
const rateBuckets = new Map<string, number[]>();
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 15;

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const prev = (rateBuckets.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (prev.length >= RATE_MAX_REQUESTS) {
    rateBuckets.set(key, prev);
    return false;
  }
  prev.push(now);
  rateBuckets.set(key, prev);
  if (rateBuckets.size > 500) {
    for (const [k, times] of rateBuckets.entries()) {
      const active = times.filter((t) => now - t < RATE_WINDOW_MS);
      if (active.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, active);
    }
  }
  return true;
}

function sanitizeDetails(raw: unknown): Record<string, string | number | boolean | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string | number | boolean | null> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 20);
  for (const [k, v] of entries) {
    const cleanKey = String(k).replace(/[<>"'`\x00-\x1f]/g, '').trim().slice(0, 40);
    if (!cleanKey) continue;
    if (v === null || typeof v === 'boolean') {
      out[cleanKey] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[cleanKey] = v;
    } else if (typeof v === 'string') {
      out[cleanKey] = v.replace(/[<>]/g, '').slice(0, 160);
    }
  }
  const encodedLen = new TextEncoder().encode(JSON.stringify(out)).length;
  if (encodedLen > 4096) {
    throw new ValidationError('세부 기록 크기 제한을 초과했습니다.');
  }
  return out;
}

const SCHOOL_NAME_REGEX = /^[가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z0-9\s._()-]{1,60}$/;

Deno.serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  const reqOrigin = req.headers.get('origin');

  if (reqOrigin && !corsHeaders['Access-Control-Allow-Origin']) {
    return Response.json({ error: '허용되지 않은 출처(Origin)입니다.' }, { status: 403, headers: corsHeaders });
  }

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
  }

  try {
    const contentLength = Number(req.headers.get('content-length') ?? 0);
    if (Number.isFinite(contentLength) && contentLength > 16384) {
      throw new ValidationError('요청 본문이 너무 큽니다.');
    }

    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('요청 형식이 올바르지 않습니다.');
    }

    if (body.isTest === true) {
      throw new ValidationError('테스트 모드 기록은 저장할 수 없습니다.');
    }

    const schoolName = String(body.schoolName ?? '').replace(/\s+/g, ' ').trim();
    const grade = Number(body.grade);
    const classNumber = Number(body.classNumber);
    const studentNumber = Number(body.studentNumber);
    const gameSlug = String(body.gameSlug ?? '');
    const score = Number(body.score);
    const durationSeconds = Number(body.durationSeconds);
    const attempts = Number(body.attempts ?? 0);
    const allowedGames = new Set(['word-island', 'knowledge-maze']);

    if (!SCHOOL_NAME_REGEX.test(schoolName) || schoolName === '선생님 관리자 테스트') {
      throw new ValidationError('학교명을 확인해 주세요. (한글·영문·숫자, 60자 이내)');
    }
    if (!Number.isInteger(grade) || grade < 1 || grade > 6) throw new ValidationError('학년 값이 올바르지 않습니다.');
    if (!Number.isInteger(classNumber) || classNumber < 1 || classNumber > 20) throw new ValidationError('반 값이 올바르지 않습니다.');
    if (!Number.isInteger(studentNumber) || studentNumber < 1 || studentNumber > 50) throw new ValidationError('번호 값이 올바르지 않습니다.');
    if (!allowedGames.has(gameSlug)) throw new ValidationError('등록되지 않은 게임입니다.');
    if (!Number.isFinite(score) || score < 0 || score > 100000) throw new ValidationError('점수 값이 올바르지 않습니다.');
    if (!Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 14400) throw new ValidationError('플레이 시간이 올바르지 않습니다.');
    if (!Number.isFinite(attempts) || attempts < 0 || attempts > 10000) throw new ValidationError('시도 횟수가 올바르지 않습니다.');

    const clientIp = (req.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim();
    const rateKey = `${clientIp}|${schoolName}|${grade}-${classNumber}-${studentNumber}`;
    if (!checkRateLimit(rateKey)) {
      return Response.json({ error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' }, { status: 429, headers: corsHeaders });
    }

    const safeDetails = sanitizeDetails(body.details);

    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: game, error: gameError } = await supabase
      .from('games')
      .select('id')
      .eq('slug', gameSlug)
      .eq('is_active', true)
      .single();
    if (gameError || !game) throw new ValidationError('게임 등록이 아직 완료되지 않았습니다.');

    const { error } = await supabase.from('game_records').insert({
      school_name: schoolName,
      grade,
      class_number: classNumber,
      student_number: studentNumber,
      game_id: game.id,
      score: Math.round(score),
      duration_seconds: Math.round(durationSeconds),
      attempts: Math.round(attempts),
      details: safeDetails,
    });
    if (error) {
      console.error('[submit-game-result] insert failed:', error.message);
      return Response.json({ error: '기록 저장에 실패했습니다.' }, { status: 500, headers: corsHeaders });
    }
    return Response.json({ ok: true }, { headers: corsHeaders });
  } catch (error) {
    if (error instanceof ValidationError || error instanceof SyntaxError) {
      return Response.json({ error: error.message }, { status: 400, headers: corsHeaders });
    }
    console.error('[submit-game-result] unexpected error:', error);
    return Response.json({ error: '기록 저장 중 오류가 발생했습니다.' }, { status: 500, headers: corsHeaders });
  }
});
