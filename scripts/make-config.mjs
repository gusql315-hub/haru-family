// .env 또는 환경 변수의 Supabase 설정으로 public/js/config.js 를 만듭니다.
//   SUPABASE_URL=https://xxxx.supabase.co
//   SUPABASE_PUBLISHABLE_KEY=sb_publishable_...   (또는 예전 이름 SUPABASE_ANON_KEY)
// 서비스 역할 키(service_role / sb_secret_)는 절대 넣지 마세요. 브라우저에 그대로 노출됩니다.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(root, '.env');
const fromFile = {};
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#')) fromFile[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
const env = (k) => process.env[k] ?? fromFile[k] ?? '';

const url = env('SUPABASE_URL').replace(/\/+$/, '');
const key = env('SUPABASE_PUBLISHABLE_KEY') || env('SUPABASE_ANON_KEY');

if (!url || !key) {
  console.error('SUPABASE_URL 과 SUPABASE_PUBLISHABLE_KEY(또는 SUPABASE_ANON_KEY)가 필요합니다. README의 "1. Supabase 설정"을 보세요.');
  process.exit(1);
}
if (!/^https:\/\/.+/.test(url)) {
  console.error('SUPABASE_URL 은 https:// 로 시작해야 합니다.');
  process.exit(1);
}
if (/^sb_secret_/.test(key) || /service_role/.test(Buffer.from(key.split('.')[1] || '', 'base64').toString())) {
  console.error('서비스 역할(비밀) 키가 들어 있습니다. 공개(publishable/anon) 키를 사용하세요.');
  process.exit(1);
}

const out = `// 자동 생성 파일 (npm run config). 직접 고치지 마세요.
// 공개(publishable/anon) 키만 들어갑니다. 데이터 보호는 데이터베이스의 RLS 정책이 담당합니다.
export const SUPABASE_URL = ${JSON.stringify(url)};
export const SUPABASE_KEY = ${JSON.stringify(key)};
`;
writeFileSync(join(root, 'public', 'js', 'config.js'), out);
console.log('public/js/config.js 를 만들었습니다:', url);
