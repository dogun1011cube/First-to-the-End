/** Browser entry point. */
import './ui/styles.css';
import { App } from './ui/app';

const mount = document.getElementById('app')!;
new App(mount).boot().catch((e: Error) => {
  console.error(e);
  mount.innerHTML = '';
  const box = document.createElement('pre');
  box.className = 'fatal';
  box.textContent = `FIRST TO THE END failed to start:\n${e.stack ?? e.message}`;
  mount.appendChild(box);
});
