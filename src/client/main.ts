/** Browser entry point: loads content, shows the title screen and runs the game. */
import './styles.css';
import { loadGameContent } from '../sim/content/coreMod';
import { loadSettings } from './storage';
import { setLang } from './i18n';
import { AudioEngine } from './audio';
import { TitleScreen } from './ui/title';
import { Game } from './game';

const app = document.getElementById('app')!;
const settings = loadSettings();
setLang(settings.lang);
document.documentElement.style.setProperty('--ui-scale', String(settings.uiScale));
document.body.classList.toggle('colorblind', settings.colorblind);
const audio = new AudioEngine();
audio.setVolume(settings.volume);

const { db: content, report } = loadGameContent();
if (report.rejected.length) console.error('[content] rejected mods', report.rejected);
for (const w of report.warnings) console.warn('[content]', w);

let game: Game | null = null;

function showTitle(): void {
  if (game) {
    game.dispose();
    game = null;
  }
  const title = new TitleScreen(app, content, settings, {
    start(auth, slot) {
      title.dispose();
      game = new Game(app, auth, { settings, audio, slot, onExit: () => showTitle() });
      (window as unknown as { __game?: Game }).__game = game;
      game.start();
    },
  });
}

window.addEventListener('error', (e) => console.error('[uncaught]', e.message));
if (new URLSearchParams(location.search).has('debug')) void import('./debug').then((m) => m.installDebug(() => game));
showTitle();
