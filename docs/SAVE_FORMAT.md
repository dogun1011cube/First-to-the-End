# 세이브 포맷

## 봉투(Envelope)

```jsonc
{
  "format": "FTTE-SAVE",       // 식별자 — 다르면 거부
  "version": 1,                // 스키마 버전 — 마이그레이션 기준
  "gameVersion": "0.1.0",
  "savedAt": "2026-12-09T00:00:00.000Z",
  "slot": "manual-1",          // manual-N | autosave-N | server
  "mods": [{ "id": "core", "version": "1.0.0" }],
  "checksum": "fnv1a-hex",     // state JSON 의 FNV-1a 해시
  "state": { /* GameState */ }
}
```

## GameState 원칙

- 순수 JSON (Map/Set/클래스/함수 없음). 키 순서는 의미 없음.
- **저장하는 것**: 시드, 시간, 플레이어 컴포넌트, 인벤토리, 장비, 구조물, 노드 고갈 delta, 발견 기록, 정착지/경제/연구/생태/문명 상태, 역사 로그.
- **저장하지 않는 것**(`Transient`): 진행 중 행동의 진행률, 렌더 캐시, 이동 속도 벡터, AI 경로 캐시, 이벤트 버스 히스토리, 프로파일링 데이터. 시드에서 재생성 가능한 것(지형, 노드의 기본 배치, 미방문 항성계)도 저장하지 않는다.

## 버전 마이그레이션

- `src/core/serialize.ts` 의 `MigrationRegistry` 에 `from → from+1` 함수를 등록.
- 로드: 포맷 검사 → 체크섬 검사(불일치 시 경고 후 복구 시도 가능) → 순차 마이그레이션 → 불변식 검증(음수 수량, 고아 참조) → 상태 반환.
- 미래 버전(현재보다 큰 version) 세이브는 거부한다.
- 필요 모드가 없으면 로드를 거부하고 누락 모드를 보고한다.

## 슬롯과 백업

- 브라우저: `localStorage` 키 `ftte.save.<slot>`. 자동저장은 `autosave-1..3` 회전(가장 오래된 것을 덮어씀). 수동 슬롯 `manual-1..5`. 파일 내보내기/가져오기(.json).
- 쓰기 실패(용량 초과) 시 기존 슬롯을 지우지 않는다(새 데이터를 먼저 직렬화·검증 후 교체).
- 서버: `server-data/world.json` 에 원자적 쓰기(임시 파일 → rename), 직전 N개 백업 `world.bak.<n>.json`. 시작 시 본 파일이 손상되면 최신 정상 백업으로 복구.

## 버전 기록

| version | 변경 |
|---|---|
| 1 | 최초 포맷 |
