/** UI localization. Korean is the default; content names come from content data ({en, ko}). */
import { tr, type Lang, type LocalizedText } from '../core/text';

type Dict = Record<string, string>;

const ko: Dict = {
  'game.title': 'FIRST TO THE END', 'game.subtitle': '끝까지, 가장 먼저 — 2D 픽셀 샌드박스',
  'title.continue': '이어하기', 'title.new': '새 세계', 'title.load': '세계 불러오기', 'title.settings': '설정', 'title.help': '조작법', 'title.credits': '정보',
  'title.version': '버전 {v} · 저장 형식 v{s}', 'title.noSaves': '저장된 세계가 없습니다. 새 세계를 만들어 보세요.', 'title.loading': '세계를 불러오는 중…', 'title.generating': '세계를 생성하는 중…',
  'title.back': '뒤로', 'title.next': '다음', 'title.create': '세계 생성', 'title.start': '모험 시작',
  'world.name': '세계 이름', 'world.seed': '시드', 'world.seedHint': '같은 시드는 같은 세계를 만듭니다', 'world.random': '무작위', 'world.size': '세계 크기',
  'world.size.small': '작음 (4096)', 'world.size.medium': '보통 (8192)', 'world.size.large': '큼 (16384)', 'world.size.huge': '거대 (32768)',
  'world.preset': '난이도 프리셋', 'preset.relaxed': '느긋함', 'preset.standard': '표준', 'preset.hardcore': '하드코어', 'preset.peaceful': '평화', 'preset.creative': '창작',
  'preset.relaxed.d': '생존 압박이 약하고 적이 적습니다.', 'preset.standard.d': '균형 잡힌 생존 경험.', 'preset.hardcore.d': '배고픔·추위·적이 혹독하고 사망 시 장비도 떨어뜨립니다.',
  'preset.peaceful.d': '적대적 생물이 없습니다.', 'preset.creative.d': '무한 자원, 비행, 즉시 채굴.',
  'world.advanced': '세부 설정', 'world.hunger': '배고픔 속도', 'world.thirst': '갈증 속도', 'world.temperature': '기온 영향', 'world.enemies': '적대 생물', 'world.enemyDensity': '생물 밀도', 'world.aggression': '공격성', 'world.timeScale': '시간 속도',
  'char.title': '캐릭터 만들기', 'char.name': '이름', 'char.background': '출신', 'char.appearance': '외형', 'char.skin': '피부', 'char.hair': '머리색', 'char.outfit': '옷', 'char.hairStyle': '머리 모양', 'char.body': '체형', 'char.randomize': '무작위 외형',
  'char.startItems': '시작 소지품', 'char.attrs': '능력치 보너스',
  'hair.0': '짧은 머리', 'hair.1': '긴 머리', 'hair.2': '뻗친 머리', 'hair.3': '삭발', 'hair.4': '포니테일', 'body.0': '보통', 'body.1': '건장',
  'load.title': '세계 불러오기', 'load.play': '플레이', 'load.delete': '삭제', 'load.export': '내보내기', 'load.import': '파일에서 가져오기', 'load.confirmDelete': '"{name}" 세계를 영구 삭제할까요? 되돌릴 수 없습니다.',
  'load.damaged': '손상됨: {err} — 내보내기로 원본을 보관할 수 있습니다.', 'load.day': '{d}일차', 'load.saved': '저장: {t}', 'load.size': '{kb} KB', 'load.imported': '세계를 가져왔습니다.', 'load.importFailed': '가져오기 실패: {err}',
  'load.failed': '불러오기 실패: {err}', 'load.recovered': '저장 파일이 손상되어 직전 저장본으로 복구했습니다.',
  'hud.health': '체력', 'hud.stamina': '기력', 'hud.hunger': '포만감', 'hud.thirst': '수분', 'hud.temp': '체온', 'hud.oxygen': '산소', 'hud.fatigue': '피로',
  'hud.day': '{d}일차 {time}', 'hud.depth': '{zone} · 깊이 {d}m', 'hud.surfaceAlt': '{zone} · 고도 {d}m', 'hud.dead': '사망했습니다', 'hud.respawn': '부활 (R)', 'hud.respawnIn': '{s}초 후 부활 가능',
  'hud.saved': '저장 완료', 'hud.saving': '저장 중…', 'hud.saveFailed': '저장 실패: {err}', 'hud.creative': '창작 모드',
  'zone.sky': '하늘', 'zone.surface': '지상', 'zone.underground': '지하', 'zone.cavern': '동굴', 'zone.abyss': '심연',
  'season.0': '봄', 'season.1': '여름', 'season.2': '가을', 'season.3': '겨울',
  'weather.clear': '맑음', 'weather.cloudy': '흐림', 'weather.rain': '비', 'weather.storm': '폭풍', 'weather.snow': '눈', 'weather.blizzard': '눈보라', 'weather.fog': '안개', 'weather.heatwave': '폭염', 'weather.sandstorm': '모래폭풍',
  'panel.inventory': '소지품', 'panel.crafting': '제작', 'panel.character': '캐릭터', 'panel.research': '연구', 'panel.map': '지도', 'panel.container': '보관함', 'panel.settings': '설정', 'panel.help': '조작법', 'panel.pause': '일시정지', 'panel.world': '세계 정보', 'panel.history': '연대기', 'panel.trade': '거래',
  'machine.noGrid': '전력망에 연결되지 않음 — 발전기에 붙이거나 전신주 근처에 두세요.', 'machine.grid': '전력망: 공급 {supply}W / 수요 {demand}W ({p}%)', 'machine.gridIdle': '전력망 대기 중 (장치 {n}개)', 'machine.output': '출력 {n}W / 최대 {max}W', 'machine.sunny': '햇빛을 받는 중', 'machine.noSun': '햇빛 없음 (밤, 지붕 아래, 흐림)', 'machine.fuel': '연소 중: {item} — 최대 출력으로 약 {s}초 남음', 'machine.noFuel': '연료 없음 — 칸이나 맞닿은 상자에 연료를 넣으세요.', 'machine.fuelHint': '연료 1단위는 {kj}kJ의 전기를 만듭니다. 전력이 필요할 때만 연료를 씁니다.', 'machine.draw': '소비 전력 {n}W', 'machine.recipe': '제작법', 'machine.pick': '— 제작법 선택 —', 'machine.crafterHint': '재료는 자기 칸이나 맞닿은 상자에서 가져오고, 결과물은 맞닿은 상자(없으면 자기 칸)에 넣습니다.',
  'machine.status.idle': '대기', 'machine.status.working': '작동 중', 'machine.status.no_inputs': '재료 부족', 'machine.status.output_full': '결과물 칸이 가득 참', 'machine.status.no_power': '전력 부족', 'msg.recipeSet': '제작법을 정했습니다: {recipe}',
  'panel.machine': '기계', 'machine.store': ' · 축전 {kj}/{max}kJ', 'machine.battery': '충전량 {p}% ({kj}/{max}kJ)', 'machine.charging': '충전 중 {n}W', 'machine.discharging': '방전 중 {n}W — 발전이 모자라 저장한 전기를 쓰는 중', 'machine.batteryIdle': '대기 — 남는 전력이 있으면 충전합니다', 'machine.batteryHint': '최대 {n}W로 충전·방전합니다. 발전기(또는 태양광)와 같은 전력망에 두세요.',
  'machine.dir': '방향', 'machine.dirRight': '→ 오른쪽으로 옮김', 'machine.dirLeft': '← 왼쪽으로 옮김', 'machine.flip': '방향 바꾸기', 'machine.filter': '거르기', 'machine.filterAny': '— 모든 물건 —', 'machine.inserterHint': '뒤쪽 상자(또는 기계의 결과물)에서 하나씩 꺼내 앞쪽 벨트·상자·기계로 옮깁니다. 벨트는 끝에 닿은 상자나 기계에 넣어 줍니다.',
  'machine.status.no_source': '뒤쪽에 상자가 없음', 'machine.status.no_target': '앞쪽에 벨트나 상자가 없음', 'machine.status.empty': '옮길 물건이 없음', 'machine.status.blocked': '앞이 막혀 기다리는 중',
  'trade.buy': '사기', 'trade.sell': '팔기', 'trade.buyN': '{n}개 사기', 'trade.sellN': '{n}개 팔기', 'trade.sellAll': '모두 팔기', 'trade.price': '개당 {n}', 'trade.total': '합계 {n} 크레딧', 'trade.stock': '재고 {n}', 'trade.have': '보유 {n}', 'trade.till': '상인 자금 {n} 크레딧', 'trade.tax': '세금 {p}%', 'trade.search': '물건 검색…', 'trade.nothingToBuy': '지금 파는 물건이 없습니다.', 'trade.nothingToSell': '팔 수 있는 물건이 없습니다.',
  'trade.hint': '많이 살수록 값이 오르고, 많이 팔수록 값이 내려갑니다. 상단이 매일 물건과 자금을 채웁니다. 닳은 도구는 덜 받습니다.',
  'inv.equipment': '장비', 'inv.hotbar': '단축칸', 'inv.backpack': '가방', 'inv.sort': '정렬', 'inv.trash': '버리기', 'inv.use': '사용', 'inv.equip': '장착', 'inv.unequip': '해제', 'inv.drop': '떨어뜨리기', 'inv.split': '절반 나누기',
  'inv.weight': '무게 {w} / {max}', 'inv.wallet': '{n} 크레딧', 'inv.empty': '비어 있음', 'inv.hint': '클릭: 집기/놓기 · 우클릭: 절반 · Shift+클릭: 빠른 이동 · 더블클릭: 사용/장착',
  'item.durability': '내구도 {n}/{max}', 'item.quality': '품질 ×{n}', 'item.weight': '무게 {n}', 'item.value': '가치 {n}', 'item.fresh': '신선도 {n}%', 'item.damage': '피해 {n}', 'item.armor': '방어 {n}',
  'item.tool': '{tool} 등급 {tier} · 위력 {power}', 'item.places': '설치 가능', 'item.food': '섭취: {effects}', 'item.fuel': '연료 {n}', 'item.stack': '최대 {n}개',
  'tool.pickaxe': '곡괭이', 'tool.axe': '도끼', 'tool.hammer': '망치', 'tool.shovel': '삽', 'tool.sickle': '낫', 'tool.drill': '드릴', 'tool.knife': '칼', 'tool.scanner': '스캐너', 'tool.hoe': '괭이',
  'hud.growth': '{name} · 성장 {pct}%', 'hud.bossPhase': '{n}/{max}단계', 'hud.ripe': '{name} · 수확 가능', 'hud.farmland': '경작지', 'hud.watered': '물 충분', 'hud.dry': '건조함',
  'slot.head': '머리', 'slot.body': '몸', 'slot.legs': '다리', 'slot.feet': '발', 'slot.hands': '손', 'slot.offhand': '보조', 'slot.back': '등', 'slot.accessory': '장신구', 'slot.mainhand': '주무기',
  'craft.search': '레시피 검색…', 'craft.all': '전체', 'craft.available': '제작 가능', 'craft.make': '제작', 'craft.makeN': '×{n}', 'craft.max': '최대', 'craft.station': '작업대: {s}', 'craft.hand': '맨손',
  'craft.needStation': '{s} 근처에서 제작해야 합니다', 'craft.locked': '잠김: {why}', 'craft.inputs': '재료', 'craft.outputs': '결과', 'craft.time': '{s}초', 'craft.none': '조건에 맞는 레시피가 없습니다.',
  'craft.nearby': '주변 작업대: {list}', 'craft.noneNearby': '주변 작업대 없음 (맨손 제작만 가능)',
  'cat.all': '전체', 'cat.material': '재료', 'cat.tool': '도구', 'cat.weapon': '무기', 'cat.armor': '방어구', 'cat.consumable': '소모품', 'cat.placeable': '설치물', 'cat.component': '부품', 'cat.seed': '씨앗', 'cat.ammo': '탄약', 'cat.fuel': '연료',
  'research.points': '연구 포인트: {n}', 'research.active': '진행 중: {tech} ({p}%)', 'research.none': '진행 중인 연구 없음', 'research.start': '연구 시작', 'research.cost': '{n} 포인트', 'research.done': '완료', 'research.locked': '선행: {list}', 'research.era': '{n}시대',
  'research.hint': '연구 책상 근처에 있으면 연구가 빨라집니다. 광석·유물·생물을 발견하면 포인트를 얻습니다.', 'research.unlocks': '해금: {list}',
  'char.level': '레벨 {n}', 'char.xp': '경험치 {xp} / {next}', 'char.attributes': '능력치', 'char.unspent': '미사용 포인트 {n}', 'char.skills': '기술', 'char.skillPoints': '기술 포인트 {n}', 'char.learn': '습득', 'char.stats': '세부 수치', 'char.effects': '상태 효과', 'char.deaths': '사망 {n}회',
  'map.legend': '탐험한 지형 · 드래그로 이동 · 휠로 확대', 'map.you': '현재 위치', 'map.spawn': '시작 지점', 'map.bed': '침대',
  'container.take': '모두 꺼내기', 'container.put': '모두 넣기', 'container.yours': '내 소지품',
  'pause.resume': '계속하기', 'pause.save': '저장하기', 'pause.settings': '설정', 'pause.help': '조작법', 'pause.quit': '저장 후 타이틀로', 'pause.mode': '모드 전환 (창작/생존)', 'pause.world': '세계 정보',
  'settings.language': '언어', 'settings.zoom': '화면 확대', 'settings.volume': '효과음 음량', 'settings.autosave': '자동 저장 간격', 'settings.autosaveOff': '끔', 'settings.minutes': '{n}분',
  'settings.particles': '파티클', 'settings.weatherFx': '날씨 효과', 'settings.screenShake': '화면 흔들림', 'settings.lighting': '조명', 'settings.showFps': 'FPS 표시', 'settings.uiScale': 'UI 크기',
  'settings.smoothLight': '부드러운 조명',
  'help.move': 'A/D 또는 ←/→: 이동 · Shift: 달리기 · Space: 점프 · W/S: 사다리 오르내리기 · S: 발판 아래로', 'help.use': '마우스 왼쪽: 채굴 / 설치 / 공격 · 마우스 오른쪽: 상호작용(문, 상자, 침대, 수확, 물 마시기, 정착민과 대화, 상인과 거래)',
  'help.items': '1–0 / 휠: 단축칸 선택 · Q: 들고 있는 아이템 떨어뜨리기 · E 또는 I: 소지품 · C: 제작 · K: 캐릭터 · T: 연구 · M: 지도 · N: 정착지',
  'help.system': 'Esc: 메뉴/닫기 · F5: 빠른 저장 · +/−: 확대/축소 · F3: 진단 정보 · R: 부활(사망 시)',
  'help.tips': '시작 팁: 나무를 도끼로 베어 통나무를 얻고(맨손 제작: 통나무 작업대), 작업대 근처에서 판자·도구·가구를 만드세요. 밤에는 위험한 생물이 나옵니다 — 횃불과 집을 준비하세요. 침대를 쓰면 부활 지점이 됩니다. 괭이로 흙을 갈아 경작지를 만들고 씨앗을 심으면 작물이 더 빨리 자랍니다(비가 오거나 물가면 더 빨리). 지도(M)에 표시된 상인 야영지에서 남는 물건을 팔고 생필품을 살 수 있습니다. 깊이 내려갈수록 좋은 광석과 위험이 기다립니다.',
  'diag.fps': 'FPS {n}', 'diag.sim': '시뮬레이션 {ms}ms', 'diag.chunks': '청크 {n} (생성 {g})', 'diag.worldgen.ready': '월드 생성: 워커 {w} · 메인 {m} · 요청 {q} · 대기 {p} · {ms}ms/청크', 'diag.worldgen.starting': '월드 생성: 워커 준비 중 · 메인 {m}', 'diag.worldgen.off': '월드 생성: 메인 스레드 {m}', 'diag.worldgen.failed': '월드 생성: 워커 꺼짐 · 메인 {m}', 'diag.light': '조명 {ms}ms', 'diag.entities': '생물 {c} · 드롭 {d} · 오브젝트 {o}', 'diag.pos': '위치 {x}, {y} · {biome}',
  'msg.welcome': '{name}님, 환영합니다. 끝까지, 가장 먼저 도달하세요.', 'msg.died': '사망했습니다 ({cause}).', 'msg.bedLost': '침대가 없어 시작 지점에서 부활합니다.', 'msg.spawnSet': '부활 지점을 설정했습니다.',
  'msg.levelUp': '레벨 {level} 달성!', 'msg.achievement': '업적 달성: {id}', 'msg.techUnlocked': '연구 완료: {tech}', 'msg.discovery': '새로운 발견: {key}', 'msg.itemBroken': '장비가 부서졌습니다: {item}', 'msg.itemBroke': '도구가 부서졌습니다: {item}',
  'msg.terminal': '고대 단말기를 해독했습니다.', 'msg.coins': '{amount} 크레딧을 얻었습니다.', 'msg.attrGrowth': '능력치가 성장했습니다: {attr}', 'msg.bossAwakens': '{boss}이(가) 깨어났습니다!', 'msg.bossPhase': '{boss}이(가) 분노합니다 (단계 {phase})', 'msg.bossDefeated': '{boss}을(를) 쓰러뜨렸습니다!',
  'msg.modeChanged': '{mode} 모드로 전환했습니다.', 'msg.picked': '+{n} {item}',
  'cause.fall': '추락', 'cause.lava': '용암', 'cause.drown': '익사', 'cause.starvation': '굶주림', 'cause.dehydration': '탈수', 'cause.cold': '저체온', 'cause.heat': '열사병', 'cause.creature': '생물의 공격', 'cause.effect': '상태 이상', 'cause.condition': '상태 이상', 'cause.suffocation': '질식',
  'mode.survival': '생존', 'mode.creative': '창작',
  'err.too_far': '너무 멉니다.', 'err.missing_items': '재료가 부족합니다.', 'err.blocked': '공간이 막혀 있습니다.', 'err.blocked_body': '누군가 서 있어서 설치할 수 없습니다.', 'err.unsupported': '지지할 곳이 없습니다.', 'err.no_attachment': '붙일 곳이 없습니다.',
  'err.occupied': '이미 무언가 있습니다.', 'err.bad_ground': '이 땅에는 심을 수 없습니다.', 'err.out_of_bounds': '세계 밖입니다.', 'err.lava': '용암 위에는 설치할 수 없습니다.', 'err.inventory_full': '소지품이 가득 찼습니다.', 'err.too_heavy': '너무 무겁습니다.',
  'err.need_tier': '더 좋은 도구가 필요합니다.', 'err.need_tool': '알맞은 도구가 필요합니다.', 'err.unbreakable': '부술 수 없습니다.', 'err.need_station': '작업대가 필요합니다.', 'err.need_tech': '연구가 필요합니다.', 'err.need_skill': '기술이 필요합니다.', 'err.need_level': '레벨이 부족합니다.',
  'err.undiscovered': '아직 발견하지 못한 레시피입니다.', 'err.industrial_only': '기계에서만 만들 수 있습니다.', 'err.unknown_recipe': '알 수 없는 레시피입니다.', 'err.dead': '사망 상태입니다.', 'err.not_dead': '살아 있습니다.',
  'err.not_owner': '다른 사람의 소유입니다.', 'err.not_ripe': '아직 다 자라지 않았습니다.', 'err.no_water': '물이 없습니다.', 'err.salt_water': '바닷물은 마실 수 없습니다.', 'err.not_thirsty': '목마르지 않습니다.', 'err.not_tired': '피곤하지 않습니다.',
  'err.not_consumable': '사용할 수 없습니다.', 'err.not_equippable': '장착할 수 없습니다.', 'err.requirement_not_met': '착용 조건을 충족하지 못했습니다.', 'err.no_ammo': '탄약이 없습니다: {item}', 'err.no_container': '보관함이 없습니다.',
  'err.insufficient_funds': '돈이 부족합니다.', 'err.wrong_depth': '여기서는 쓸 수 없습니다 — 더 깊이 내려가세요.', 'err.boss_present': '이미 수호자가 깨어 있습니다.', 'err.no_room': '깨어날 공간이 없습니다.', 'err.no_object': '대상이 없습니다.', 'err.wrong_machine': '이 기계로는 만들 수 없습니다.', 'err.not_a_machine': '기계가 아닙니다.', 'err.cannot_rotate': '방향을 바꿀 수 없습니다.', 'err.unknown_item': '알 수 없는 물건입니다.', 'err.out_of_stock': '재고가 부족합니다.', 'err.market_cannot_afford': '상인에게 돈이 부족합니다.', 'err.not_traded': '이 물건은 거래하지 않습니다.', 'err.market_closed': '교역소가 사라졌습니다.', 'err.no_market': '시장이 없습니다.', 'err.bad_count': '수량이 올바르지 않습니다.', 'err.no_points': '포인트가 없습니다.', 'err.not_enough_points': '포인트가 부족합니다.', 'err.missing_prerequisite': '선행 조건이 필요합니다.', 'err.already_active': '이미 진행 중입니다.', 'err.already_unlocked': '이미 해금했습니다.',
  'err.not_permitted': '권한이 없습니다.', 'err.nothing': '아무것도 없습니다.', 'err.level_too_low': '레벨이 부족합니다.', 'err.attribute_max': '능력치가 최대입니다.', 'err.incompatible_slot': '그 칸에 넣을 수 없습니다.', 'err.not_accepted': '받지 않는 물건입니다.',
  'err.generic': '할 수 없습니다 ({code}).',
  'common.close': '닫기', 'common.yes': '예', 'common.no': '아니오', 'common.ok': '확인', 'common.cancel': '취소', 'common.on': '켬', 'common.off': '끔', 'common.none': '없음',
  'about.p1': 'FIRST TO THE END는 탐험·생존·제작·연구를 하나로 엮는 2D 픽셀 샌드박스입니다. 세계는 시드로부터 결정적으로 생성되고, 모든 행동은 시뮬레이션 명령을 거쳐 처리됩니다.',
  'about.p2': '현재 단계에서는 지형 생성, 채굴·건축·구조 지지, 물과 용암, 생존, 생물과 전투, 농사와 날씨, 제작과 연구, 저장/불러오기가 동작합니다. 자동화·정착지·우주·멀티플레이는 로드맵(docs/ROADMAP.md)에 따라 개발 중입니다.',
  'about.p3': '모든 그래픽은 코드로 생성한 절차적 픽셀 아트로, 최종 아트가 아닌 개발용 자산입니다. 효과음도 WebAudio로 합성합니다.',
  'char.achievements': '업적', 'char.allocate': '추가 능력치 분배 (남은 포인트 {n})', 'char.defaultName': '개척자',
  'container.hint': '내 칸 클릭: 넣기 · 보관함 칸 클릭: 꺼내기 · Shift+클릭: 절반만', 'craft.water': '물가',
  'diag.render': '렌더 청크 {n} · 다시 그림 {r} ({ms}ms)', 'diag.tick': '틱 {n}',
  'effkind.buff': '이로운 효과', 'effkind.debuff': '해로운 효과', 'effkind.injury': '부상', 'effkind.environment': '환경 효과', 'effkind.technology': '기술 효과',
  'err.crash': '오류가 발생했습니다: {msg}', 'err.invalid_name': '이름은 1~24자이며 < > { } 문자는 쓸 수 없습니다.',
  'inv.dropHint': '아이템을 여기로 끌어다 놓거나, 칸을 고른 뒤 여기를 클릭하면 바닥에 떨어뜨립니다', 'item.cure': '상태 이상 치료', 'item.summons': '사용: {boss}을(를) 깨웁니다', 'item.summonWhere': '사용 가능한 곳: {zones}',
  'map.center': '내 위치로', 'map.loading': '불러오는 구역 {n}개',
  'research.needFacility': '필요 시설: {s}', 'research.nothing': '지금 시작할 수 있는 연구가 없습니다. "잠긴 연구 표시"로 선행 조건을 확인하세요.', 'research.showDone': '완료한 연구 표시', 'research.showLocked': '잠긴 연구 표시',
  'settings.auto': '자동', 'slot.accessory2': '장신구 2',
  'structure.cabin': '오두막', 'structure.dungeon': '지하 던전', 'structure.geode': '정동', 'structure.meteor': '운석 낙하지', 'structure.mineshaft': '폐광', 'structure.ruin': '고대 유적', 'structure.sky_island': '하늘 섬', 'structure.vault': '봉인된 금고', 'structure.trader_camp': '상인 야영지',
  'title.noStorage': '브라우저 저장소를 쓸 수 없어 저장 기능이 꺼져 있습니다', 'world.defaultName': '새로운 세계', 'world.sizeHint': '큰 세계일수록 탐험할 곳이 많지만 저장 파일이 커집니다',
  'worldinfo.created': '생성일', 'worldinfo.creatures': '활동 중인 생물', 'worldinfo.day': '날짜', 'worldinfo.objects': '설치물', 'worldinfo.structures': '발견한 구조물', 'worldinfo.version': '게임 버전',
  'hud.lava': '용암', 'hud.water': '물',
  'help.build': '건축 팁: 블록은 땅이나 다른 블록·벽에 붙여야 놓을 수 있습니다. 지지대 없이 너무 멀리 뻗은 블록은 무너지니, 돌·벽돌처럼 단단한 재료로 기둥을 세우세요. 뒷벽은 실내를 만들고 빛을 막아 줍니다.',
  'skillcat.combat': '전투', 'skillcat.engineering': '공학', 'skillcat.construction': '건설', 'skillcat.exploration': '탐험', 'skillcat.science': '과학', 'skillcat.economics': '경제', 'skillcat.diplomacy': '외교', 'skillcat.ecology': '생태', 'skillcat.automation': '자동화', 'skillcat.spaceflight': '우주 비행',
  'field.physics': '물리학', 'field.chemistry': '화학', 'field.biology': '생물학', 'field.materials': '재료공학', 'field.computing': '컴퓨팅', 'field.robotics': '로봇공학', 'field.energy': '에너지', 'field.construction': '건설', 'field.transportation': '운송', 'field.medicine': '의학', 'field.agriculture': '농업', 'field.astronomy': '천문학', 'field.space': '우주', 'field.civilization': '문명', 'field.speculative': '미래 기술',
  'ach.first_harvest': '첫 수확', 'ach.lumberjack': '나무꾼', 'ach.miner': '광부', 'ach.craftsman': '장인', 'ach.builder': '건축가', 'ach.merchant_prince': '상인 왕자', 'ach.explorer': '탐험가', 'ach.hunter': '사냥꾼', 'ach.scientist': '과학자', 'ach.veteran': '베테랑',
  'cap.advanced_logic': '고급 논리 회로', 'cap.automation_networks': '자동화 네트워크', 'cap.contracts': '계약', 'cap.ecosystem_survey': '생태계 조사', 'cap.enterprises': '기업 설립', 'cap.farming': '농사', 'cap.found_settlement': '정착지 건설', 'cap.hostile_habitats': '극한 환경 거주', 'cap.interplanetary_trade': '행성 간 무역', 'cap.interstellar_travel': '항성 간 여행', 'cap.megastructures': '거대 구조물', 'cap.multiverse_access': '다중 우주 접근', 'cap.multiverse_detection': '다중 우주 탐지', 'cap.orbital_construction': '궤도 건설', 'cap.policies': '정책', 'cap.power_grid': '전력망', 'cap.ranching': '목축', 'cap.reality_fields': '현실장', 'cap.recycling': '재활용', 'cap.restoration': '환경 복원', 'cap.robot_workers': '로봇 일꾼', 'cap.signal_detection': '신호 탐지', 'cap.space_launch': '우주 발사', 'cap.space_stations': '우주 정거장', 'cap.stargazing': '천체 관측', 'cap.survey': '지질 탐사', 'cap.terraforming': '테라포밍', 'cap.treaties': '조약', 'cap.universe_creation': '우주 창조',
  // ── settlement ──
  'panel.settler': '정착민', 'panel.village': '정착지',
  'msg.settlerArrived': '{name}이(가) 정착하러 왔습니다!', 'msg.settlerMovedIn': '{name}이(가) 빈 집으로 이사했습니다.', 'msg.settlerLeft': '{name}이(가) 너무 불행해서 마을을 떠났습니다.', 'msg.settlerDied': '{name}이(가) 죽었습니다.',
  'msg.settlerHungry': '{name}이(가) 굶주리고 있습니다 — 집 근처 상자에 음식을 넣어 주세요.', 'msg.settlerNoChest': '{name}의 짐이 가득 찼습니다 — 집 근처에 상자를 놓아 주세요.',
  'msg.becameFriends': '{name}와(과) {other}이(가) 친구가 되었습니다.', 'msg.becameRivals': '{name}와(과) {other}이(가) 앙숙이 되었습니다.', 'msg.brawl': '{name}와(과) {other}이(가) 주먹다짐을 벌입니다! 말을 걸어 말리세요.', 'msg.brawlStopped': '{name}의 주먹다짐을 말렸습니다.', 'msg.settlerAttacked': '{name}이(가) 공격받고 있습니다!', 'msg.settlerNoPath': '{name}이(가) 집으로 들어갈 길을 찾지 못해 밖에서 잡니다 — 문까지 이어지는 길(계단·발판·사다리)을 만들어 주세요.', 'msg.houseBroken': '{name}의 집이 망가졌습니다: {reason}', 'msg.houseLost': '{name}이(가) 집을 잃었습니다.',
  'msg.houseOk': '살 수 있는 집입니다 (안락함 {comfort}). 비어 있으면 정착민이 찾아옵니다.', 'msg.houseBad': '아직 집이 아닙니다: {reason}',
  'msg.merchantArrived': '떠돌이 상인 {name}이(가) 마을에 왔습니다. 오른쪽 클릭으로 거래하세요.', 'msg.merchantLeft': '상인 {name}이(가) 짐을 싸서 떠났습니다.', 'msg.giftThanks': '{name}: "{item}, 고마워요!"',
  'talk.hurt': '{name}: "아까 괴물한테 물렸어요… 아직도 욱신거려요."', 'talk.hungry': '{name}: "배가 너무 고파요. 상자에 먹을 것 좀 넣어 주실래요?"', 'talk.homeless': '{name}: "제대로 된 집이 있으면 좋겠어요. 문, 불빛, 가구가 있는 방이요."',
  'talk.tired': '{name}: "하암… 오늘은 일찍 자야겠어요."', 'talk.unhappy': '{name}: "솔직히 요즘 많이 힘들어요. 이대로면 떠날지도 몰라요."', 'talk.happy': '{name}: "여기 오길 정말 잘했어요!"', 'talk.content': '{name}: "그럭저럭 지낼 만해요. 고마워요."',
  'talk.job.farmer': '{name}: "밀이 잘 익어 가요. 다 익으면 거둬서 상자에 넣어 둘게요."', 'talk.job.hauler': '{name}: "땅에 굴러다니는 건 제가 다 주워서 상자에 넣을게요."', 'talk.job.guard': '{name}: "밤에도 제가 지킬게요. 괴물은 얼씬도 못 해요."',
  'mood.sick': '열병을 앓는 중', 'thought.festival': '마을 축제가 즐거웠다', 'thought.raid_repelled': '습격을 함께 물리쳤다', 'thought.raid_lost': '습격에 마을이 짓밟혔다', 'thought.fell_sick': '몸이 아프다', 'thought.cured': '약을 받고 나았다', 'thought.goal_done': '목표를 이뤘다: {goal}', 'msg.goalDone': '{name}이(가) 목표를 이뤘습니다: {goal}', 'hist.goal': '{name}이(가) 오랜 목표를 이뤘다 — {goal}', 'settler.goal': '목표', 'settler.noGoal': '아직 마음에 둔 목표가 없습니다', 'settler.goalsDone': '이룬 목표 {n}개', 'task.party': '축제를 즐기는 중',
  'talk.sick': '{name}: "콜록… 열이 나요. 약초차나 구급상자가 있으면 좋겠어요."', 'talk.visitor': '{name}: "지나가는 길에 들렀어요. 마을이 마음에 들면 눌러앉을지도 몰라요."',
  'msg.raidWarning': '멀리서 울음소리가 들립니다… 해가 지면 {side}에서 무언가 마을을 습격할 것 같습니다! 경비는 그쪽으로 모이고, 나머지는 집으로 피합니다.', 'msg.raidStarted': '습격! {name} {count}마리가 마을로 몰려옵니다!', 'msg.raidRepelled': '습격을 물리쳤습니다! ({name} {kills}마리 처치)', 'msg.raidOver': '{name} 무리가 물러갔습니다.',
  'msg.visitorArrived': '나그네 {name}이(가) 마을에 들렀습니다.', 'msg.visitorStays': '{name}이(가) 마을이 마음에 들어 빈 집에 정착하기로 했습니다!', 'msg.visitorGift': '{name}이(가) 고맙다며 선물을 남기고 떠났습니다.', 'msg.visitorLeft': '나그네 {name}이(가) 떠났습니다.',
  'msg.festivalStarted': '마을 축제가 시작됐습니다! 이주민들이 마을 한가운데로 모입니다.', 'msg.festivalEnded': '축제가 끝났습니다. {count}명이 즐거운 시간을 보냈습니다.', 'msg.settlerSick': '{name}이(가) 열병에 걸렸습니다. 약초차나 구급상자를 선물하면 낫습니다.', 'msg.sickSpread': '{other}의 열병이 {name}에게 옮았습니다.', 'msg.cured': '{name}이(가) 약을 먹고 나았습니다!', 'msg.recovered': '{name}이(가) 열병에서 회복했습니다.',
  'hist.raid': '{name} 무리가 마을을 습격했다', 'hist.raidRepelled': '{name} 무리의 습격을 물리쳤다', 'hist.visitor': '나그네 {name}이(가) 마을에 들렀다', 'hist.visitorStays': '나그네 {name}이(가) 마을에 눌러앉았다', 'hist.festival': '마을 축제가 열렸다 ({count}명 참가)', 'hist.sickness': '{name}이(가) 열병에 걸렸다',
  'settler.sick': '열병 — 약 {h}시간 뒤 회복 (약초차·구급상자로 치료)', 'settler.visitor': '나그네 · {when}에 떠날 예정', 'settler.visitorNote': '나그네에게는 일을 맡길 수 없습니다. 빈 집이 있고 마을 분위기가 좋으면 눌러앉을 수도 있습니다.', 'settler.visiting': '머무는 중', 'panel.visitor': '나그네',
  'village.events': '마을 사건', 'village.raidSoon': '해 질 녘에 습격이 올 것 같습니다!', 'village.raidOn': '습격 중: {name} {n}/{m}마리 남음', 'village.festivalOn': '축제 중 (약 {s}초 남음)', 'village.visitorHere': '나그네 {name}이(가) 머물고 있습니다', 'village.sick': '열병: {names}', 'village.quiet': '조용한 나날입니다.',
  'work.farm': '농사', 'work.haul': '운반', 'work.guard': '경비', 'work.farm.d': '익은 작물을 거두고 다시 심어 상자에 넣습니다.', 'work.haul.d': '바닥에 떨어진 물건을 주워 상자에 넣습니다.', 'work.guard.d': '집 근처를 순찰하며 괴물과 싸웁니다. 순찰은 늘 할 일이 있으므로 그보다 낮은 순위의 일은 하지 않습니다.',
  'village.priorities': '작업 우선순위', 'village.prioHint': '1이 가장 먼저, 3이 마지막, – 는 하지 않음. 클릭하면 1→2→3→–, 오른쪽 클릭은 반대로 바뀝니다. 할 일이 없으면 다음 순위의 일을 합니다.', 'village.prioJob': '주된 일', 'village.prioCell': '{name} — {work} (숙련 {skill})', 'err.bad_work': '그런 작업은 없습니다.', 'err.bad_priority': '우선순위는 0~3입니다.',
  'msg.doorBroken': '{object}이(가) 부서졌습니다! ({x}, {y})',
  'side.east': '동쪽', 'side.west': '서쪽',
  'work.build': '건설', 'work.build.d': '건설 계획을 따라 창고의 재료로 블록과 물체를 짓습니다.', 'job.builder': '건축가', 'job.builder.d': '건설 계획을 따라 창고의 재료를 가져와 블록과 물체를 짓습니다.', 'npcskill.building': '건설',
  'task.fetch': '창고에 가는 중', 'task.build': '짓는 중',
  'hud.planMode': '건설 계획 모드 (B) — 블록·물체를 들고 클릭하면 계획을 놓고, 오른쪽 클릭으로 지웁니다', 'err.plan_unsupported': '이 물건은 계획으로 놓을 수 없습니다.', 'err.too_many_plans': '계획이 너무 많습니다.', 'err.no_plan': '여기에는 계획이 없습니다.', 'err.no_material': '재료가 없습니다.',
  'village.plans': '건설 계획', 'village.planCount': '계획 {n}개', 'village.builders': '건축가 {n}명', 'village.noBuilder': '지을 사람이 없습니다. 우선순위 표에서 누군가에게 건설을 맡기세요.', 'village.planMissing': '창고에 재료가 없음: {list}', 'village.planWaiting': '받칠 곳이나 자리를 기다리는 계획 {n}개 (아래부터 차례로 지어짐)', 'village.planHint': 'B 키로 계획 모드를 켜고 블록·벽·물체를 들고 클릭하면 계획이 놓입니다. 건축가가 창고에서 재료를 가져와 짓습니다.', 'village.planClear': '내 계획 모두 지우기',
  'help.plan': '건설 계획: B 키로 계획 모드를 켜면 블록·뒷벽·물체를 들고 클릭(끌기)한 자리에 계획이 놓입니다. 재료는 들지 않고, 건설을 맡은 이주민이 마을 창고나 집 근처 상자에서 재료를 가져와 아래부터 짓습니다. 오른쪽 클릭으로 계획을 지웁니다.',
  'tool.farm': '농기구', 'tool.farm.d': '괭이나 낫이 있으면 수확이 빨라집니다. 창고에 두면 농사를 맡은 이주민이 가져갑니다.', 'tool.guard': '무기', 'tool.guard.d': '근접 무기가 있으면 경비가 더 세게 싸웁니다. 창고에 두면 경비가 가져갑니다.', 'tool.build': '망치', 'tool.build.d': '망치가 있으면 건설이 빨라집니다. 창고에 두면 건축가가 가져갑니다.',
  'settler.tools': '도구', 'settler.noTool': '없음 (창고에 두면 가져감)',
  'msg.settlerToolBroke': '{name}의 {item}이(가) 닳아서 부서졌습니다.', 'msg.foodLow': '마을 식량이 바닥나 갑니다: 음식 {meals}개, 약 {days}일치. 창고나 집 근처 상자에 음식을 넣어 주세요.',
  'village.stores': '창고', 'village.storehouses': '마을 창고 {n}개 — 이주민이 음식과 도구를 먼저 여기서 꺼내고 여기에 넣습니다', 'village.noStorehouse': '마을 창고가 없습니다 (집 근처 상자를 씀). 작업대에서 만들 수 있습니다.', 'village.food': '식량', 'village.foodDays': '{n}개 · 약 {d}일치', 'village.foodNone': '없음', 'village.toolCount': '창고 {s} · 사용 중 {h}', 'task.shelter': '집에 피해 있는 중', 'village.raidDefense': '{side} 경비 {g}명 · 대피 {s}명',
  'hist.friends': '{name}와(과) {other}이(가) 친구가 되었다', 'hist.rivals': '{name}와(과) {other}이(가) 앙숙이 되었다', 'hist.brawl': '{name}와(과) {other}이(가) 주먹다짐을 했다', 'hist.settlerArrived': '{name}이(가) 마을에 정착했다', 'hist.settlerLeft': '{name}이(가) 마을을 떠났다', 'hist.settlerDied': '{name}이(가) 죽었다', 'hist.merchantVisit': '떠돌이 상인 {name}이(가) 다녀갔다',
  'err.no_npc': '그 사람이 없습니다.', 'err.not_settler': '정착민이 아닙니다.', 'err.npc_leaving': '떠나는 중입니다.', 'err.npc_full': '더 들 수 없습니다.', 'err.bad_job': '그런 일은 없습니다.', 'err.bad_slot': '잘못된 칸입니다.', 'err.empty_slot': '빈 칸입니다.', 'err.bad_item': '알 수 없는 물건입니다.',
  'house.reason.not_enclosed': '방이 닫혀 있지 않습니다 (벽·지붕·바닥의 틈)', 'house.reason.too_small': '방이 너무 작습니다 (최소 20칸)', 'house.reason.missing_wall': '뒷벽이 빠진 칸이 있습니다', 'house.reason.two_beds': '한 방에 침대가 둘 이상입니다',
  'house.reason.no_door': '문이 없습니다', 'house.reason.no_light': '조명이 없습니다', 'house.reason.no_furniture': '의자나 탁자 같은 가구가 없습니다', 'house.reason.no_bed': '침대가 아닙니다',
  'mood.happy': '행복', 'mood.content': '만족', 'mood.okay': '보통', 'mood.unhappy': '불만', 'mood.miserable': '비참',
  'mood.friends': '마을의 친구 {n}명', 'mood.rivals': '마을의 앙숙 {n}명', 'mood.trait': '성격: {trait}', 'mood.starving': '굶주림', 'mood.hungry': '배고픔', 'mood.tired': '피곤함', 'mood.lonely': '외로움', 'mood.homeless': '집이 없음', 'mood.comfort': '집의 안락함',
  'thought.ate_meal': '식사를 했다', 'thought.fine_meal': '든든한 식사를 했다', 'thought.ate_raw': '날것을 먹었다', 'thought.slept_in_bed': '내 침대에서 푹 잤다', 'thought.slept_outside': '밖에서 잤다', 'thought.new_home': '새 집이 생겼다',
  'thought.chatted_friend': '친구와 즐겁게 이야기했다', 'thought.argued': '말다툼을 했다', 'thought.brawled': '주먹다짐을 했다', 'thought.settler_died': '이웃이 죽었다', 'thought.house_lost': '집을 잃었다', 'thought.talked': '대화를 나눴다', 'thought.chatted': '이웃과 수다를 떨었다', 'thought.gift': '선물을 받았다', 'thought.attacked': '공격을 당했다', 'thought.saw_monster': '괴물을 봤다',
  'thought.defended': '마을을 지켜 냈다', 'thought.friend_died': '친구가 죽었다', 'thought.friend_left': '친구가 떠났다', 'thought.good_work': '일을 잘 해냈다', 'thought.hungry_no_food': '먹을 것이 없다',
  'need.hunger': '배부름', 'need.rest': '휴식', 'need.social': '사교',
  'job.idle': '자유', 'job.farmer': '농부', 'job.hauler': '운반꾼', 'job.guard': '경비',
  'job.idle.d': '마을을 돌아다니며 쉽니다.', 'job.farmer.d': '집 근처의 익은 작물을 거두고 다시 심은 뒤, 수확물을 상자에 넣습니다.', 'job.hauler.d': '집 근처에 떨어진 물건을 주워 상자에 넣습니다.', 'job.guard.d': '집 주변을 순찰하고 괴물과 싸웁니다.',
  'npcskill.farming': '농사', 'npcskill.hauling': '운반', 'npcskill.combat': '전투',
  'task.wander': '돌아다니는 중', 'task.go_home': '집으로 가는 중', 'task.sleep': '자는 중', 'task.eat': '밥 먹으러 가는 중', 'task.harvest': '수확하는 중', 'task.pick': '물건 줍는 중', 'task.deliver': '상자에 넣는 중',
  'task.brawl': '주먹다짐 중', 'task.guard': '경비 중', 'task.flee': '도망치는 중', 'task.leave': '떠나는 중', 'task.visit': '마을로 오는 중', 'task.chat': '이야기하는 중',
  'settler.traits': '성격', 'settler.mood': '기분 {n} · {label}', 'settler.thoughts': '기분에 영향을 주는 것', 'settler.needs': '필요', 'settler.job': '일거리', 'settler.skills': '기술', 'settler.home': '집',
  'settler.relations': '관계', 'settler.noRelations': '아직 다른 이주민이 없습니다.', 'rel.friend': '친구', 'rel.rival': '앙숙', 'rel.neutral': '아는 사이', 'settler.homeOk': '안락함 {n}', 'settler.homeless': '집이 없습니다 — 빈 집을 지어 주세요.', 'settler.homeBad': '집에 문제가 있습니다: {reason}', 'settler.opinion': '나에 대한 호감 {n}', 'settler.hp': '체력 {n}/{m}',
  'settler.doing': '지금: {task}', 'settler.carrying': '들고 있는 것', 'settler.nothing': '없음', 'settler.stats': '수확 {h} · 운반 {c} · 건설 {b} · 처치 {k} · 식사 {m}', 'settler.talk': '대화하기', 'settler.gift': '선택한 물건 주기',
  'settler.giftHint': '단축칸에서 고른 물건 1개를 줍니다. 배고프면 음식은 바로 먹습니다.', 'settler.leaving': '이 마을을 떠날 생각을 하고 있습니다…', 'settler.arrived': '{d}일째에 왔습니다',
  'village.settlers': '정착민 {n}명', 'village.houses': '집', 'village.house': '침대 ({x}, {y})', 'village.vacant': '빈 집', 'village.owner': '{name}의 집', 'village.none': '아직 정착민이 없습니다.',
  'village.noHouses': '아직 집이 없습니다. 닫힌 방(20칸 이상, 뒷벽 포함)에 침대·문·조명·가구를 두면 집이 되고, 비어 있으면 정착민이 찾아옵니다. 침대를 오른쪽 클릭하면 판정을 볼 수 있습니다.',
  'village.incoming': '누군가 마을로 오고 있습니다…', 'village.merchant': '떠돌이 상인', 'village.merchantHere': '상인 {name}이(가) 와 있습니다', 'village.merchantNext': '다음 상인 방문: {d}일째', 'village.news': '마을 소식', 'village.noNews': '아직 소식이 없습니다.', 'village.day': '{d}일째',
};

