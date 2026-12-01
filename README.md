# 하루함께 — 가족 실천 기록 PWA

가족이 각자 계정으로 하나의 가족 공간에 모여 성경 읽기, 운동, 직접 만든 항목을 매일 기록하고 서로의 기록을 확인하는 모바일 웹앱입니다.

- **프런트엔드**: 빌드 도구 없는 정적 웹앱(HTML/CSS/ES 모듈), PWA(manifest + 서비스 워커)
- **백엔드**: [Supabase](https://supabase.com) — 인증(Auth), PostgreSQL, 행 단위 보안(RLS), Realtime
- **의존성**: 브라우저에서 `@supabase/supabase-js@2`를 CDN(jsDelivr)으로 불러옵니다. `npm install`은 필요 없습니다.

## 현재 배포 상태

- 앱 주소: **https://gusql315-hub.github.io/haru-family/**
- 데이터베이스: Supabase 프로젝트 `haru-family` (서울, `nfjdwvilpaplxjujsicg`), `supabase/schema.sql` 적용 완료
- `main` 브랜치에 올리면 GitHub Actions가 자동으로 다시 배포합니다.

> ⚠️ Supabase 프로젝트를 연결하기 전에는 로그인·기록·공유가 동작하지 않습니다. 앱을 열면 "데이터베이스가 연결되지 않았어요" 안내가 나옵니다. 아래 1~2단계를 먼저 해 주세요.

## 폴더 구조

```
public/                 배포할 정적 파일 (이 폴더만 올리면 됨)
  index.html            진입점, importmap, iOS 시작 화면 설정
  manifest.webmanifest  앱 이름·아이콘·테마 색
  sw.js                 서비스 워커 (앱 파일만 캐시, 기록은 항상 서버에서)
  css/app.css
  js/app.js             화면·라우팅·실시간 반영
  js/api.js             Supabase 호출
  js/config.js          ← npm run config 가 생성 (URL, 공개 키)
  icons/                아이콘, iOS 시작 화면 이미지
supabase/schema.sql     테이블, RLS 정책, RPC 함수, Realtime 설정
scripts/                config 생성, 로컬 서버, 아이콘 생성
tests/                  SQL 권한 테스트, 화면 흐름 테스트
```

## 1. Supabase 설정

1. https://supabase.com 에서 새 프로젝트를 만듭니다. 리전은 가까운 곳(예: Seoul)을 고르세요.
2. **SQL Editor** → New query → `supabase/schema.sql` 전체를 붙여 넣고 **Run**. 새 프로젝트에서 한 번만 실행합니다.
3. **Authentication → Sign In / Providers → Email**
   - Email 로그인 켜기
   - **Confirm email** 켜기를 권장합니다(가입 시 인증 메일 발송).
   - 최소 비밀번호 길이 8 이상
4. **Authentication → URL Configuration**
   - **Site URL**: 배포 주소 (예: `https://haru.example.com/`)
   - **Redirect URLs**: 배포 주소와 로컬 주소를 모두 추가
     `https://haru.example.com/**`, `http://localhost:5173/**`
     (인증 메일·비밀번호 재설정 링크가 이 주소로 돌아옵니다)
5. **실제 사용 전 SMTP 설정 (권장)**: Supabase 기본 메일 발송은 테스트용이라 보낼 수 있는 양이 매우 적습니다. **Authentication → Emails → SMTP Settings**에 사용하는 메일 서비스를 연결하세요.
6. **Realtime 확인**: `schema.sql`이 기록 테이블을 `supabase_realtime` publication에 추가합니다. **Database → Publications → supabase_realtime**에 `checks, workouts, verses, habits, members, families`가 있는지 확인하세요.
7. **Project Settings → API Keys**에서 다음 두 값을 복사합니다.
   - Project URL → `SUPABASE_URL`
   - Publishable key(`sb_publishable_…`) 또는 예전 프로젝트의 anon key → `SUPABASE_PUBLISHABLE_KEY`

> 🔒 **secret / service_role 키는 절대 넣지 마세요.** 브라우저에 노출되면 RLS를 우회할 수 있습니다. `npm run config`는 이런 키를 감지하면 중단합니다.

## 2. 로컬 실행

Node.js 18 이상이 필요합니다.

```bash
cp .env.example .env      # SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY 입력
npm run config            # public/js/config.js 생성
npm run dev               # http://localhost:5173
```

휴대폰으로 시험하려면 HTTPS 주소가 필요합니다(서비스 워커·설치는 HTTPS 또는 localhost에서만 동작). 배포 후 시험하는 것이 가장 간단합니다.

## 3-A. GitHub Pages로 배포 (가장 쉬운 방법)

1. `public/js/config.js`를 열어 두 줄에 값을 직접 넣습니다.
   ```js
   export const SUPABASE_URL = 'https://xxxx.supabase.co';
   export const SUPABASE_KEY = 'sb_publishable_...';
   ```
   공개(publishable) 키는 원래 브라우저에 보이는 키라서 GitHub에 올려도 됩니다. 데이터는 DB 권한(RLS)이 지킵니다. **secret 키는 절대 넣지 마세요.**
2. GitHub에서 새 저장소(예: `haru-family`)를 만들고 프로젝트 파일을 모두 올립니다.
   - `.github/workflows/pages.yml` 파일도 꼭 올라가야 합니다. 점(.)으로 시작하는 폴더는 탐색기나 Finder에서 숨겨져 업로드에서 빠지기 쉽습니다. 빠졌다면 GitHub 웹에서 **Add file → Create new file**을 누르고 이름에 `.github/workflows/pages.yml`을 적은 뒤 내용을 붙여 넣으세요.
3. 저장소 **Settings → Pages → Source**를 **GitHub Actions**로 바꿉니다.
4. **Actions** 탭에서 배포가 끝나면 주소가 나옵니다. 예: `https://아이디.github.io/haru-family/`
5. Supabase **Authentication → URL Configuration**에 그 주소를 넣습니다.
   - Site URL: `https://아이디.github.io/haru-family/`
   - Redirect URLs: `https://아이디.github.io/haru-family/**`

## 3-B. 다른 정적 호스팅

Netlify, Vercel, Cloudflare Pages 등 HTTPS 정적 호스팅이면 됩니다.

| 항목 | 값 |
|---|---|
| Build command | `npm run build` (= config.js 생성) |
| Publish / Output directory | `public` |
| 환경 변수 | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` |

배포 뒤 할 일:
- Supabase의 **Site URL / Redirect URLs**에 실제 배포 주소를 넣었는지 확인
- 앱 파일을 고쳐 다시 배포할 때는 `public/sw.js`의 `VERSION`(예: `haru-v2`)을 올리면 설치된 앱도 새 캐시로 바뀝니다.
- 바꾸고 싶다면 `index.html`의 importmap에서 supabase-js 버전을 정확한 버전(예: `@2.x.y`)으로 고정할 수 있습니다.

### 홈 화면에 추가
- **Android(Chrome)**: 가족 탭의 "홈 화면에 추가" 버튼, 또는 브라우저 메뉴 → 앱 설치
- **iPhone/iPad**: **Safari**에서 공유 버튼 → "홈 화면에 추가" (iOS는 Safari에서만 설치 가능)

## 4. 사용 흐름

1. 첫 사람이 가입 → **새로 만들기**로 가족 공간 생성(관리자) → 이름·색상 선택
2. **가족** 탭의 초대 코드(8자리) 또는 초대 링크를 가족에게 보냄
3. 가족은 링크를 열고 가입 → 코드가 자동 입력된 화면에서 이름·색상 고르고 **참여하기**
4. **오늘** 탭: 체크(성경 읽기·추가 항목), 운동 기록(종류·메모 필수/선택, 시간·횟수 선택), 날짜 이동으로 지난 기록도 입력
5. **달력** 탭: 월간 기록, 구성원·항목 필터, 날짜를 누르면 상세

## 5. 성경 구절 데이터

**앱에는 성경 본문이 들어 있지 않습니다.** 임의의 구절을 만들어 보여 주지 않으며, 등록된 구절이 없는 날은 "등록된 말씀이 없어요"로 표시됩니다.

- 가족 누구나 **말씀 등록**으로 날짜별 구절을 넣을 수 있습니다. 책·장·절, 본문, **번역본**, **출처**가 모두 필수이며 화면에 함께 표시됩니다.
- 여러 날짜를 한꺼번에 넣을 때는 **가족 → CSV로 여러 날 가져오기**를 씁니다.

```csv
date,book,chapter,verse_start,verse_end,text,translation,source
2026-12-02,시편,23,1,2,"(사용 허가받은 본문)",번역본 이름,출처와 허가 범위
```
- `book`은 한국어 성경 66권 이름(예: `요한복음`, `고린도전서`), `verse_end`는 비워 둘 수 있습니다. 이미 구절이 있는 날짜는 건너뜁니다.

**저작권**: 개역개정·새번역 등 대한성서공회 번역본은 저작권이 있어 사용하려면 허가가 필요합니다. 다른 한국어 번역본도 저작권 상태를 사용 전에 발행처(예: 대한성서공회)에 확인해 주세요. 영어로는 KJV, WEB(World English Bible) 같은 퍼블릭 도메인 번역본이 있습니다. 허가 범위를 `source` 칸에 적어 두면 가족 모두가 확인할 수 있습니다.

## 6. 보안과 개인정보

- **비밀번호**: Supabase Auth가 해시하여 저장합니다. 앱 코드는 비밀번호를 저장하거나 로그로 남기지 않습니다.
- **가족 간 격리(RLS)**: 모든 테이블에 RLS가 켜져 있으며 사용자는 자기 가족 데이터만 읽을 수 있습니다. 로그인 전(anon)에는 어떤 데이터도 읽을 수 없습니다.
- **기록 권한**: 체크·운동 기록은 본인 것만 추가·수정·삭제할 수 있습니다. 항목과 말씀은 가족 누구나 관리할 수 있고, 기본 항목(성경 읽기·운동)은 이름만 바꿀 수 있습니다.
- **가족 공간 가입**: 가족 만들기·참여·나가기는 DB 함수(RPC)로만 할 수 있어 `members` 테이블에 직접 행을 넣을 수 없습니다. 초대 코드는 8자리(32자 문자 집합)이고, 틀린 시도는 사용자당 10분에 10회로 제한됩니다. 관리자는 코드를 새로 만들어 이전 코드를 무효화할 수 있습니다.
- **저장하는 개인정보**: 이메일(Supabase Auth), 가족에게 보이는 이름, 색상, 기록 내용. 다른 구성원의 이메일은 화면에 보이지 않습니다.
- **나가기/내보내기**: 구성원이 나가거나 내보내지면 그 사람의 기록은 삭제됩니다. 마지막 구성원이 나가면 가족 공간 전체가 삭제됩니다.

## 7. 테스트

```bash
npm run test:sql   # 임시 PostgreSQL로 schema.sql과 RLS 정책 41개 항목 검증 (PostgreSQL 15+ 필요)
npm run test:ui    # Playwright + Chrome으로 화면 흐름 검증 (PLAYWRIGHT_MODULE, CHROME_PATH 환경 변수로 경로 지정 가능)
```

- `test:sql`은 Supabase의 `auth.uid()`와 역할을 흉내 내 실제 정책을 실행합니다. 다른 가족 데이터 조회·수정·삭제 차단, 다른 사람 이름으로 기록 불가, 초대 코드 대입 제한, 관리자 승계 등을 확인합니다.
- `test:ui`는 supabase-js 대신 `tests/ui/mock-supabase.js`(메모리 백엔드)를 주입해 실제 앱 코드를 실행합니다. 화면 흐름 확인용이며, 실제 Supabase 서버와의 연동 테스트는 아닙니다.

## 8. 현재 한계

- 계정 하나는 가족 공간 하나에만 속할 수 있습니다.
- **오프라인에서 기록은 저장되지 않습니다.** 앱 화면은 열리지만 저장 버튼이 꺼지고 안내가 표시됩니다(나중에 보내는 대기열은 없음).
- **계정 삭제**는 앱 안에서 할 수 없습니다. 필요하면 Supabase 대시보드 **Authentication → Users**에서 삭제하세요(가족 기록도 함께 삭제됨). 앱에서 하려면 service_role 키를 쓰는 Edge Function이 추가로 필요합니다.
- 알림(푸시)은 없습니다.
- Supabase 무료 플랜 프로젝트는 일정 기간 사용이 없으면 일시 중지될 수 있습니다. 대시보드에서 다시 켤 수 있습니다.
- 날짜는 각 기기의 현지 시간 기준입니다.
