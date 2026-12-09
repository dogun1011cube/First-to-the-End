# 시스템 의존성 맵

화살표 `A → B` 는 "A 는 B 의 공개 인터페이스를 직접 호출한다"는 뜻이다. 역방향 영향(예: 채집이 생태계에 영향)은 **이벤트**로만 전달한다. 순환 직접 의존은 금지이며, 스케줄러가 시작 시 `dependsOn` 그래프의 순환을 검사한다.

## 계층 (아래가 기반)

```
L7  meta        : event director · history · legacy · objectives · difficulty
L6  universe    : universe gen · multiverse · reality engineering · creation
L5  space       : star systems · ships · navigation · stations · interplanetary logistics · galaxy civs
L4  society     : npc memory/goals/relations · population · city · culture · politics · diplomacy · civilization
L3  economy     : markets · enterprises · contracts · industry · automation · power · research/tech
L2  world-sim   : terrain · geology · nodes · ecology · climate/weather · disasters · construction · structural
L1  actor       : player components · stats/modifiers · effects · inventory · equipment · crafting · gather · combat
L0  core        : rng · noise · events · scheduler · registry/schema · serialize · ids · math
```

규칙: Ln 은 L0..Ln 만 직접 호출한다. 상위 계층의 반응은 하위 계층이 발행한 이벤트를 구독해서 일어난다.

## 주요 직접 의존

| 시스템 | 직접 의존 | 구독하는 이벤트 | 발행하는 이벤트 |
|---|---|---|---|
| 01 Player entity | core, registry | — | `player.created`, `player.moved` |
| 02 Attributes/Stats | registry, effects(조회), equipment(조회), skills(조회) | — | — |
| 03 Progression | stats | 거의 모든 활동 이벤트(`resource.gathered`, `item.crafted`, `structure.built`, `discovery.made`, `enemy.killed`, `trade.completed`...) | `player.levelUp`, `xp.gained` |
| 04 Skills | registry, progression | `player.levelUp` | `skill.unlocked` |
| 05 Inventory | registry | — | `inventory.changed` |
| 06 Equipment | inventory, stats | — | `equipment.changed` |
| 07 Movement | terrain, construction(충돌 조회), stats | — | `player.moved` |
| 08 Survival | stats, effects, climate(조회), construction(쉼터 조회) | `weather.changed` | `vitals.critical` |
| 09–11 Combat/Weapons/AI | stats, effects, equipment, terrain | — | `combat.hit`, `entity.died` |
| 12 Status effects | registry | — | `effect.applied/expired` |
| 13–15 Construction | inventory, terrain, nodes, registry | `disaster.struck` | `structure.placed/built/destroyed` |
| 16 Interaction | 모든 대상 모듈의 조회 함수 | — | `interaction.*` |
| 17 Gathering | nodes, inventory, stats, equipment | — | `resource.gathered` |
| 18 Crafting | inventory, registry, stats, construction(작업대 조회) | — | `item.crafted` |
| 19 Physics | terrain, construction | — | — |
| 20 Event bus | core | — | — |
| 21–24 Economy | inventory, registry | `resource.gathered`, `structure.built`, `population.changed` | `trade.completed`, `price.changed` |
| 25–30 Industry | inventory, power, registry | `power.shortage` | `production.completed`, `pollution.emitted` |
| 31–33 Power | construction, climate(조회: 일사량/바람) | `weather.changed` | `power.shortage` |
| 34 Env. impact | ecology(쓰기 API), climate | `pollution.emitted`, `resource.gathered`, `structure.built` | `environment.changed` |
| 35–37 Research/Tech/Discovery | inventory, registry | `discovery.made`, `survey.completed` | `tech.unlocked` |
| 41–44 Ecology | climate(조회), terrain | `environment.changed`, `resource.gathered` | `species.declined`, `population.changed` |
| 45–47 Climate/Weather/Ocean | planetgen, terrain | — | `weather.changed`, `season.changed` |
| 48 Geology | terrain, rng | — | `survey.completed` |
| 49 Disasters | climate, geology, construction(피해 API) | `weather.changed` | `disaster.struck` |
| 50 Restoration | ecology, inventory | — | `environment.changed` |
| 51–54 NPC | economy, construction | `trade.completed`, `structure.*`, `disaster.struck`, 플레이어 상호작용 | `npc.*` |
| 55–56 Population/City | economy, construction | `structure.built`, `price.changed`, `disaster.struck` | `population.changed` |
| 57–60 Culture/Politics/Diplomacy/Civ | population, economy, research | 거의 모든 L3–L4 이벤트 | `policy.changed`, `treaty.*`, `civ.*` |
| 61–64 Planets/Colonization/Terraforming | planetgen, climate, ecology, economy | — | `planet.*`, `colony.*` |
| 65–70 Ships/Stations/Logistics | inventory, industry, registry | `production.completed` | `ship.*`, `cargo.*` |
| 71–80 Stellar/Galaxy/Megastructures | universe gen, economy, civ | — | `system.discovered`, `megastructure.*` |
| 81–86 Universe/Multiverse | universe gen, research | `tech.unlocked` | `universe.*` |
| 88–90 Director/History/Legacy | 읽기 전용 질의 | 영속 이벤트 전체 | `event.started` |
| 91–93 Multiplayer/Persistence/Sharding | net, serialize | — | — |

## 통합 루프 (요구된 연결 사슬의 구현 위치)

1. **엔지니어링 → 제작 효율 → 기계 → 산업 건설 → 도시**: `stats.query('craft_speed')` 가 Engineering 을 포함 → 기계 레시피 → 생산 건물 → 정착지 고용·인구 증가.
2. **기온 → 생존 → 단열 → 에너지 → 경제 비용**: 기후/날씨가 주변 온도 → 체온 변화 → 쉼터·난방 건물 → 연료 소비 → 시장 수요/가격.
3. **채집 → 인벤토리 → 제작 → 장비 → 전투력**: 노드 → 트랜잭션 → 레시피 → 장비 수정자 → 피해 계산.
3b. **사냥 → 개체군 → 생태 → 식량 경제**: `combat.killCreature` → `RegionState.pop` 감소 → 일일 로지스틱 성장/포식(`ecology/fauna.populationDay`) → 고기·가죽 드롭 → 요리·제작·시장 판매.
3c. **낮/밤 · 날씨 · 빛 → 위협**: 밤에는 야행성/적대종 출현 가중 ↑, 날씨 시야가 지각 범위를 줄이고, 불 켜진 모닥불·횃불(연료 소모) 반경 24 m 에는 적대종이 생성되지 않는다.
4. **건설 → 구조 → 전력 → 자동화 → 정착지 성장**: 배치 검증 → 안정성 → 전력망 → 생산 네트워크 → 고용/주택.
