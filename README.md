# FIRST TO THE END

끝까지, 가장 먼저 — 브라우저에서 돌아가는 2D 픽셀 샌드박스입니다. 결정적 시드로 만들어지는 거대한 타일 세계를
탐험하고, 채굴하고, 짓고, 만들고, 연구하며 살아남습니다. 집을 지으면 이주민이 찾아와 마을이 생기고, 이주민끼리 친구나
앙숙이 되며, 습격·나그네·축제·열병 같은 사건이 마을에 일어납니다. 마을 창고에 음식과 도구를 모아 두면 이주민이 꺼내 쓰고,
청사진을 깔면 건축가 이주민이 직접 짓습니다. 전력·벨트·액체 관망으로 공장을 자동화할 수 있습니다.
TypeScript · Phaser 3 · Vite.

> 그래픽은 모두 코드로 생성한 **임시 픽셀 아트**입니다. 무엇이 동작하고 무엇이 아직 없는지는
> [`docs/ROADMAP.md`](docs/ROADMAP.md)에 정직하게 적어 두었습니다.

## 실행

```bash
npm install
```

```bash
npm run dev
```

개발 서버가 알려 주는 주소(기본 http://localhost:5173)를 브라우저에서 엽니다. 배포용 빌드는 `npm run build`,
빌드 결과 미리보기는 `npm run preview`입니다.

## 조작

| 키 | 동작 |
|---|---|
| A/D, ←/→ | 이동 (Shift: 달리기) |
| Space | 점프 · W/S 사다리 · S 발판 아래로 |
| 마우스 왼쪽 | 채굴 / 설치 / 공격 / 괭이질 |
| 마우스 오른쪽 | 상호작용 (문, 상자·기계·펌프·배출구·분류 벨트, 침대(집 판정 보기), 상인 노점, 이주민·떠돌이 상인, 수확, 물 마시기, 컨베이어 방향 바꾸기) |
| B | 건설 계획 모드 (끌어서 청사진, 오른쪽 클릭으로 취소) |
| 1–0, 휠 | 단축칸 선택 · Q 떨어뜨리기 |
| E 또는 I / C / K / T / M / N | 소지품 / 제작 / 캐릭터 / 연구 / 지도 / 정착지 |
| Esc | 닫기 · 일시정지 메뉴 |
| F5 / F3 / +− | 빠른 저장 / 진단 정보 / 확대·축소 |

## 개발

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run build && npm run smoke
```

- `npm test` — 시뮬레이션·저장·번역 단위 테스트 (Vitest)
- `npm run smoke` — 빌드된 게임을 실제 Chromium에서 UI로 플레이하는 스모크 테스트 (Playwright)
- `npm run sim:bench` — 헤드리스 시뮬레이션 성능 측정
- `npm run content:validate` — `content/` 데이터 검증

## 문서

- [로드맵과 현재 상태](docs/ROADMAP.md)
- [게임 아키텍처](docs/GAME_ARCHITECTURE.md)
- [세이브 포맷](docs/SAVE_FORMAT.md)
- [테스트 전략](docs/TESTING_STRATEGY.md)
- [성능 예산](docs/PERFORMANCE_BUDGET.md)

## 콘텐츠와 모드

아이템·레시피·타일·벽·물체·나무·바이옴·생물·기술·스킬·효과·이주민 특성·문화는 모두 `content/core/*.json` 데이터입니다.
기본 게임도 하나의 모드로 로드되어 스키마 검증을 거치며, 다른 모드도 같은 방식으로 추가할 수 있습니다.
