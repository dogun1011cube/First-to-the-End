/** UI localization. Korean is the default; content names come from content data ({en, ko}). */
import type { Lang, LocalizedText } from '../core/text';
import { tr } from '../core/text';

type Dict = Record<string, string>;

const ko: Dict = {
  'title.subtitle': '끝까지 가장 먼저 — 우주 시뮬레이션',
  'title.new': '새 세계', 'title.continue': '이어하기', 'title.load': '불러오기', 'title.settings': '설정', 'title.multiplayer': '멀티플레이 접속',
  'title.seed': '세계 시드', 'title.worldName': '세계 이름', 'title.difficulty': '난이도', 'title.create': '세계 생성', 'title.back': '뒤로',
  'title.charName': '캐릭터 이름', 'title.background': '출신 배경', 'title.points': '남은 능력치 포인트: {n}', 'title.appearance': '외형', 'title.skin': '피부', 'title.hair': '머리', 'title.outfit': '옷',
  'title.noSaves': '저장된 세계가 없습니다.', 'title.generating': '세계를 생성하는 중…', 'title.server': '서버 주소', 'title.connect': '접속',
  'diff.peaceful': '평화', 'diff.easy': '쉬움', 'diff.normal': '보통', 'diff.hard': '어려움',
  'hud.health': '체력', 'hud.stamina': '기력', 'hud.hunger': '포만감', 'hud.thirst': '수분', 'hud.fatigue': '피로', 'hud.temp': '체온', 'hud.oxygen': '산소',
  'hud.day': '{d}일차 {time}', 'hud.wallet': '{n} 크레딧', 'hud.level': 'Lv {n}', 'hud.dead': '사망했습니다', 'hud.respawn': '부활하기 (R)',
  'hud.weight': '무게 {w}/{max} kg', 'hud.ambient': '기온 {t}°C', 'hud.encumbered': '과적재',
  'season.0': '봄', 'season.1': '여름', 'season.2': '가을', 'season.3': '겨울',
  'weather.clear': '맑음', 'weather.cloudy': '흐림', 'weather.rain': '비', 'weather.storm': '폭풍', 'weather.snow': '눈', 'weather.blizzard': '눈보라', 'weather.fog': '안개', 'weather.heatwave': '폭염', 'weather.sandstorm': '모래폭풍',
  'act.gather': '채집', 'act.craft': '제작', 'act.build': '건설', 'act.repair': '수리', 'act.dismantle': '해체', 'act.sleep': '수면', 'act.study': '연구', 'act.drink': '물 마시기',
  'act.open': '열기', 'act.fuel': '연료 넣기', 'act.door': '문 열기/닫기', 'act.respawn': '부활 지점 설정', 'act.plant': '심기', 'act.harvest': '수확', 'act.pickup': '줍기', 'act.trade': '거래', 'act.cancel': '취소',
  'prompt.key': '[E] {action}', 'prompt.alt': '[F] {action}', 'prompt.more': '[G] {action}',
  'panel.inventory': '소지품', 'panel.equipment': '장비', 'panel.crafting': '제작', 'panel.build': '건설', 'panel.market': '시장', 'panel.character': '캐릭터', 'panel.skills': '기술', 'panel.research': '연구', 'panel.map': '지도', 'panel.settings': '설정', 'panel.help': '도움말', 'panel.diagnostics': '진단', 'panel.container': '보관함', 'panel.menu': '메뉴', 'panel.history': '역사', 'panel.settlement': '정착지',
  'inv.use': '사용', 'inv.equip': '장착', 'inv.unequip': '해제', 'inv.drop': '버리기', 'inv.split': '나누기', 'inv.sort': '정렬', 'inv.analyze': '분석', 'inv.repair': '수리', 'inv.search': '검색…', 'inv.empty': '비어 있음', 'inv.durability': '내구도 {n}%', 'inv.quality': '품질 {n}', 'inv.weight': '무게', 'inv.value': '가치', 'inv.fresh': '신선도 {n}%', 'inv.toHotbar': '단축칸 {n}',
  'craft.station': '필요 작업대: {s}', 'craft.hand': '맨손 제작', 'craft.make': '제작', 'craft.makeN': '{n}개 제작', 'craft.time': '{s}초', 'craft.locked': '잠김', 'craft.all': '전체', 'craft.available': '제작 가능',
  'build.select': '건설할 구조물을 고르세요. 좌클릭 배치, R 회전, Q/Esc 취소.', 'build.cost': '비용', 'build.mode': '건설 모드: {name} — 좌클릭 배치 · R 회전 · Q 취소', 'build.invalid': '배치 불가: {reason}', 'build.support': '지지도 {n}%',
  'market.buy': '구매', 'market.sell': '판매', 'market.stock': '재고', 'market.price': '가격', 'market.treasury': '시장 자금 {n}', 'market.tax': '세율 {n}%', 'market.yourItems': '내 물품', 'market.trend': '추세',
  'char.attributes': '능력치', 'char.stats': '파생 수치', 'char.unspent': '미사용 포인트 {n}', 'char.skillPoints': '기술 포인트 {n}', 'char.respec': '기술 초기화 ({n} 크레딧)', 'char.unlock': '습득', 'char.xp': '경험치 {xp}/{next}', 'char.achievements': '업적', 'char.effects': '상태 효과',
  'research.active': '진행 중: {tech}', 'research.none': '진행 중인 연구 없음 (포인트 적립 {n})', 'research.start': '연구 시작', 'research.cost': '{n} 포인트', 'research.era': '{n}시대', 'research.done': '완료', 'research.items': '필요 샘플', 'research.hint': '연구 책상 등 연구 시설에서 [E]로 연구하거나 샘플을 분석하세요.',
  'map.legend': '지도: 탐험한 지역만 표시됩니다. 휠로 확대/축소.', 'map.you': '현재 위치', 'map.settlement': '정착지',
  'settings.language': '언어', 'settings.volume': '음량', 'settings.sensitivity': '마우스 감도', 'settings.renderDistance': '시야 거리', 'settings.quality': '그래픽 품질', 'settings.shadows': '그림자', 'settings.invertY': '마우스 Y축 반전', 'settings.uiScale': 'UI 크기', 'settings.colorblind': '색각 보조 팔레트', 'settings.reduceMotion': '화면 흔들림 줄이기', 'settings.autosave': '자동 저장 간격(분)', 'settings.timeScale': '시간 배속',
  'menu.resume': '계속하기', 'menu.save': '저장', 'menu.load': '불러오기', 'menu.quit': '타이틀로', 'menu.saved': '저장했습니다: {slot}', 'menu.mode': '모드: {mode}', 'menu.toggleMode': '창작/생존 전환',
  'mode.survival': '생존', 'mode.creative': '창작',
  'help.controls': 'WASD 이동 · Shift 달리기 · Space 점프 · C 웅크리기 · 마우스 시점 · 좌클릭/E 상호작용 · F 보조 행동 · 1-8 단축칸 · I 소지품 · K 캐릭터 · J 제작 · B 건설 · T 연구 · M 지도 · H 도움말 · F3 진단 · V 1인칭 · Esc 메뉴',
  'help.start': '시작 가이드: 맨손으로 나뭇가지·돌·섬유를 모아 밧줄과 돌도구를 만드세요(J). 돌망치를 장착하면 건설(B)할 수 있습니다. 작업대에서 판자를 만들고, 정착지 시장에서 거래하세요. 배고픔·갈증·체온을 관리하세요.',
  'diag.fps': 'FPS {n}', 'diag.tick': '틱 {n}', 'diag.systems': '시스템 실행 시간', 'diag.events': '이벤트', 'diag.chunks': '청크 {n}', 'diag.draw': '드로우콜 {n}',
  'msg.welcome': '{name}님, 환영합니다. 살아남아 끝까지 가장 먼저 도달하세요.', 'msg.died': '사망했습니다 ({cause}).', 'msg.bedLost': '침대가 사라져 기본 지점에서 부활합니다.', 'msg.respawnSet': '부활 지점을 설정했습니다.', 'msg.levelUp': '레벨 {level} 달성!', 'msg.achievement': '업적 달성: {id}', 'msg.techUnlocked': '기술 완료: {tech}', 'msg.discovery': '새로운 발견: {key}', 'msg.collapse': '구조물이 무너졌습니다 ({cause})', 'msg.caravan': '{name}에 상단이 도착했습니다.', 'msg.itemBroken': '도구가 부서졌습니다: {item}', 'msg.skill': '기술 습득: {skill}',
  'err.need_hammer': '망치를 손에 들어야 합니다.', 'err.too_far': '너무 멉니다.', 'err.missing_items': '재료가 부족합니다.', 'err.blocked': '다른 구조물과 겹칩니다.', 'err.blocked_by_node': '나무나 바위를 먼저 치우세요.', 'err.no_support': '지지대가 없습니다.', 'err.not_permitted': '권한이 없습니다.', 'err.out_of_bounds': '지역 밖입니다.', 'err.too_steep': '경사가 너무 급합니다.', 'err.on_water': '물 위에는 지을 수 없습니다.', 'err.needs_water': '물가에 지어야 합니다.', 'err.player_in_way': '플레이어가 막고 있습니다.',
  'err.inventory_full': '소지품이 가득 찼습니다.', 'err.too_heavy': '너무 무겁습니다.', 'err.depleted': '자원이 고갈되었습니다.', 'err.need_tool': '알맞은 도구가 필요합니다.', 'err.need_tier': '더 좋은 도구가 필요합니다.', 'err.need_station': '작업대가 필요합니다.', 'err.need_tech': '기술 연구가 필요합니다.', 'err.need_skill': '기술 습득이 필요합니다.', 'err.need_level': '레벨이 부족합니다.', 'err.undiscovered': '아직 발견하지 못했습니다.', 'err.industrial_only': '기계에서만 만들 수 있습니다.',
  'err.dead': '사망 상태입니다.', 'err.not_built': '아직 완성되지 않았습니다.', 'err.already_built': '이미 완성되었습니다.', 'err.not_damaged': '손상되지 않았습니다.', 'err.locked': '잠겨 있습니다.', 'err.not_tired': '피곤하지 않습니다.', 'err.occupied': '이미 심어져 있습니다.', 'err.not_ready': '아직 다 자라지 않았습니다.', 'err.salt_water': '바닷물은 마실 수 없습니다.', 'err.not_thirsty': '목마르지 않습니다.',
  'err.insufficient_funds': '돈이 부족합니다.', 'err.out_of_stock': '재고가 없습니다.', 'err.market_cannot_afford': '시장 자금이 부족합니다.', 'err.not_traded': '거래하지 않는 물품입니다.', 'err.already_active': '이미 진행 중입니다.', 'err.need_any': '선행 기술 중 하나가 필요합니다.', 'err.need_facility': '전용 시설이 필요합니다.', 'err.not_analyzable': '분석할 수 없는 물품입니다.', 'err.no_points': '포인트가 없습니다.', 'err.not_enough_points': '포인트가 부족합니다.', 'err.missing_prerequisite': '선행 기술이 필요합니다.', 'err.level_too_low': '레벨이 부족합니다.',
  'err.exhausted': '기력이 다했습니다.', 'err.no_power': '전력이 없습니다.', 'err.requirement_not_met': '착용 조건을 충족하지 못했습니다.', 'err.position_rejected': '위치가 보정되었습니다.', 'err.not_equippable': '장착할 수 없습니다.', 'err.not_consumable': '사용할 수 없습니다.', 'err.cannot_plant': '심을 수 없습니다.', 'err.no_water': '물이 없습니다.', 'err.no_fuel_slot': '연료를 넣을 수 없습니다.',
  'cause.fall': '추락', 'cause.condition': '상태 이상', 'cause.effect': '상태 효과', 'cause.unsupported': '지지대 부족', 'cause.overloaded': '하중 초과', 'cause.decay': '노후화',
  'attr.strength': '근력', 'attr.endurance': '지구력', 'attr.dexterity': '민첩', 'attr.intelligence': '지능', 'attr.perception': '감각', 'attr.creativity': '창의력', 'attr.social': '사교성', 'attr.adaptability': '적응력', 'attr.engineering': '공학', 'attr.constitution': '체질',
  'slot.head': '머리', 'slot.body': '몸', 'slot.hands': '손', 'slot.legs': '다리', 'slot.feet': '발', 'slot.accessory': '장신구', 'slot.accessory2': '장신구2', 'slot.mainhand': '주무기/도구', 'slot.offhand': '보조', 'slot.back': '등',
  'common.close': '닫기', 'common.yes': '예', 'common.no': '아니오', 'common.all': '전체', 'common.none': '없음', 'common.ok': '확인',
};

