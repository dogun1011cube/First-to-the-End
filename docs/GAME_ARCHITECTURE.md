# FIRST TO THE END — 게임 아키텍처

> 상태는 [`ROADMAP.md`](ROADMAP.md)에 기록합니다. 이 문서는 구조와 규칙을 설명합니다.

## 1. 기술 선택

| 영역 | 선택 | 이유 |
|---|---|---|
| 언어 | TypeScript (strict) | 시뮬레이션·클라이언트·테스트가 같은 코드를 공유하고, 시스템 사이 계약을 타입으로 고정 |
| 렌더링 | Phaser 3 (WebGL, `pixelArt: true`) | 2D 타일·스프라이트·카메라·블렌드 모드가 성숙. 픽셀이 흐려지지 않음 |
| 빌드 | Vite | 빠른 개발 서버와 정적 빌드 |
| 저장 | IndexedDB | 큰 세계(청크 수천 개)를 트랜잭션 단위로 안전하게 저장 |
| 테스트 | Vitest + Playwright | 순수 시뮬레이션 단위 테스트 + 실제 브라우저에서 UI로 플레이하는 스모크 |
| 오디오 | WebAudio 합성 | 에셋 없이 동작하는 임시 효과음 |

이전 기록(커밋 `cfa7e15`까지)은 three.js 3D 시제품이었고, 현재 게임은 2D 측면 타일 샌드박스로
다시 만들었습니다. 3D 시절 세이브(v1)는 불러오지 않고 명확한 오류로 거부합니다.

## 2. 폴더 구조

```
content/core/*.json      기본 게임 데이터(아이템·레시피·타일·벽·물체·나무·바이옴·생물·기술·스킬·효과…). 기본 게임도 하나의 모드
src/core/                엔진 중립 기반: rng, noise, events, scheduler, schema, serialize, semver, codec, text, math
src/sim/                 순수 게임 규칙(DOM·Phaser 의존 없음) — 브라우저와 테스트에서 똑같이 실행
  content/               모드 로더·스키마 검증·타일 레지스트리
  world/                 생성(generator/terrain/structures/geography), 청크(chunks), 액체, 지형 변화, 날씨, 식물 성장, 탐험
  actor/                 플레이어: 물리, 사용(채굴·설치·괭이), 인벤토리, 제작, 장비, 생존, 효과, 능력치, 진행, 상호작용
  combat/                근접·원거리·투사체·피해 계산
  ecology/               생물 개체 수·스폰·AI·보스
  economy/, research/    시장, 연구
  commands.ts            모든 플레이어 행동의 단일 입구 processCommand
  sim.ts                 Simulation: 상태 + 컨텍스트 + 스케줄러 + 시스템 등록
  persistence.ts         세이브 봉투, 검증, 마이그레이션, 콘텐츠 복구
src/client/
  art/                   절차적 픽셀 아트(PixelBuf → 캔버스 텍스처): 타일·벽·물체·생물·플레이어·아이콘
  render/                청크 렌더러, 조명 맵, 하늘·시차 배경, 엔티티, 파티클·날씨
  game/                  WorldScene(Phaser 씬), Session(시뮬레이션 + 자동 저장), 입력, 디버그 도구
  ui/                    DOM UI: 메뉴, HUD, 패널(인벤토리·상자·제작·캐릭터·연구·지도), 툴팁, 포맷터
  storage/saves.ts       IndexedDB 저장소
  i18n.ts, settings.ts, audio.ts
tests/                   core / sim / client 단위 테스트
scripts/                 smoke.mjs(브라우저 스모크), bench.ts(시뮬레이션 벤치), validate-content.ts
```

## 3. 시뮬레이션 규칙

1. **상태는 순수 JSON (`GameState`)** — 클래스·Map·함수를 넣지 않습니다. 세이브·검증·(향후) 네트워크 동기화가 단순해집니다.
   타일 데이터만 예외적으로 청크별 TypedArray(`TileWorld`)에 있고, 저장할 때 청크 단위로 직렬화합니다.