const en: Dict = {
  'game.title': 'FIRST TO THE END', 'game.subtitle': 'First to the end — a 2D pixel sandbox',
  'title.continue': 'Continue', 'title.new': 'New World', 'title.load': 'Load World', 'title.settings': 'Settings', 'title.help': 'Controls', 'title.credits': 'About',
  'title.version': 'Version {v} · save format v{s}', 'title.noSaves': 'No saved worlds yet. Create a new one!', 'title.loading': 'Loading world…', 'title.generating': 'Generating world…',
  'title.back': 'Back', 'title.next': 'Next', 'title.create': 'Create World', 'title.start': 'Start Adventure',
  'world.name': 'World name', 'world.seed': 'Seed', 'world.seedHint': 'The same seed always makes the same world', 'world.random': 'Random', 'world.size': 'World size',
  'world.size.small': 'Small (4096)', 'world.size.medium': 'Medium (8192)', 'world.size.large': 'Large (16384)', 'world.size.huge': 'Huge (32768)',
  'world.preset': 'Difficulty preset', 'preset.relaxed': 'Relaxed', 'preset.standard': 'Standard', 'preset.hardcore': 'Hardcore', 'preset.peaceful': 'Peaceful', 'preset.creative': 'Creative',
  'preset.relaxed.d': 'Gentle survival pressure and fewer enemies.', 'preset.standard.d': 'A balanced survival experience.', 'preset.hardcore.d': 'Harsh hunger, cold and enemies; you drop equipment on death.',
  'preset.peaceful.d': 'No hostile creatures.', 'preset.creative.d': 'Unlimited resources, flight, instant mining.',
  'world.advanced': 'Advanced settings', 'world.hunger': 'Hunger rate', 'world.thirst': 'Thirst rate', 'world.temperature': 'Temperature effects', 'world.enemies': 'Hostile creatures', 'world.enemyDensity': 'Creature density', 'world.aggression': 'Aggression', 'world.timeScale': 'Time speed',
  'char.title': 'Create Character', 'char.name': 'Name', 'char.background': 'Background', 'char.appearance': 'Appearance', 'char.skin': 'Skin', 'char.hair': 'Hair color', 'char.outfit': 'Outfit', 'char.hairStyle': 'Hair style', 'char.body': 'Build', 'char.randomize': 'Randomize look',
  'char.startItems': 'Starting items', 'char.attrs': 'Attribute bonuses',
  'hair.0': 'Short', 'hair.1': 'Long', 'hair.2': 'Spiky', 'hair.3': 'Buzzed', 'hair.4': 'Ponytail', 'body.0': 'Average', 'body.1': 'Sturdy',
  'load.title': 'Load World', 'load.play': 'Play', 'load.delete': 'Delete', 'load.export': 'Export', 'load.import': 'Import from file', 'load.confirmDelete': 'Permanently delete "{name}"? This cannot be undone.',
  'load.damaged': 'Damaged: {err} — export it to keep the original data.', 'load.day': 'Day {d}', 'load.saved': 'Saved {t}', 'load.size': '{kb} KB', 'load.imported': 'World imported.', 'load.importFailed': 'Import failed: {err}',
  'load.failed': 'Could not load: {err}', 'load.recovered': 'The save was damaged; restored the previous save.',
  'hud.health': 'Health', 'hud.stamina': 'Stamina', 'hud.hunger': 'Food', 'hud.thirst': 'Water', 'hud.temp': 'Body temp', 'hud.oxygen': 'Oxygen', 'hud.fatigue': 'Fatigue',
  'hud.day': 'Day {d} {time}', 'hud.depth': '{zone} · depth {d}m', 'hud.surfaceAlt': '{zone} · altitude {d}m', 'hud.dead': 'You died', 'hud.respawn': 'Respawn (R)', 'hud.respawnIn': 'Respawn in {s}s',
  'hud.saved': 'Saved', 'hud.saving': 'Saving…', 'hud.saveFailed': 'Save failed: {err}', 'hud.creative': 'Creative mode',
  'zone.sky': 'Sky', 'zone.surface': 'Surface', 'zone.underground': 'Underground', 'zone.cavern': 'Caverns', 'zone.abyss': 'Abyss',
  'season.0': 'Spring', 'season.1': 'Summer', 'season.2': 'Autumn', 'season.3': 'Winter',
  'weather.clear': 'Clear', 'weather.cloudy': 'Cloudy', 'weather.rain': 'Rain', 'weather.storm': 'Storm', 'weather.snow': 'Snow', 'weather.blizzard': 'Blizzard', 'weather.fog': 'Fog', 'weather.heatwave': 'Heatwave', 'weather.sandstorm': 'Sandstorm',
  'panel.inventory': 'Inventory', 'panel.crafting': 'Crafting', 'panel.character': 'Character', 'panel.research': 'Research', 'panel.map': 'Map', 'panel.container': 'Storage', 'panel.settings': 'Settings', 'panel.help': 'Controls', 'panel.pause': 'Paused', 'panel.world': 'World', 'panel.history': 'Chronicle', 'panel.trade': 'Trade',
  'machine.noGrid': 'Not on a power grid — touch a generator or stand near a power pole.', 'machine.grid': 'Grid: supply {supply} W / demand {demand} W ({p}%)', 'machine.gridIdle': 'Grid idle ({n} devices)', 'machine.output': 'Output {n} W / max {max} W', 'machine.sunny': 'In sunlight', 'machine.noSun': 'No sunlight (night, roofed or cloudy)', 'machine.fuel': 'Burning {item} — about {s} s left at full output', 'machine.noFuel': 'No fuel — put fuel in its slots or a touching chest.', 'machine.fuelHint': 'Each unit of fuel energy makes {kj} kJ of electricity. Fuel is only burned while power is needed.', 'machine.draw': 'Draws {n} W', 'machine.recipe': 'Recipe', 'machine.pick': '— choose a recipe —', 'machine.crafterHint': 'Takes inputs from its own slots or a touching chest and puts results into a touching chest (or its own slots).',
  'machine.status.idle': 'Idle', 'machine.status.working': 'Working', 'machine.status.no_inputs': 'Missing inputs', 'machine.status.output_full': 'Output is full', 'machine.status.no_power': 'Not enough power', 'msg.recipeSet': 'Recipe set: {recipe}',
  'panel.machine': 'Machine', 'machine.store': ' · stored {kj}/{max} kJ', 'machine.battery': 'Charge {p}% ({kj}/{max} kJ)', 'machine.charging': 'Charging {n} W', 'machine.discharging': 'Discharging {n} W — generators fall short, using stored power', 'machine.batteryIdle': 'Idle — charges from spare power', 'machine.batteryHint': 'Charges and discharges at up to {n} W. Put it on the same grid as a generator or solar panel.',
  'machine.dir': 'Direction', 'machine.dirRight': '→ moves right', 'machine.dirLeft': '← moves left', 'machine.flip': 'Reverse', 'machine.filter': 'Filter', 'machine.filterAny': '— any item —', 'machine.inserterHint': 'Takes items one at a time from the chest (or a machine\'s products) behind it and puts them on the belt, chest or machine in front. Belts deliver into the chest or machine at their end.',
  'machine.status.no_source': 'No chest behind it', 'machine.status.no_target': 'No belt or chest in front', 'machine.status.empty': 'Nothing to move', 'machine.status.blocked': 'Waiting — the way ahead is blocked',
  'trade.buy': 'Buy', 'trade.sell': 'Sell', 'trade.buyN': 'Buy {n}', 'trade.sellN': 'Sell {n}', 'trade.sellAll': 'Sell all', 'trade.price': '{n} each', 'trade.total': 'Total {n} credits', 'trade.stock': 'Stock {n}', 'trade.have': 'You have {n}', 'trade.till': 'Merchant funds {n} credits', 'trade.tax': 'Tax {p}%', 'trade.search': 'Search goods…', 'trade.nothingToBuy': 'Nothing for sale right now.', 'trade.nothingToSell': 'You have nothing they buy.',
  'trade.hint': 'Buying many raises the price; selling many lowers it. Caravans restock goods and funds every day. Worn tools fetch less.',
  'inv.equipment': 'Equipment', 'inv.hotbar': 'Hotbar', 'inv.backpack': 'Backpack', 'inv.sort': 'Sort', 'inv.trash': 'Discard', 'inv.use': 'Use', 'inv.equip': 'Equip', 'inv.unequip': 'Unequip', 'inv.drop': 'Drop', 'inv.split': 'Split half',
  'inv.weight': 'Weight {w} / {max}', 'inv.wallet': '{n} credits', 'inv.empty': 'Empty', 'inv.hint': 'Click: pick/place · Right-click: half · Shift+click: quick move · Double-click: use/equip',
  'item.durability': 'Durability {n}/{max}', 'item.quality': 'Quality ×{n}', 'item.weight': 'Weight {n}', 'item.value': 'Value {n}', 'item.fresh': 'Freshness {n}%', 'item.damage': 'Damage {n}', 'item.armor': 'Armor {n}',
  'item.tool': '{tool} tier {tier} · power {power}', 'item.places': 'Placeable', 'item.food': 'Consume: {effects}', 'item.fuel': 'Fuel {n}', 'item.stack': 'Stacks to {n}',
  'tool.pickaxe': 'Pickaxe', 'tool.axe': 'Axe', 'tool.hammer': 'Hammer', 'tool.shovel': 'Shovel', 'tool.sickle': 'Sickle', 'tool.drill': 'Drill', 'tool.knife': 'Knife', 'tool.scanner': 'Scanner', 'tool.hoe': 'Hoe',
  'hud.growth': '{name} · {pct}% grown', 'hud.bossPhase': 'phase {n}/{max}', 'hud.ripe': '{name} · ready to harvest', 'hud.farmland': 'farmland', 'hud.watered': 'watered', 'hud.dry': 'dry',
  'slot.head': 'Head', 'slot.body': 'Body', 'slot.legs': 'Legs', 'slot.feet': 'Feet', 'slot.hands': 'Hands', 'slot.offhand': 'Offhand', 'slot.back': 'Back', 'slot.accessory': 'Accessory', 'slot.mainhand': 'Main hand',
  'craft.search': 'Search recipes…', 'craft.all': 'All', 'craft.available': 'Craftable', 'craft.make': 'Craft', 'craft.makeN': '×{n}', 'craft.max': 'Max', 'craft.station': 'Station: {s}', 'craft.hand': 'By hand',
  'craft.needStation': 'Must be near a {s}', 'craft.locked': 'Locked: {why}', 'craft.inputs': 'Ingredients', 'craft.outputs': 'Result', 'craft.time': '{s}s', 'craft.none': 'No recipes match.',
  'craft.nearby': 'Nearby stations: {list}', 'craft.noneNearby': 'No stations nearby (hand recipes only)',
  'cat.all': 'All', 'cat.material': 'Materials', 'cat.tool': 'Tools', 'cat.weapon': 'Weapons', 'cat.armor': 'Armor', 'cat.consumable': 'Consumables', 'cat.placeable': 'Placeables', 'cat.component': 'Components', 'cat.seed': 'Seeds', 'cat.ammo': 'Ammo', 'cat.fuel': 'Fuel',
  'research.points': 'Research points: {n}', 'research.active': 'Researching: {tech} ({p}%)', 'research.none': 'No active research', 'research.start': 'Research', 'research.cost': '{n} pts', 'research.done': 'Done', 'research.locked': 'Requires: {list}', 'research.era': 'Era {n}',
  'research.hint': 'Research goes faster near a research desk. Discovering ores, relics and creatures grants points.', 'research.unlocks': 'Unlocks: {list}',
  'char.level': 'Level {n}', 'char.xp': 'XP {xp} / {next}', 'char.attributes': 'Attributes', 'char.unspent': 'Unspent points {n}', 'char.skills': 'Skills', 'char.skillPoints': 'Skill points {n}', 'char.learn': 'Learn', 'char.stats': 'Stats', 'char.effects': 'Effects', 'char.deaths': 'Deaths {n}',
  'map.legend': 'Explored terrain · drag to pan · wheel to zoom', 'map.you': 'You', 'map.spawn': 'Spawn', 'map.bed': 'Bed',
  'container.take': 'Take all', 'container.put': 'Deposit all', 'container.yours': 'Your items',
  'pause.resume': 'Resume', 'pause.save': 'Save', 'pause.settings': 'Settings', 'pause.help': 'Controls', 'pause.quit': 'Save & quit to title', 'pause.mode': 'Toggle mode (creative/survival)', 'pause.world': 'World info',
  'settings.language': 'Language', 'settings.zoom': 'Zoom', 'settings.volume': 'Sound volume', 'settings.autosave': 'Autosave interval', 'settings.autosaveOff': 'Off', 'settings.minutes': '{n} min',
  'settings.particles': 'Particles', 'settings.weatherFx': 'Weather effects', 'settings.screenShake': 'Screen shake', 'settings.lighting': 'Lighting', 'settings.showFps': 'Show FPS', 'settings.uiScale': 'UI scale',
  'settings.smoothLight': 'Smooth lighting',
  'help.move': 'A/D or ←/→: move · Shift: run · Space: jump · W/S: climb ladders · S: drop through platforms', 'help.use': 'Left mouse: mine / place / attack · Right mouse: interact (doors, chests, beds, harvest, drink, talk to settlers, trade with merchants)',
  'help.items': '1–0 / wheel: select hotbar · Q: drop held item · E or I: inventory · C: crafting · K: character · T: research · M: map · N: settlement',
  'help.system': 'Esc: menu/close · F5: quick save · +/−: zoom · F3: diagnostics · R: respawn (when dead)',
  'help.tips': 'Tips: chop trees with your axe for logs (hand recipe: log workbench), then craft planks, tools and furniture near the workbench. Dangerous creatures roam at night — prepare torches and a shelter. A bed sets your respawn point. Till soil into farmland with a hoe before planting seeds and crops grow faster (faster still with rain or water nearby). Sell spare goods and buy supplies at the trader camp marked on the map (M). Better ores and greater danger lie deeper.',
  'diag.fps': 'FPS {n}', 'diag.sim': 'Sim {ms}ms', 'diag.chunks': 'Chunks {n} (generated {g})', 'diag.worldgen.ready': 'Worldgen: worker {w} · main {m} · requested {q} · waiting {p} · {ms}ms/chunk', 'diag.worldgen.starting': 'Worldgen: worker starting · main {m}', 'diag.worldgen.off': 'Worldgen: main thread {m}', 'diag.worldgen.failed': 'Worldgen: worker off · main {m}', 'diag.light': 'Light {ms}ms', 'diag.entities': 'Creatures {c} · drops {d} · objects {o}', 'diag.pos': 'Pos {x}, {y} · {biome}',
  'msg.welcome': 'Welcome, {name}. Be the first to reach the end.', 'msg.died': 'You died ({cause}).', 'msg.bedLost': 'Your bed is gone; respawning at the world spawn.', 'msg.spawnSet': 'Respawn point set.',
  'msg.levelUp': 'Reached level {level}!', 'msg.achievement': 'Achievement: {id}', 'msg.techUnlocked': 'Research complete: {tech}', 'msg.discovery': 'Discovery: {key}', 'msg.itemBroken': 'Equipment broke: {item}', 'msg.itemBroke': 'Tool broke: {item}',
  'msg.terminal': 'You decoded the ancient terminal.', 'msg.coins': 'Found {amount} credits.', 'msg.attrGrowth': 'Attribute grew: {attr}', 'msg.bossAwakens': '{boss} awakens!', 'msg.bossPhase': '{boss} grows furious (phase {phase})', 'msg.bossDefeated': '{boss} was defeated!',
  'msg.modeChanged': 'Switched to {mode} mode.', 'msg.picked': '+{n} {item}',
  'cause.fall': 'fall', 'cause.lava': 'lava', 'cause.drown': 'drowning', 'cause.starvation': 'starvation', 'cause.dehydration': 'dehydration', 'cause.cold': 'hypothermia', 'cause.heat': 'heatstroke', 'cause.creature': 'creature attack', 'cause.effect': 'status effect', 'cause.condition': 'condition', 'cause.suffocation': 'suffocation',
  'mode.survival': 'Survival', 'mode.creative': 'Creative',
  'err.too_far': 'Too far away.', 'err.missing_items': 'Missing ingredients.', 'err.blocked': 'The space is blocked.', 'err.blocked_body': 'Someone is standing there.', 'err.unsupported': 'Nothing to support it.', 'err.no_attachment': 'Nothing to attach to.',
  'err.occupied': 'Something is already there.', 'err.bad_ground': 'Cannot plant on this ground.', 'err.out_of_bounds': 'Outside the world.', 'err.lava': 'Cannot place on lava.', 'err.inventory_full': 'Inventory full.', 'err.too_heavy': 'Too heavy.',
  'err.need_tier': 'A better tool is required.', 'err.need_tool': 'The right tool is required.', 'err.unbreakable': 'Unbreakable.', 'err.need_station': 'A crafting station is required.', 'err.need_tech': 'Research required.', 'err.need_skill': 'Skill required.', 'err.need_level': 'Level too low.',
  'err.undiscovered': 'Recipe not discovered yet.', 'err.industrial_only': 'Machines only.', 'err.unknown_recipe': 'Unknown recipe.', 'err.dead': 'You are dead.', 'err.not_dead': 'You are alive.',
  'err.not_owner': 'Owned by someone else.', 'err.not_ripe': 'Not ripe yet.', 'err.no_water': 'No water here.', 'err.salt_water': 'Salt water is undrinkable.', 'err.not_thirsty': 'Not thirsty.', 'err.not_tired': 'Not tired.',
  'err.not_consumable': 'Cannot be used.', 'err.not_equippable': 'Cannot be equipped.', 'err.requirement_not_met': 'Requirements not met.', 'err.no_ammo': 'Out of ammo: {item}', 'err.empty_slot': 'Empty slot.', 'err.no_container': 'No container.',
  'err.insufficient_funds': 'Not enough money.', 'err.wrong_depth': 'Cannot be used here — go deeper.', 'err.boss_present': 'The guardian is already awake.', 'err.no_room': 'There is no room for it to appear.', 'err.no_object': 'Nothing there.', 'err.wrong_machine': 'This machine cannot make that.', 'err.not_a_machine': 'Not a machine.', 'err.cannot_rotate': 'That cannot be turned.', 'err.unknown_item': 'Unknown item.', 'err.out_of_stock': 'Not enough stock.', 'err.market_cannot_afford': 'The merchant cannot afford it.', 'err.not_traded': 'They do not trade this.', 'err.market_closed': 'The trading post is gone.', 'err.no_market': 'No market here.', 'err.bad_count': 'Invalid amount.', 'err.no_points': 'No points.', 'err.not_enough_points': 'Not enough points.', 'err.missing_prerequisite': 'Prerequisite missing.', 'err.already_active': 'Already in progress.', 'err.already_unlocked': 'Already unlocked.',
  'err.not_permitted': 'Not permitted.', 'err.nothing': 'Nothing there.', 'err.level_too_low': 'Level too low.', 'err.attribute_max': 'Attribute at maximum.', 'err.incompatible_slot': 'Does not fit that slot.', 'err.not_accepted': 'Not accepted here.',
  'err.generic': 'Cannot do that ({code}).',
  'common.close': 'Close', 'common.yes': 'Yes', 'common.no': 'No', 'common.ok': 'OK', 'common.cancel': 'Cancel', 'common.on': 'On', 'common.off': 'Off', 'common.none': 'None',
  'about.p1': 'FIRST TO THE END is a 2D pixel sandbox that ties exploration, survival, crafting and research together. Worlds are generated deterministically from a seed, and every action goes through simulation commands.',
  'about.p2': 'Working now: terrain generation, mining, building with structural support, water and lava, survival, creatures and combat, farming and weather, crafting and research, saving and loading. Automation, settlements, space and multiplayer are in development (see docs/ROADMAP.md).',
  'about.p3': 'All graphics are procedural pixel art generated in code — development assets, not final art. Sound effects are synthesized with WebAudio.',
  'char.achievements': 'Achievements', 'char.allocate': 'Extra attribute points ({n} left)', 'char.defaultName': 'Pioneer',
  'container.hint': 'Click your slot: store · click a container slot: take · Shift+click: half', 'craft.water': 'Water',
  'diag.render': 'Render chunks {n} · redrawn {r} ({ms}ms)', 'diag.tick': 'Tick {n}',
  'effkind.buff': 'Buff', 'effkind.debuff': 'Debuff', 'effkind.injury': 'Injury', 'effkind.environment': 'Environment', 'effkind.technology': 'Technology',
  'err.crash': 'An error occurred: {msg}', 'err.invalid_name': 'Names are 1–24 characters and cannot contain < > { }.',
  'inv.dropHint': 'Drag an item here, or pick a slot and click here, to drop it on the ground', 'item.cure': 'Cures ailments', 'item.summons': 'Use: wakes {boss}', 'item.summonWhere': 'Usable in: {zones}',
  'map.center': 'Center on me', 'map.loading': 'Loading {n} areas',
  'research.needFacility': 'Requires facility: {s}', 'research.nothing': 'Nothing can be researched right now. Enable "show locked" to see prerequisites.', 'research.showDone': 'Show completed', 'research.showLocked': 'Show locked',
  'settings.auto': 'Auto', 'slot.accessory2': 'Accessory 2',
  'structure.cabin': 'Cabin', 'structure.dungeon': 'Dungeon', 'structure.geode': 'Geode', 'structure.meteor': 'Meteor crater', 'structure.mineshaft': 'Abandoned mine', 'structure.ruin': 'Ancient ruin', 'structure.sky_island': 'Sky island', 'structure.vault': 'Sealed vault', 'structure.trader_camp': 'Trader camp',
  'title.noStorage': 'Browser storage is unavailable; saving is disabled', 'world.defaultName': 'New World', 'world.sizeHint': 'Larger worlds have more to explore but bigger save files',
  'worldinfo.created': 'Created', 'worldinfo.creatures': 'Active creatures', 'worldinfo.day': 'Day', 'worldinfo.objects': 'Placed objects', 'worldinfo.structures': 'Structures found', 'worldinfo.version': 'Game version',
  'hud.lava': 'Lava', 'hud.water': 'Water',
  'help.build': 'Building: blocks must attach to the ground, another block or a wall. Blocks reaching too far without support collapse — raise pillars of sturdy stone or brick. Back walls make interiors and block light.',
  'skillcat.combat': 'Combat', 'skillcat.engineering': 'Engineering', 'skillcat.construction': 'Construction', 'skillcat.exploration': 'Exploration', 'skillcat.science': 'Science', 'skillcat.economics': 'Economics', 'skillcat.diplomacy': 'Diplomacy', 'skillcat.ecology': 'Ecology', 'skillcat.automation': 'Automation', 'skillcat.spaceflight': 'Spaceflight',
  'field.physics': 'Physics', 'field.chemistry': 'Chemistry', 'field.biology': 'Biology', 'field.materials': 'Materials', 'field.computing': 'Computing', 'field.robotics': 'Robotics', 'field.energy': 'Energy', 'field.construction': 'Construction', 'field.transportation': 'Transportation', 'field.medicine': 'Medicine', 'field.agriculture': 'Agriculture', 'field.astronomy': 'Astronomy', 'field.space': 'Space', 'field.civilization': 'Civilization', 'field.speculative': 'Speculative',
  'ach.first_harvest': 'First Harvest', 'ach.lumberjack': 'Lumberjack', 'ach.miner': 'Miner', 'ach.craftsman': 'Craftsman', 'ach.builder': 'Builder', 'ach.merchant_prince': 'Merchant Prince', 'ach.explorer': 'Explorer', 'ach.hunter': 'Hunter', 'ach.scientist': 'Scientist', 'ach.veteran': 'Veteran',
  'cap.advanced_logic': 'Advanced logic', 'cap.automation_networks': 'Automation networks', 'cap.contracts': 'Contracts', 'cap.ecosystem_survey': 'Ecosystem survey', 'cap.enterprises': 'Enterprises', 'cap.farming': 'Farming', 'cap.found_settlement': 'Found settlements', 'cap.hostile_habitats': 'Hostile habitats', 'cap.interplanetary_trade': 'Interplanetary trade', 'cap.interstellar_travel': 'Interstellar travel', 'cap.megastructures': 'Megastructures', 'cap.multiverse_access': 'Multiverse access', 'cap.multiverse_detection': 'Multiverse detection', 'cap.orbital_construction': 'Orbital construction', 'cap.policies': 'Policies', 'cap.power_grid': 'Power grid', 'cap.ranching': 'Ranching', 'cap.reality_fields': 'Reality fields', 'cap.recycling': 'Recycling', 'cap.restoration': 'Restoration', 'cap.robot_workers': 'Robot workers', 'cap.signal_detection': 'Signal detection', 'cap.space_launch': 'Space launch', 'cap.space_stations': 'Space stations', 'cap.stargazing': 'Stargazing', 'cap.survey': 'Geological survey', 'cap.terraforming': 'Terraforming', 'cap.treaties': 'Treaties', 'cap.universe_creation': 'Universe creation',
  // ── settlement ──
  'panel.settler': 'Settler', 'panel.village': 'Settlement',
  'msg.settlerArrived': '{name} has come to settle!', 'msg.settlerMovedIn': '{name} moved into a free house.', 'msg.settlerLeft': '{name} was too unhappy and left the village.', 'msg.settlerDied': '{name} has died.',
  'msg.settlerHungry': '{name} is starving — put food in a chest near their home.', 'msg.settlerNoChest': '{name} cannot carry more — place a chest near their home.',
  'msg.becameFriends': '{name} and {other} have become friends.', 'msg.becameRivals': '{name} and {other} have become rivals.', 'msg.brawl': '{name} and {other} are brawling! Talk to one of them to break it up.', 'msg.brawlStopped': "You broke up {name}'s fight.", 'msg.settlerAttacked': '{name} is under attack!', 'msg.settlerNoPath': '{name} cannot find a way into their house and sleeps outside — build a way to the door (steps, platforms or a ladder).', 'msg.houseBroken': "{name}'s house broke: {reason}", 'msg.houseLost': '{name} lost their home.',
  'msg.houseOk': 'This is a livable house (comfort {comfort}). If it stays empty, a settler will come.', 'msg.houseBad': 'Not a house yet: {reason}',
  'msg.merchantArrived': 'The wandering merchant {name} has come to the village. Right-click them to trade.', 'msg.merchantLeft': 'The merchant {name} packed up and left.', 'msg.giftThanks': '{name}: "{item}? Thank you!"',
  'talk.hurt': '{name}: "A monster bit me earlier… it still stings."', 'talk.hungry': '{name}: "I\'m so hungry. Could you put some food in a chest?"', 'talk.homeless': '{name}: "I wish I had a proper home. A room with a door, a light and some furniture."',
  'talk.tired': '{name}: "*yawn*… I need an early night."', 'talk.unhappy': '{name}: "Honestly, things are hard lately. I might leave if this goes on."', 'talk.happy': '{name}: "I\'m so glad I came here!"', 'talk.content': '{name}: "I\'m getting by. Thanks for asking."',
  'talk.job.farmer': '{name}: "The wheat is coming along. I\'ll bring it in and fill the chest when it\'s ripe."', 'talk.job.hauler': '{name}: "Anything lying around, I\'ll carry to the chest."', 'talk.job.guard': '{name}: "I\'ll keep watch, night and day. No monster gets past me."',
  'mood.sick': 'Down with a fever', 'thought.festival': 'Enjoyed the village festival', 'thought.raid_repelled': 'We fought off a raid together', 'thought.raid_lost': 'Raiders overran the village', 'thought.fell_sick': 'Feeling ill', 'thought.cured': 'Was given medicine and got better', 'thought.goal_done': 'Reached a goal: {goal}', 'msg.goalDone': '{name} reached a goal: {goal}', 'hist.goal': '{name} achieved a long-held goal — {goal}', 'settler.goal': 'Goal', 'settler.noGoal': 'No goal in mind yet', 'settler.goalsDone': '{n} goals reached', 'task.party': 'At the festival',
  'talk.sick': '{name}: "*cough*… I have a fever. Some herbal tea or a medkit would help."', 'talk.visitor': '{name}: "Just passing through. If I like it here, I might stay."',
  'msg.raidWarning': 'Howls in the distance… something will raid the village from the {side} at nightfall! Guards gather on that side; everyone else goes indoors.', 'msg.raidStarted': 'Raid! {count} {name} are coming for the village!', 'msg.raidRepelled': 'The raid was fought off! ({kills} {name} killed)', 'msg.raidOver': 'The {name} pack has withdrawn.',
  'msg.visitorArrived': 'A traveller, {name}, has stopped at the village.', 'msg.visitorStays': '{name} likes the village and has moved into a free house!', 'msg.visitorGift': '{name} left a gift to say thanks and went on their way.', 'msg.visitorLeft': 'The traveller {name} has left.',
  'msg.festivalStarted': 'A village festival has begun! The settlers gather in the middle of the village.', 'msg.festivalEnded': 'The festival is over. {count} settler(s) had a great time.', 'msg.settlerSick': '{name} has a fever. Give them herbal tea or a medkit to cure it.', 'msg.sickSpread': "{other}'s fever has spread to {name}.", 'msg.cured': '{name} took the medicine and is well again!', 'msg.recovered': '{name} has recovered from the fever.',
  'hist.raid': 'A {name} pack raided the village', 'hist.raidRepelled': 'A {name} raid was fought off', 'hist.visitor': 'The traveller {name} stopped by', 'hist.visitorStays': 'The traveller {name} settled in the village', 'hist.festival': 'The village held a festival ({count} came)', 'hist.sickness': '{name} caught a fever',
  'settler.sick': 'Fever — better in about {h} h (herbal tea or a medkit cures it)', 'settler.visitor': 'Traveller · leaving at {when}', 'settler.visitorNote': 'Travellers do not take jobs. With a free house and a cheerful village they may stay.', 'settler.visiting': 'Visiting', 'panel.visitor': 'Traveller',
  'village.events': 'Village events', 'village.raidSoon': 'A raid is coming at nightfall!', 'village.raidOn': 'Raid: {n}/{m} {name} left', 'village.festivalOn': 'Festival (about {s} s left)', 'village.visitorHere': 'The traveller {name} is staying', 'village.sick': 'Fever: {names}', 'village.quiet': 'All is quiet.',
  'work.farm': 'Farm', 'work.haul': 'Haul', 'work.guard': 'Guard', 'work.farm.d': 'Harvest ripe crops, replant them and put the harvest in a chest.', 'work.haul.d': 'Pick up loose items and put them in a chest.', 'work.guard.d': 'Patrol near home and fight monsters. Patrolling never runs out, so work ranked below it is never done.',
  'village.priorities': 'Work priorities', 'village.prioHint': '1 is done first, 3 last, – never. Click to cycle 1→2→3→–, right-click to go back. With nothing to do at one priority they move on to the next.', 'village.prioJob': 'Main job', 'village.prioCell': '{name} — {work} (skill {skill})', 'err.bad_work': 'No such work.', 'err.bad_priority': 'Priority must be 0–3.',
  'msg.doorBroken': 'A {object} was broken down! ({x}, {y})',
  'side.east': 'east', 'side.west': 'west',
  'work.build': 'Build', 'work.build.d': 'Build planned blocks and objects with materials from the stores.', 'job.builder': 'Builder', 'job.builder.d': 'Fetch materials from the stores and build what is planned.', 'npcskill.building': 'Building',
  'task.fetch': 'Going to the stores', 'task.build': 'Building',
  'hud.planMode': 'Plan mode (B) — click with a block or object in hand to plan it; right-click removes a plan', 'err.plan_unsupported': 'This cannot be planned.', 'err.too_many_plans': 'Too many plans.', 'err.no_plan': 'No plan here.', 'err.no_material': 'No material.',
  'village.plans': 'Construction plans', 'village.planCount': '{n} plans', 'village.builders': '{n} builders', 'village.noBuilder': 'Nobody builds: give someone the Build work in the priority table.', 'village.planMissing': 'No material in the stores: {list}', 'village.planWaiting': '{n} plans waiting for support or space (built from the bottom up)', 'village.planHint': 'Press B for plan mode and click with a block, wall or object in hand to plan it. Builders fetch the material from the stores and build it.', 'village.planClear': 'Clear my plans',
  'help.plan': 'Construction plans: press B for plan mode, then click (or drag) with a block, back wall or object in hand to plan it. Nothing is spent; settlers with the Build work fetch the material from the storehouse or chests near home and build from the bottom up. Right-click removes a plan.',
  'tool.farm': 'Farm tool', 'tool.farm.d': 'A hoe or sickle makes harvesting faster. Settlers who farm take one from the stores.', 'tool.guard': 'Weapon', 'tool.guard.d': 'A melee weapon makes guards hit harder. Guards take one from the stores.', 'tool.build': 'Hammer', 'tool.build.d': 'A hammer makes building faster. Builders take one from the stores.',
  'settler.tools': 'Tools', 'settler.noTool': 'None (they take one from the stores)',
  'msg.settlerToolBroke': "{name}'s {item} wore out and broke.", 'msg.foodLow': 'The village is running out of food: {meals} items, about {days} days. Put food in the storehouse or chests near homes.',
  'village.stores': 'Stores', 'village.storehouses': '{n} storehouse(s) — settlers take food and tools from here first, and bring things here', 'village.noStorehouse': 'No storehouse (chests near homes are used). Build one at a workbench.', 'village.food': 'Food', 'village.foodDays': '{n} items · about {d} days', 'village.foodNone': 'None', 'village.toolCount': 'stored {s} · in use {h}', 'task.shelter': 'Sheltering at home', 'village.raidDefense': 'Guards on the {side}: {g} · sheltering: {s}',
  'hist.friends': '{name} and {other} became friends', 'hist.rivals': '{name} and {other} became rivals', 'hist.brawl': '{name} and {other} had a fist fight', 'hist.settlerArrived': '{name} settled in the village', 'hist.settlerLeft': '{name} left the village', 'hist.settlerDied': '{name} died', 'hist.merchantVisit': 'The wandering merchant {name} visited',
  'err.no_npc': 'They are not here.', 'err.not_settler': 'Not a settler.', 'err.npc_leaving': 'They are leaving.', 'err.npc_full': 'They cannot carry more.', 'err.bad_job': 'No such job.', 'err.bad_slot': 'Invalid slot.', 'err.bad_item': 'Unknown item.',
  'house.reason.not_enclosed': 'The room is not closed (a gap in the walls, roof or floor)', 'house.reason.too_small': 'The room is too small (at least 20 tiles)', 'house.reason.missing_wall': 'A tile is missing its back wall', 'house.reason.two_beds': 'More than one bed in the room',
  'house.reason.no_door': 'No door', 'house.reason.no_light': 'No light', 'house.reason.no_furniture': 'No furniture such as a chair or table', 'house.reason.no_bed': 'Not a bed',
  'mood.happy': 'Happy', 'mood.content': 'Content', 'mood.okay': 'Okay', 'mood.unhappy': 'Unhappy', 'mood.miserable': 'Miserable',
  'mood.friends': '{n} friend(s) in the village', 'mood.rivals': '{n} rival(s) in the village', 'mood.trait': 'Trait: {trait}', 'mood.starving': 'Starving', 'mood.hungry': 'Hungry', 'mood.tired': 'Tired', 'mood.lonely': 'Lonely', 'mood.homeless': 'Homeless', 'mood.comfort': 'Home comfort',
  'thought.ate_meal': 'Had a meal', 'thought.fine_meal': 'Had a hearty meal', 'thought.ate_raw': 'Ate raw food', 'thought.slept_in_bed': 'Slept well in my own bed', 'thought.slept_outside': 'Slept outside', 'thought.new_home': 'Got a new home',
  'thought.chatted_friend': 'Had a good talk with a friend', 'thought.argued': 'Had an argument', 'thought.brawled': 'Got into a fist fight', 'thought.settler_died': 'A neighbour died', 'thought.house_lost': 'Lost my home', 'thought.talked': 'Had a talk', 'thought.chatted': 'Chatted with a neighbour', 'thought.gift': 'Received a gift', 'thought.attacked': 'Was attacked', 'thought.saw_monster': 'Saw a monster',
  'thought.defended': 'Defended the village', 'thought.friend_died': 'A friend died', 'thought.friend_left': 'A friend left', 'thought.good_work': 'Did good work', 'thought.hungry_no_food': 'There is nothing to eat',
  'need.hunger': 'Fed', 'need.rest': 'Rest', 'need.social': 'Social',
  'job.idle': 'Free', 'job.farmer': 'Farmer', 'job.hauler': 'Hauler', 'job.guard': 'Guard',
  'job.idle.d': 'Wanders the village and rests.', 'job.farmer.d': 'Harvests ripe crops near home, replants them and stores the harvest in a chest.', 'job.hauler.d': 'Picks up loose items near home and stores them in a chest.', 'job.guard.d': 'Patrols around home and fights monsters.',
  'npcskill.farming': 'Farming', 'npcskill.hauling': 'Hauling', 'npcskill.combat': 'Combat',
  'task.wander': 'Wandering', 'task.go_home': 'Going home', 'task.sleep': 'Sleeping', 'task.eat': 'Going to eat', 'task.harvest': 'Harvesting', 'task.pick': 'Picking up items', 'task.deliver': 'Storing items',
  'task.brawl': 'Brawling', 'task.guard': 'On guard', 'task.flee': 'Fleeing', 'task.leave': 'Leaving', 'task.visit': 'Coming to the village', 'task.chat': 'Chatting',
  'settler.traits': 'Traits', 'settler.mood': 'Mood {n} · {label}', 'settler.thoughts': 'What affects their mood', 'settler.needs': 'Needs', 'settler.job': 'Job', 'settler.skills': 'Skills', 'settler.home': 'Home',
  'settler.relations': 'Relationships', 'settler.noRelations': 'No other settlers yet.', 'rel.friend': 'Friend', 'rel.rival': 'Rival', 'rel.neutral': 'Acquaintance', 'settler.homeOk': 'Comfort {n}', 'settler.homeless': 'Homeless — build them a free house.', 'settler.homeBad': 'Their house has a problem: {reason}', 'settler.opinion': 'Opinion of you {n}', 'settler.hp': 'Health {n}/{m}',
  'settler.doing': 'Now: {task}', 'settler.carrying': 'Carrying', 'settler.nothing': 'Nothing', 'settler.stats': 'Harvested {h} · Hauled {c} · Built {b} · Kills {k} · Meals {m}', 'settler.talk': 'Talk', 'settler.gift': 'Give selected item',
  'settler.giftHint': 'Gives one of the item selected in your hotbar. Hungry settlers eat food right away.', 'settler.leaving': 'Thinking about leaving this village…', 'settler.arrived': 'Arrived on day {d}',
  'village.settlers': '{n} settlers', 'village.houses': 'Houses', 'village.house': 'Bed ({x}, {y})', 'village.vacant': 'Vacant', 'village.owner': "{name}'s house", 'village.none': 'No settlers yet.',
  'village.noHouses': 'No houses yet. A closed room (20+ tiles, back walls everywhere) with a bed, a door, a light and furniture is a house; if it is empty, a settler will come. Right-click the bed to see the verdict.',
  'village.incoming': 'Someone is on the way to the village…', 'village.merchant': 'Wandering merchant', 'village.merchantHere': 'The merchant {name} is here', 'village.merchantNext': 'Next merchant visit: day {d}', 'village.news': 'Village news', 'village.noNews': 'No news yet.', 'village.day': 'Day {d}',
};