const en: Dict = {
  'title.subtitle': 'First to the End — a universe simulation',
  'title.new': 'New World', 'title.continue': 'Continue', 'title.load': 'Load', 'title.settings': 'Settings', 'title.multiplayer': 'Join Server',
  'title.seed': 'World seed', 'title.worldName': 'World name', 'title.difficulty': 'Difficulty', 'title.create': 'Create World', 'title.back': 'Back',
  'title.charName': 'Character name', 'title.background': 'Background', 'title.points': 'Attribute points left: {n}', 'title.appearance': 'Appearance', 'title.skin': 'Skin', 'title.hair': 'Hair', 'title.outfit': 'Outfit',
  'title.noSaves': 'No saved worlds.', 'title.generating': 'Generating world…', 'title.server': 'Server address', 'title.connect': 'Connect',
  'diff.peaceful': 'Peaceful', 'diff.easy': 'Easy', 'diff.normal': 'Normal', 'diff.hard': 'Hard',
  'hud.health': 'Health', 'hud.stamina': 'Stamina', 'hud.hunger': 'Food', 'hud.thirst': 'Water', 'hud.fatigue': 'Fatigue', 'hud.temp': 'Body temp', 'hud.oxygen': 'Oxygen',
  'hud.day': 'Day {d} {time}', 'hud.wallet': '{n} credits', 'hud.level': 'Lv {n}', 'hud.dead': 'You died', 'hud.respawn': 'Respawn (R)',
  'hud.weight': 'Weight {w}/{max} kg', 'hud.ambient': 'Air {t}°C', 'hud.encumbered': 'Encumbered',
  'season.0': 'Spring', 'season.1': 'Summer', 'season.2': 'Autumn', 'season.3': 'Winter',
  'weather.clear': 'Clear', 'weather.cloudy': 'Cloudy', 'weather.rain': 'Rain', 'weather.storm': 'Storm', 'weather.snow': 'Snow', 'weather.blizzard': 'Blizzard', 'weather.fog': 'Fog', 'weather.heatwave': 'Heatwave', 'weather.sandstorm': 'Sandstorm',
  'act.gather': 'Gather', 'act.craft': 'Craft', 'act.build': 'Build', 'act.repair': 'Repair', 'act.dismantle': 'Dismantle', 'act.sleep': 'Sleep', 'act.study': 'Research', 'act.drink': 'Drink',
  'act.open': 'Open', 'act.fuel': 'Add fuel', 'act.door': 'Open/close', 'act.respawn': 'Set respawn', 'act.plant': 'Plant', 'act.harvest': 'Harvest', 'act.pickup': 'Pick up', 'act.trade': 'Trade', 'act.cancel': 'Cancel',
  'prompt.key': '[E] {action}', 'prompt.alt': '[F] {action}', 'prompt.more': '[G] {action}',
  'panel.inventory': 'Inventory', 'panel.equipment': 'Equipment', 'panel.crafting': 'Crafting', 'panel.build': 'Build', 'panel.market': 'Market', 'panel.character': 'Character', 'panel.skills': 'Skills', 'panel.research': 'Research', 'panel.map': 'Map', 'panel.settings': 'Settings', 'panel.help': 'Help', 'panel.diagnostics': 'Diagnostics', 'panel.container': 'Container', 'panel.menu': 'Menu', 'panel.history': 'History', 'panel.settlement': 'Settlement',
  'inv.use': 'Use', 'inv.equip': 'Equip', 'inv.unequip': 'Unequip', 'inv.drop': 'Drop', 'inv.split': 'Split', 'inv.sort': 'Sort', 'inv.analyze': 'Analyze', 'inv.repair': 'Repair', 'inv.search': 'Search…', 'inv.empty': 'Empty', 'inv.durability': 'Durability {n}%', 'inv.quality': 'Quality {n}', 'inv.weight': 'Weight', 'inv.value': 'Value', 'inv.fresh': 'Freshness {n}%', 'inv.toHotbar': 'Hotbar {n}',
  'craft.station': 'Requires: {s}', 'craft.hand': 'Hand crafted', 'craft.make': 'Craft', 'craft.makeN': 'Craft {n}', 'craft.time': '{s}s', 'craft.locked': 'Locked', 'craft.all': 'All', 'craft.available': 'Craftable',
  'build.select': 'Choose a structure. Left click places, R rotates, Q/Esc cancels.', 'build.cost': 'Cost', 'build.mode': 'Building: {name} — click to place · R rotate · Q cancel', 'build.invalid': 'Cannot place: {reason}', 'build.support': 'Support {n}%',
  'market.buy': 'Buy', 'market.sell': 'Sell', 'market.stock': 'Stock', 'market.price': 'Price', 'market.treasury': 'Market funds {n}', 'market.tax': 'Tax {n}%', 'market.yourItems': 'Your items', 'market.trend': 'Trend',
  'char.attributes': 'Attributes', 'char.stats': 'Derived stats', 'char.unspent': 'Unspent points {n}', 'char.skillPoints': 'Skill points {n}', 'char.respec': 'Respec skills ({n} credits)', 'char.unlock': 'Unlock', 'char.xp': 'XP {xp}/{next}', 'char.achievements': 'Achievements', 'char.effects': 'Effects',
  'research.active': 'Researching: {tech}', 'research.none': 'No active research ({n} points banked)', 'research.start': 'Start research', 'research.cost': '{n} points', 'research.era': 'Era {n}', 'research.done': 'Done', 'research.items': 'Samples', 'research.hint': 'Press [E] at a research desk or other facility to study, or analyze samples.',
  'map.legend': 'Map: only explored areas are shown. Scroll to zoom.', 'map.you': 'You', 'map.settlement': 'Settlement',
  'settings.language': 'Language', 'settings.volume': 'Volume', 'settings.sensitivity': 'Mouse sensitivity', 'settings.renderDistance': 'View distance', 'settings.quality': 'Graphics quality', 'settings.shadows': 'Shadows', 'settings.invertY': 'Invert mouse Y', 'settings.uiScale': 'UI scale', 'settings.colorblind': 'Colorblind palette', 'settings.reduceMotion': 'Reduce motion', 'settings.autosave': 'Autosave interval (min)', 'settings.timeScale': 'Time scale',
  'menu.resume': 'Resume', 'menu.save': 'Save', 'menu.load': 'Load', 'menu.quit': 'Quit to title', 'menu.saved': 'Saved: {slot}', 'menu.mode': 'Mode: {mode}', 'menu.toggleMode': 'Toggle creative/survival',
  'mode.survival': 'Survival', 'mode.creative': 'Creative',
  'help.controls': 'WASD move · Shift run · Space jump · C crouch · Mouse look · Left click/E interact · F secondary · 1-8 hotbar · I inventory · K character · J crafting · B build · T research · M map · H help · F3 diagnostics · V first person · Esc menu',
  'help.start': 'Getting started: gather sticks, stones and fiber bare-handed, then craft rope and stone tools (J). Equip a stone hammer to build (B). Make planks at a workbench and trade at the settlement market. Watch hunger, thirst and body temperature.',
  'diag.fps': 'FPS {n}', 'diag.tick': 'Tick {n}', 'diag.systems': 'System timings', 'diag.events': 'Events', 'diag.chunks': 'Chunks {n}', 'diag.draw': 'Draw calls {n}',
  'msg.welcome': 'Welcome, {name}. Survive, and be first to the end.', 'msg.died': 'You died ({cause}).', 'msg.bedLost': 'Your bed is gone; respawning at the default point.', 'msg.respawnSet': 'Respawn point set.', 'msg.levelUp': 'Reached level {level}!', 'msg.achievement': 'Achievement: {id}', 'msg.techUnlocked': 'Technology complete: {tech}', 'msg.discovery': 'Discovery: {key}', 'msg.collapse': 'A structure collapsed ({cause})', 'msg.caravan': 'A caravan arrived at {name}.', 'msg.itemBroken': 'Your tool broke: {item}', 'msg.skill': 'Skill learned: {skill}',
  'err.need_hammer': 'Hold a hammer to build.', 'err.too_far': 'Too far away.', 'err.missing_items': 'Missing materials.', 'err.blocked': 'Overlaps another structure.', 'err.blocked_by_node': 'Clear trees or rocks first.', 'err.no_support': 'No structural support.', 'err.not_permitted': 'Not permitted.', 'err.out_of_bounds': 'Out of bounds.', 'err.too_steep': 'Too steep.', 'err.on_water': 'Cannot build on water.', 'err.needs_water': 'Must be built next to water.', 'err.player_in_way': 'A player is in the way.',
  'err.inventory_full': 'Inventory full.', 'err.too_heavy': 'Too heavy.', 'err.depleted': 'Depleted.', 'err.need_tool': 'You need the right tool.', 'err.need_tier': 'You need a better tool.', 'err.need_station': 'A workstation is required.', 'err.need_tech': 'Requires research.', 'err.need_skill': 'Requires a skill.', 'err.need_level': 'Level too low.', 'err.undiscovered': 'Not discovered yet.', 'err.industrial_only': 'Machine-only recipe.',
  'err.dead': 'You are dead.', 'err.not_built': 'Not finished yet.', 'err.already_built': 'Already finished.', 'err.not_damaged': 'Not damaged.', 'err.locked': 'Locked.', 'err.not_tired': 'Not tired.', 'err.occupied': 'Already planted.', 'err.not_ready': 'Not ready yet.', 'err.salt_water': 'You cannot drink salt water.', 'err.not_thirsty': 'Not thirsty.',
  'err.insufficient_funds': 'Not enough money.', 'err.out_of_stock': 'Out of stock.', 'err.market_cannot_afford': 'The market cannot afford it.', 'err.not_traded': 'Not traded here.', 'err.already_active': 'Already active.', 'err.need_any': 'Requires one of several technologies.', 'err.need_facility': 'Requires a special facility.', 'err.not_analyzable': 'Cannot be analyzed.', 'err.no_points': 'No points.', 'err.not_enough_points': 'Not enough points.', 'err.missing_prerequisite': 'Missing prerequisite.', 'err.level_too_low': 'Level too low.',
  'err.exhausted': 'Out of stamina.', 'err.no_power': 'No power.', 'err.requirement_not_met': 'Requirements not met.', 'err.position_rejected': 'Position corrected.', 'err.not_equippable': 'Cannot equip.', 'err.not_consumable': 'Cannot use.', 'err.cannot_plant': 'Cannot plant.', 'err.no_water': 'No water here.', 'err.no_fuel_slot': 'Takes no fuel.',
  'cause.fall': 'fall', 'cause.condition': 'condition', 'cause.effect': 'status effect', 'cause.unsupported': 'unsupported', 'cause.overloaded': 'overloaded', 'cause.decay': 'decay',
  'attr.strength': 'Strength', 'attr.endurance': 'Endurance', 'attr.dexterity': 'Dexterity', 'attr.intelligence': 'Intelligence', 'attr.perception': 'Perception', 'attr.creativity': 'Creativity', 'attr.social': 'Social', 'attr.adaptability': 'Adaptability', 'attr.engineering': 'Engineering', 'attr.constitution': 'Constitution',
  'slot.head': 'Head', 'slot.body': 'Body', 'slot.hands': 'Hands', 'slot.legs': 'Legs', 'slot.feet': 'Feet', 'slot.accessory': 'Accessory', 'slot.accessory2': 'Accessory 2', 'slot.mainhand': 'Main hand', 'slot.offhand': 'Off hand', 'slot.back': 'Back',
  'common.close': 'Close', 'common.yes': 'Yes', 'common.no': 'No', 'common.all': 'All', 'common.none': 'None', 'common.ok': 'OK',
};