2. **저장하지 않는 값은 `ctx.transient`** — 이동 속도, 채굴 진행률, 투사체, 캐시, 알림·이펙트 큐.
3. **모든 행동은 명령** — 클라이언트는 상태를 직접 바꾸지 않고 `processCommand`로 요청합니다
   (input, select, craft, interact, container, equip, invMove, research, skill, buy/sell, respawn, mode …).
   명령은 사거리·도구 등급·재료·쿨다운을 서버처럼 검증합니다. 멀티플레이 서버가 생기면 같은 함수를 서버에서 실행합니다.
4. **결정성** — 무작위는 모두 시드 + 이름 붙은 스트림(`ctx.rng('spawn:p1')`)에서 나옵니다. 같은 시드 = 같은 세계.
5. **이벤트로 느슨하게 연결** — 시스템은 `ctx.events`로 사실을 알리고(`tile.broken`, `combat.hit`, `tile.tilled` …),
   클라이언트는 이를 구독해 효과음·파티클·토스트를 만듭니다. 시뮬레이션은 렌더링을 모릅니다.
6. **데이터 주도** — 아이템·레시피·타일 등은 JSON이며 로드 시 스키마 검증을 거칩니다. 잘못된 모드는 거부되고 보고됩니다.

### 스케줄러 계층 (`src/core/scheduler.ts`, 고정 틱 1/60초)

| 계층 | 주기 | 시스템 |
|---|---|---|
| frame | 매 틱 | physics, use, creatures, projectiles, drops, dynamics(1/20초), liquids |
| fast | 0.25초 | survival, spawning, exploration |
| medium | 1초 | calendar, weather, plants, randomTicks, research.passive, discovery |
| slow | 10초 | spoilage, chunks.unload |

느린 계층은 경과 시간 `dt`를 한 번에 받아 해석적으로 처리합니다(작물 성장·부패는 시간 기반이라 언로드 중에도 따라잡음).

### 세계 모델

- 세계 너비 4096/8192/16384/32768칸, 높이 1024칸, 가로 wrap. 32×32 청크.
- 칸마다 전경 타일, 배경 벽, 메타(변형·성장 단계·플레이어 설치 표시), 액체(양·종류).
- 구역: 하늘 / 지표 / 지하 / 동굴 / 심연 (`zoneAt`). 바이옴은 지리 노이즈(기온·습도·대륙)로 결정.
- 구조 지지: 플레이어가 놓은 블록은 지지 거리(span) 안에서 받쳐져야 하며, 지지를 잃으면 무너집니다.

## 4. 클라이언트

- **카메라 3개**: 하늘·시차 배경(줌 없음) / 세계(줌) / 화면 고정 효과(비·눈 입자, 번개 섬광).
- **레이어 순서**: 배경 → 청크 → 물체 → 파티클·안개 → **조명(MULTIPLY)** → 플레이어·생물·드롭 → 커서·고스트 → 화면.
  액터는 조명 위에 그리고 조명 맵에서 샘플한 색으로 직접 틴트합니다(밤에도 최소 밝기 보장, 이중 어둡기 방지).
- **조명**: 약 20Hz로 시야 + 14칸 여유 범위의 빛을 계산(햇빛·횃불·용암·발광 타일), 선형 필터로 부드럽게 늘립니다.
- **청크 렌더**: 청크마다 캔버스 텍스처 1장, 바뀐 청크만 다시 그립니다.
- **UI**: DOM 오버레이. 패널은 열려 있을 때만 갱신하고, 상태 서명이 바뀔 때만 다시 그립니다.
- **세션**: `Session`이 시뮬레이션을 실제 시간에 맞춰 진행하고, 자동 저장·탭 숨김 시 저장을 맡습니다.

## 5. 의존 방향

`core` ← `sim` ← `client`. `sim`은 `client`를 import하지 않습니다(테스트에서 브라우저 없이 실행 가능해야 함).
`sim` 안에서는 actor/combat/ecology가 world를 호출하고, 반대 방향 영향은 이벤트로 전달합니다.