const DICTS: Record<Lang, Dict> = { ko, en };
let lang: Lang = 'ko';

export function setLang(l: Lang): void {
  lang = l;
  if (typeof document !== 'undefined') document.documentElement.lang = l;
}
export function getLang(): Lang {
  return lang;
}

export function hasKey(key: string): boolean {
  return key in DICTS[lang] || key in en;
}

export function t(key: string, params: Record<string, string | number> = {}): string {
  const s = DICTS[lang][key] ?? en[key] ?? key;
  return s.replace(/\{(\w+)\}(이\(가\)|을\(를\)|은\(는\)|과\(와\)|와\(과\)|\(으\)로)?/g, (_, k: string, particle?: string) => {
    if (params[k] === undefined) return `{${k}}${particle ?? ''}`;
    const v = String(params[k]);
    return particle ? v + josa(v, particle) : v;
  });
}

/** Final consonant of the last readable character: 0 none, 8 ㄹ, other > 0; null if unknown (Latin letters). */
function finalConsonant(word: string): number | null {
  const ch = word.trim().slice(-1);
  const c = ch.charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28;
  // Digits are read in Sino-Korean: 영 일 이 삼 사 오 육 칠 팔 구.
  const DIGITS = [21, 8, 0, 16, 0, 0, 1, 8, 8, 0];
  if (ch >= '0' && ch <= '9') return DIGITS[c - 48]!;
  return null;
}

/**
 * Pick the Korean particle that fits the word before it: "태린이", "세라가", "칼로", "돌로".
 * Strings carry both forms ("{name}이(가)") so they still read right when the word is unknown.
 */
export function josa(word: string, both: string): string {
  const f = finalConsonant(word);
  if (f === null) return both;
  const has = f !== 0;
  switch (both) {
    case '이(가)': return has ? '이' : '가';
    case '을(를)': return has ? '을' : '를';
    case '은(는)': return has ? '은' : '는';
    case '과(와)': case '와(과)': return has ? '과' : '와';
    case '(으)로': return has && f !== 8 ? '으로' : '로';
    default: return both;
  }
}

/** Localize content text. */
export function L(text: LocalizedText | undefined, fallback = ''): string {
  return tr(text, lang, fallback);
}

/** Dictionary keys (for tests that every Korean key has an English counterpart). */
export const I18N_KEYS = { ko: Object.keys(ko), en: Object.keys(en) };