// ───────── supplementary UI strings (panels, HUD details, dynamic content keys) ─────────
Object.assign(ko, {
  'hist.world': '세계 "{name}" 탄생', 'hist.founded': '{name} 정착지 건설', 'hist.house': '{name}에 새 집이 지어졌습니다 (인구 {pop})', 'hist.tech': '{faction}: {tech} 기술 완성', 'hist.achievement': '{name}: 업적 "{id}"',
  'char.categoryXp': '분야별 경험치', 'char.record': '기록', 'char.skills': '기술', 'container.hint': '클릭: 전부 옮기기 · Shift+클릭: 절반 · 우클릭: 1개',
  'craft.inputs': '재료', 'craft.outputs': '결과물', 'craft.none': '조건에 맞는 제작법이 없습니다.', 'econ.moneySupply': '세계 통화량',
  'err.generic': '실패: {code}', 'err.invalid_name': '이름을 입력하세요 (1–24자).', 'err.save_failed': '저장 실패: {detail}',
  'err.already_unlocked': '이미 습득했습니다.', 'err.attribute_max': '능력치가 최대입니다.', 'err.bad_target': '잘못된 대상입니다.', 'err.gone': '이미 사라졌습니다.', 'err.empty_slot': '빈 칸입니다.',
  'err.hidden': '숨겨진 항목입니다.', 'err.incompatible_slot': '그 칸에는 장착할 수 없습니다.', 'err.market_closed': '시장이 닫혔습니다.', 'err.no_market': '근처에 시장이 없습니다.', 'err.no_structure': '구조물이 없습니다.',
  'err.not_a_bed': '침대가 아닙니다.', 'err.not_accepted': '이 보관함에 넣을 수 없습니다.', 'err.nothing_planted': '심어진 것이 없습니다.', 'err.nothing_to_repair': '수리할 것이 없습니다.', 'err.not_research': '연구 시설이 아닙니다.',
  'err.same_inventory': '같은 보관함입니다.', 'err.unknown_recipe': '알 수 없는 제작법입니다.', 'err.wrong_site': '다른 지역의 시장입니다.', 'err.no_action': '진행 중인 행동이 없습니다.', 'err.cancelled': '취소됨', 'err.unknown_item': '알 수 없는 물품입니다.',
  'err.bad_split': '나눌 수 없습니다.', 'err.not_dead': '살아 있습니다.', 'err.too_many_points': '포인트가 너무 많습니다.', 'err.bad_mode': '잘못된 모드입니다.',
  'help.startTitle': '시작하기', 'help.loopTitle': '핵심 순환', 'help.connectTitle': '모든 것은 연결된다',
  'help.loop': '채집 → 제작 → 건설 → 생산 → 거래 → 연구 → 확장. 자원은 지역 서식지를 줄이고, 시장 가격은 실제 재고와 수요로 결정되며, 연구는 새로운 구조물과 제작법을 엽니다.',
  'help.connect': '정착지 주민은 실제로 일하고, 임금을 받고, 식량을 사며, 굶으면 떠납니다. 당신이 시장에 판 물품은 그들의 소비가 되고, 당신이 사들인 물품은 그들의 공급을 줄입니다. 구조물은 지지와 하중으로 서 있고, 지지대를 잃으면 무너집니다.',
  'hud.condition': '상태 {n}%', 'hud.dayShort': '{d}일', 'hud.feels': '체감 {t}°C', 'hud.freshWater': '민물', 'hud.saltWater': '바닷물 (마실 수 없음)', 'hud.fuel': '연료 {n}', 'hud.load': '하중 {n}%',
  'hud.sheltered': '피신처', 'hud.sleeping': '잠자는 중…', 'hud.underConstruction': '건설 {n}%', 'hud.wake': 'Q를 눌러 깨어나기',
  'inv.have': '보유', 'inv.heatProt': '내열', 'inv.hint': '드래그: 이동/장착 · 우클릭: 사용/장착 · 단축칸 버튼으로 1–8에 등록', 'inv.hotbar': '단축칸', 'inv.insulation': '보온', 'inv.selectHint': '물품을 선택하세요.',
  'key.camera': '1인칭/3인칭 전환', 'key.cancel': '행동 취소 / 깨어나기', 'key.crouch': '웅크리기 / 잠수', 'key.dismantle': '해체', 'key.hideHud': 'HUD 숨기기', 'key.hotbar': '단축칸 사용', 'key.interact': '상호작용 / 채집',
  'key.jump': '점프 / 수영 상승', 'key.move': '이동', 'key.repairRotate': '수리 · (건설 중) 회전', 'key.run': '달리기', 'key.secondary': '보조 행동',
  'map.center': '내 위치로', 'map.deathPack': '유품', 'map.explored': '탐험', 'map.others': '다른 구조물', 'map.rendering': '지도 생성 중', 'map.respawn': '부활 지점', 'map.yours': '내 구조물',
  'market.hint': '가격은 재고에 따라 실시간으로 변합니다. 많이 팔수록 단가가 내려가고, 많이 살수록 올라갑니다. 세금은 정착지 금고로 갑니다.',
  'msg.attrGrowth': '꾸준한 활동으로 {attr} 능력치가 올랐습니다!', 'q.high': '높음', 'q.low': '낮음', 'q.medium': '보통', 'research.showAll': '모든 기술 보기',
  'sett.goods': '종 거래', 'sett.happiness': '행복도', 'sett.households': '가계', 'sett.housing': '주거', 'sett.jobs': '일자리', 'sett.output': '생산', 'sett.population': '인구', 'sett.staff': '직원', 'sett.treasury': '금고',
  'settings.restart': '(재시작 시 적용)', 'settings.timeScale': '시간 배속', 'settings.autosave': '자동 저장 간격',
  'title.allowCreative': '창작 모드 허용', 'title.build': '체격', 'title.character': '캐릭터', 'title.confirmDelete': '"{name}" 저장을 삭제할까요?', 'title.defaultWorld': '새로운 개척지',
  'title.footer': '절차적으로 생성된 행성에서 채집하고, 짓고, 거래하고, 연구하세요. 모든 시스템은 서로 연결되어 있습니다.', 'title.loadFailed': '불러오기 실패', 'title.loading': '불러오는 중…', 'title.namePlaceholder': '이름',
  'title.survivalNeeds': '생존 요구 (배고픔·갈증·체온)', 'title.world': '세계',
  'diffdesc.peaceful': '생존 소모가 매우 느리고 사망해도 아무것도 잃지 않습니다.', 'diffdesc.easy': '생존 소모가 느리고 사망 시 소지품을 잃지 않습니다.', 'diffdesc.normal': '표준 생존. 사망 시 소지품이 유품으로 남습니다.', 'diffdesc.hard': '빠른 소모. 사망 시 장비까지 유품으로 남습니다.',
  'need.food': '식량', 'need.water': '물', 'need.goods': '생필품', 'need.housing': '주거', 'need.safety': '안전',
  'ent.active': '운영 중', 'ent.idle': '휴업', 'ent.insolvent': '파산 위기', 'ent.closed': '폐업',
  'rec.built': '건설', 'rec.crafted': '제작', 'rec.discoveries': '발견', 'rec.gathered': '채집', 'rec.kills': '처치', 'rec.techs': '기술', 'rec.traded': '거래', 'rec.distance': '이동 거리(m)', 'rec.explored': '탐험 칸',
  'ach.first_harvest': '첫 수확', 'ach.lumberjack': '나무꾼', 'ach.miner': '광부', 'ach.craftsman': '장인', 'ach.builder': '건축가', 'ach.merchant_prince': '거상', 'ach.explorer': '탐험가', 'ach.hunter': '사냥꾼', 'ach.scientist': '과학자', 'ach.veteran': '베테랑',
  'skillcat.combat': '전투', 'skillcat.engineering': '공학', 'skillcat.construction': '건설', 'skillcat.exploration': '탐험', 'skillcat.science': '과학', 'skillcat.economics': '경제', 'skillcat.diplomacy': '외교', 'skillcat.ecology': '생태', 'skillcat.automation': '자동화', 'skillcat.spaceflight': '우주비행',
  'cat.material': '재료', 'cat.tool': '도구', 'cat.weapon': '무기', 'cat.armor': '방어구', 'cat.consumable': '소모품', 'cat.component': '부품', 'cat.placeable': '설치물', 'cat.blueprint': '설계도', 'cat.quest': '임무', 'cat.container': '용기', 'cat.fuel': '연료', 'cat.seed': '씨앗', 'cat.ammo': '탄약', 'cat.artifact': '유물', 'cat.data': '데이터',
  'tool.axe': '도끼', 'tool.pickaxe': '곡괭이', 'tool.hammer': '망치', 'tool.sickle': '낫', 'tool.shovel': '삽', 'tool.drill': '드릴', 'tool.scanner': '스캐너', 'tool.knife': '칼',
  'station.workbench': '작업대', 'station.water': '우물', 'station.cooking': '조리 (모닥불/주방)', 'station.baking': '제빵', 'station.furnace': '용광로', 'station.arc_furnace': '전기로', 'station.loom': '베틀', 'station.tanning': '무두질대', 'station.anvil': '모루',
  'station.assembler': '조립기', 'station.refinery': '정제소', 'station.chemistry': '화학 실험실', 'station.electronics': '전자 작업대', 'station.quantum_lab': '양자 연구소',
  'bcat.structure': '구조', 'bcat.utility': '편의', 'bcat.industrial': '산업', 'bcat.storage': '저장', 'bcat.residential': '주거', 'bcat.agricultural': '농업', 'bcat.commercial': '상업', 'bcat.research': '연구', 'bcat.administrative': '행정',
  'bcat.medical': '의료', 'bcat.educational': '교육', 'bcat.military': '군사', 'bcat.ecology': '생태', 'bcat.energy': '에너지', 'bcat.automation': '자동화', 'bcat.transportation': '운송', 'bcat.speculative': '사변 기술',
  'fn.storage': '보관', 'fn.workstation': '작업대', 'fn.housing': '주거', 'fn.heat': '난방', 'fn.light': '조명', 'fn.shelter': '피신처', 'fn.bed': '침대', 'fn.market': '시장', 'fn.farm': '농사', 'fn.producer': '자동 생산', 'fn.extractor': '추출',
  'fn.generator': '발전', 'fn.research': '연구', 'fn.door': '문', 'fn.water': '급수', 'fn.admin': '행정', 'fn.clinic': '진료', 'fn.school': '교육', 'fn.defense': '방어', 'fn.scanner': '탐지', 'fn.restoration': '복원', 'fn.pole': '송전',
  'fn.battery': '축전', 'fn.conveyor': '운반', 'fn.telescope': '관측', 'fn.launchpad': '발사대', 'fn.shipyard': '조선소', 'fn.portal': '차원문',
  'field.physics': '물리', 'field.chemistry': '화학', 'field.biology': '생물', 'field.materials': '재료', 'field.computing': '컴퓨팅', 'field.robotics': '로봇', 'field.energy': '에너지', 'field.construction': '건설', 'field.transportation': '운송',
  'field.medicine': '의학', 'field.agriculture': '농업', 'field.astronomy': '천문', 'field.space': '우주', 'field.civilization': '문명', 'field.speculative': '사변',
});
Object.assign(en, {
  'hist.world': 'World "{name}" created', 'hist.founded': '{name} was founded', 'hist.house': '{name} built a new house (pop. {pop})', 'hist.tech': '{faction} completed {tech}', 'hist.achievement': '{name}: achievement "{id}"',
  'char.categoryXp': 'XP by field', 'char.record': 'Record', 'char.skills': 'Skills', 'container.hint': 'Click: move stack · Shift+click: half · Right click: one',
  'craft.inputs': 'Inputs', 'craft.outputs': 'Outputs', 'craft.none': 'No matching recipes.', 'econ.moneySupply': 'World money supply',
  'err.generic': 'Failed: {code}', 'err.invalid_name': 'Enter a name (1–24 characters).', 'err.save_failed': 'Save failed: {detail}',
  'err.already_unlocked': 'Already unlocked.', 'err.attribute_max': 'Attribute is at maximum.', 'err.bad_target': 'Invalid target.', 'err.gone': 'Already gone.', 'err.empty_slot': 'Empty slot.',
  'err.hidden': 'Hidden.', 'err.incompatible_slot': 'Cannot equip in that slot.', 'err.market_closed': 'Market closed.', 'err.no_market': 'No market nearby.', 'err.no_structure': 'No structure.',
  'err.not_a_bed': 'Not a bed.', 'err.not_accepted': 'This storage does not accept that.', 'err.nothing_planted': 'Nothing planted.', 'err.nothing_to_repair': 'Nothing to repair.', 'err.not_research': 'Not a research facility.',
  'err.same_inventory': 'Same inventory.', 'err.unknown_recipe': 'Unknown recipe.', 'err.wrong_site': 'That market is elsewhere.', 'err.no_action': 'No active action.', 'err.cancelled': 'Cancelled', 'err.unknown_item': 'Unknown item.',
  'err.bad_split': 'Cannot split.', 'err.not_dead': 'You are alive.', 'err.too_many_points': 'Too many points.', 'err.bad_mode': 'Invalid mode.',
  'help.startTitle': 'Getting started', 'help.loopTitle': 'Core loop', 'help.connectTitle': 'Everything connects',
  'help.loop': 'Gather → craft → build → produce → trade → research → expand. Harvesting lowers local habitat, market prices come from real stock and demand, and research unlocks new structures and recipes.',
  'help.connect': 'Settlers really work, earn wages, buy food and leave when they starve. What you sell becomes their consumption; what you buy reduces their supply. Structures stand on support and load, and collapse when support is lost.',
  'hud.condition': 'Condition {n}%', 'hud.dayShort': 'Day {d}', 'hud.feels': 'Feels {t}°C', 'hud.freshWater': 'Fresh water', 'hud.saltWater': 'Salt water (undrinkable)', 'hud.fuel': 'Fuel {n}', 'hud.load': 'Load {n}%',
  'hud.sheltered': 'Sheltered', 'hud.sleeping': 'Sleeping…', 'hud.underConstruction': 'Building {n}%', 'hud.wake': 'Press Q to wake up',
  'inv.have': 'Have', 'inv.heatProt': 'Heat prot.', 'inv.hint': 'Drag to move/equip · Right click to use/equip · Hotbar buttons assign 1–8', 'inv.hotbar': 'Hotbar', 'inv.insulation': 'Insulation', 'inv.selectHint': 'Select an item.',
  'key.camera': 'Toggle first/third person', 'key.cancel': 'Cancel action / wake', 'key.crouch': 'Crouch / dive', 'key.dismantle': 'Dismantle', 'key.hideHud': 'Hide HUD', 'key.hotbar': 'Use hotbar', 'key.interact': 'Interact / gather',
  'key.jump': 'Jump / swim up', 'key.move': 'Move', 'key.repairRotate': 'Repair · rotate (build mode)', 'key.run': 'Run', 'key.secondary': 'Secondary action',
  'map.center': 'Center on me', 'map.deathPack': 'Death pack', 'map.explored': 'Explored', 'map.others': 'Other structures', 'map.rendering': 'Rendering map', 'map.respawn': 'Respawn point', 'map.yours': 'Your structures',
  'market.hint': 'Prices move with stock in real time: selling many lowers the unit price, buying many raises it. Taxes go to the settlement treasury.',
  'msg.attrGrowth': 'Steady practice raised your {attr}!', 'q.high': 'High', 'q.low': 'Low', 'q.medium': 'Medium', 'research.showAll': 'Show all technologies',
  'sett.goods': 'goods traded', 'sett.happiness': 'Happiness', 'sett.households': 'Households', 'sett.housing': 'Housing', 'sett.jobs': 'Jobs', 'sett.output': 'Output', 'sett.population': 'Population', 'sett.staff': 'Staff', 'sett.treasury': 'Treasury',
  'settings.restart': '(applies on restart)', 'settings.timeScale': 'Time scale', 'settings.autosave': 'Autosave interval',
  'title.allowCreative': 'Allow creative mode', 'title.build': 'Build', 'title.character': 'Character', 'title.confirmDelete': 'Delete save "{name}"?', 'title.defaultWorld': 'New Frontier',
  'title.footer': 'Gather, build, trade and research on a procedurally generated planet. Every system is connected.', 'title.loadFailed': 'Load failed', 'title.loading': 'Loading…', 'title.namePlaceholder': 'Name',
  'title.survivalNeeds': 'Survival needs (hunger, thirst, temperature)', 'title.world': 'World',
  'diffdesc.peaceful': 'Very slow needs; nothing is lost on death.', 'diffdesc.easy': 'Slow needs; inventory kept on death.', 'diffdesc.normal': 'Standard survival. Inventory drops as a death pack.', 'diffdesc.hard': 'Fast needs. Equipment drops too.',
  'need.food': 'Food', 'need.water': 'Water', 'need.goods': 'Goods', 'need.housing': 'Housing', 'need.safety': 'Safety',
  'ent.active': 'Active', 'ent.idle': 'Idle', 'ent.insolvent': 'Insolvent', 'ent.closed': 'Closed',
  'rec.built': 'Built', 'rec.crafted': 'Crafted', 'rec.discoveries': 'Discoveries', 'rec.gathered': 'Gathered', 'rec.kills': 'Kills', 'rec.techs': 'Technologies', 'rec.traded': 'Trades', 'rec.distance': 'Distance (m)', 'rec.explored': 'Explored cells',
  'ach.first_harvest': 'First harvest', 'ach.lumberjack': 'Lumberjack', 'ach.miner': 'Miner', 'ach.craftsman': 'Craftsman', 'ach.builder': 'Builder', 'ach.merchant_prince': 'Merchant prince', 'ach.explorer': 'Explorer', 'ach.hunter': 'Hunter', 'ach.scientist': 'Scientist', 'ach.veteran': 'Veteran',
  'skillcat.combat': 'Combat', 'skillcat.engineering': 'Engineering', 'skillcat.construction': 'Construction', 'skillcat.exploration': 'Exploration', 'skillcat.science': 'Science', 'skillcat.economics': 'Economics', 'skillcat.diplomacy': 'Diplomacy', 'skillcat.ecology': 'Ecology', 'skillcat.automation': 'Automation', 'skillcat.spaceflight': 'Spaceflight',
  'cat.material': 'Material', 'cat.tool': 'Tool', 'cat.weapon': 'Weapon', 'cat.armor': 'Armor', 'cat.consumable': 'Consumable', 'cat.component': 'Component', 'cat.placeable': 'Placeable', 'cat.blueprint': 'Blueprint', 'cat.quest': 'Quest', 'cat.container': 'Container', 'cat.fuel': 'Fuel', 'cat.seed': 'Seed', 'cat.ammo': 'Ammo', 'cat.artifact': 'Artifact', 'cat.data': 'Data',
  'tool.axe': 'axe', 'tool.pickaxe': 'pickaxe', 'tool.hammer': 'hammer', 'tool.sickle': 'sickle', 'tool.shovel': 'shovel', 'tool.drill': 'drill', 'tool.scanner': 'scanner', 'tool.knife': 'knife',
  'station.workbench': 'Workbench', 'station.water': 'Well', 'station.cooking': 'Cooking (campfire/kitchen)', 'station.baking': 'Baking', 'station.furnace': 'Furnace', 'station.arc_furnace': 'Arc furnace', 'station.loom': 'Loom', 'station.tanning': 'Tanning rack', 'station.anvil': 'Anvil',
  'station.assembler': 'Assembler', 'station.refinery': 'Refinery', 'station.chemistry': 'Chemistry lab', 'station.electronics': 'Electronics bench', 'station.quantum_lab': 'Quantum lab',
  'bcat.structure': 'Structure', 'bcat.utility': 'Utility', 'bcat.industrial': 'Industry', 'bcat.storage': 'Storage', 'bcat.residential': 'Residential', 'bcat.agricultural': 'Agriculture', 'bcat.commercial': 'Commerce', 'bcat.research': 'Research', 'bcat.administrative': 'Administration',
  'bcat.medical': 'Medical', 'bcat.educational': 'Education', 'bcat.military': 'Military', 'bcat.ecology': 'Ecology', 'bcat.energy': 'Energy', 'bcat.automation': 'Automation', 'bcat.transportation': 'Transport', 'bcat.speculative': 'Speculative',
  'fn.storage': 'storage', 'fn.workstation': 'workstation', 'fn.housing': 'housing', 'fn.heat': 'heat', 'fn.light': 'light', 'fn.shelter': 'shelter', 'fn.bed': 'bed', 'fn.market': 'market', 'fn.farm': 'farming', 'fn.producer': 'auto-production', 'fn.extractor': 'extraction',
  'fn.generator': 'power', 'fn.research': 'research', 'fn.door': 'door', 'fn.water': 'water', 'fn.admin': 'administration', 'fn.clinic': 'clinic', 'fn.school': 'school', 'fn.defense': 'defense', 'fn.scanner': 'scanner', 'fn.restoration': 'restoration', 'fn.pole': 'power line',
  'fn.battery': 'battery', 'fn.conveyor': 'conveyor', 'fn.telescope': 'telescope', 'fn.launchpad': 'launch pad', 'fn.shipyard': 'shipyard', 'fn.portal': 'portal',
  'field.physics': 'Physics', 'field.chemistry': 'Chemistry', 'field.biology': 'Biology', 'field.materials': 'Materials', 'field.computing': 'Computing', 'field.robotics': 'Robotics', 'field.energy': 'Energy', 'field.construction': 'Construction', 'field.transportation': 'Transport',
  'field.medicine': 'Medicine', 'field.agriculture': 'Agriculture', 'field.astronomy': 'Astronomy', 'field.space': 'Space', 'field.civilization': 'Civilization', 'field.speculative': 'Speculative',
});

// ── M4: combat, creatures, weapons ──
Object.assign(ko, {
  'msg.killed': '{species}을(를) 쓰러뜨렸습니다.', 'msg.guardBroken': '방어가 무너졌습니다!', 'msg.dodged': '회피!',
  'hist.alphaKilled': '{name}이(가) 우두머리 {species}을(를) 쓰러뜨렸습니다',
  'err.cooldown': '아직 준비되지 않았습니다.', 'err.no_ammo': '탄약이 없습니다.', 'err.no_site': '현재 위치를 알 수 없습니다.', 'err.no_stamina': '기력이 부족합니다.',
  'err.not_grounded': '땅 위에서만 가능합니다.', 'err.not_weapon': '무기로 쓸 수 없는 도구입니다.', 'err.stunned': '기절 상태입니다.',
  'combat.hostile': '적대적', 'combat.alpha': '우두머리', 'combat.neutral': '중립', 'combat.prey': '온순', 'combat.attack': '공격', 'combat.shoot': '사격',
  'combat.sneak': '기습 가능', 'combat.ammo': '탄약 {count}', 'combat.blocking': '방어 중', 'combat.fists': '맨손',
  'ai.idle': '쉬는 중', 'ai.graze': '풀을 뜯는 중', 'ai.wander': '돌아다니는 중', 'ai.alert': '경계 중', 'ai.flee': '도망치는 중', 'ai.chase': '추격 중', 'ai.windup': '공격 준비!',
  'ai.recover': '숨 고르는 중', 'ai.return': '영역으로 복귀 중', 'ai.hunt': '사냥 중', 'ai.eat': '먹는 중',
  'help.combat': '전투: 무기를 들고 좌클릭으로 공격합니다. 우클릭을 누르고 있으면 방어(정면 피해 감소, 기력 소모), X로 회피(짧은 무적). 웅크리면(C) 동물에게 덜 들키고, 눈치채지 못한 대상을 공격하면 기습 피해가 2배입니다. 활은 화살이 필요하며 빗나간 화살은 회수할 수 있습니다. 밤에는 포식자가 더 많이 돌아다니지만, 불이 켜진 모닥불·횃불 근처에는 다가오지 않습니다.',
  'act.gatherX': '{name} 채집', 'act.pickupX': '{name} 줍기', 'act.buildX': '{name} 건설', 'act.openX': '{name} 열기', 'combat.attackX': '{name} 공격', 'combat.shootX': '{name} 사격',
  'help.combatTitle': '전투와 사냥', 'key.attack': '공격 / 사격', 'key.block': '방어 (누르고 있기)', 'key.dodge': '회피',
  'cause.creature': '야생동물의 공격', 'diag.creatures': '생물', 'diag.projectiles': '투사체', 'diag.drawn': '표시',
  'map.hostile': '적대 동물', 'map.animal': '동물', 'history.fauna': '야생 생물', 'history.faunaHint': '지역별 개체 수(사냥·서식지·오염·포식에 따라 변화)',
});
Object.assign(en, {
  'msg.killed': 'You brought down a {species}.', 'msg.guardBroken': 'Your guard was broken!', 'msg.dodged': 'Dodged!',
  'hist.alphaKilled': '{name} slew an alpha {species}',
  'err.cooldown': 'Not ready yet.', 'err.no_ammo': 'No ammunition.', 'err.no_site': 'Unknown location.', 'err.no_stamina': 'Not enough stamina.',
  'err.not_grounded': 'You need solid ground.', 'err.not_weapon': 'That tool cannot be used as a weapon.', 'err.stunned': 'You are stunned.',
  'combat.hostile': 'Hostile', 'combat.alpha': 'Alpha', 'combat.neutral': 'Neutral', 'combat.prey': 'Docile', 'combat.attack': 'Attack', 'combat.shoot': 'Shoot',
  'combat.sneak': 'Sneak attack', 'combat.ammo': 'Ammo {count}', 'combat.blocking': 'Blocking', 'combat.fists': 'Fists',
  'ai.idle': 'Resting', 'ai.graze': 'Grazing', 'ai.wander': 'Wandering', 'ai.alert': 'Alert', 'ai.flee': 'Fleeing', 'ai.chase': 'Chasing', 'ai.windup': 'About to strike!',
  'ai.recover': 'Recovering', 'ai.return': 'Returning to territory', 'ai.hunt': 'Hunting', 'ai.eat': 'Feeding',
  'help.combat': 'Combat: hold a weapon and left-click to attack. Hold right mouse to guard (reduces frontal damage, costs stamina) and press X to dodge (brief invulnerability). Crouching (C) makes animals notice you later, and hitting an unaware target deals double sneak damage. Bows need arrows; missed arrows can often be recovered. Predators roam more at night but avoid lit campfires and torches.',
  'act.gatherX': 'Gather {name}', 'act.pickupX': 'Pick up {name}', 'act.buildX': 'Build {name}', 'act.openX': 'Open {name}', 'combat.attackX': 'Attack {name}', 'combat.shootX': 'Shoot {name}',
  'help.combatTitle': 'Combat & hunting', 'key.attack': 'Attack / shoot', 'key.block': 'Guard (hold)', 'key.dodge': 'Dodge',
  'cause.creature': 'wild animal attack', 'diag.creatures': 'Creatures', 'diag.projectiles': 'Projectiles', 'diag.drawn': 'drawn',
  'map.hostile': 'Hostile animal', 'map.animal': 'Animal', 'history.fauna': 'Wildlife', 'history.faunaHint': 'Population by species (changes with hunting, habitat, pollution and predation)',
});

const DICTS: Record<Lang, Dict> = { ko, en };
let lang: Lang = 'ko';
const listeners: Array<() => void> = [];

/** Key sets per language (for completeness tests). */
export function dictionaryKeys(): Record<Lang, string[]> {
  return { ko: Object.keys(ko), en: Object.keys(en) };
}

export function getLang(): Lang {
  return lang;
}

export function setLang(l: Lang): void {
  lang = l;
  if (typeof document !== 'undefined') document.documentElement.lang = l;
  for (const f of listeners) f();
}

export function onLangChange(f: () => void): void {
  listeners.push(f);
}

export function hasKey(key: string): boolean {
  return key in DICTS[lang] || key in en;
}

/** Translate a UI key with {param} substitution; falls back to English, then the key. */
export function t(key: string, params: Record<string, string | number> = {}): string {
  const s = DICTS[lang][key] ?? en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k: string) => (params[k] !== undefined ? String(params[k]) : `{${k}}`));
}

/** Content text in the current language. */
export function L(text: LocalizedText | undefined, fallback = ''): string {
  return tr(text, lang, fallback);
}
