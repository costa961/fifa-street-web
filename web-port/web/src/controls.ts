// The keyboard controls dialog, on the start page and on the friend's page.
import { ACTIONS, DEFAULT_BINDINGS, RESERVED_KEYS, keyName, keyboardPlayer, loadBindings, saveBindings, setKeyboardPlayer, type Action } from './input';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function setupControls() {
  const dialog = $<HTMLDialogElement>('controlsDlg'), table = $('keytable'), player2 = document.querySelector<HTMLInputElement>('#keyboardP2');
  let bindings = loadBindings();
  let waiting: Action | null = null;
  function drawControls() {
    table.replaceChildren(...ACTIONS.flatMap(([action, label]) => {
      const name = document.createElement('span'), button = document.createElement('button');
      name.textContent = label;
      button.className = waiting === action ? 'secondary waiting' : 'secondary';
      button.textContent = waiting === action ? 'Press a key' : keyName(bindings[action]);
      button.setAttribute('aria-label', `${label}: ${button.textContent}`);
      button.onclick = () => { waiting = action; drawControls(); };
      return [name, button];
    }));
  }
  dialog.addEventListener('keydown', e => {
    if (!waiting) return;
    e.preventDefault();
    if (RESERVED_KEYS.has(e.code)) return;
    for (const [other] of ACTIONS) if (other !== waiting && bindings[other] === e.code) bindings[other] = bindings[waiting];
    bindings[waiting] = e.code;
    waiting = null;
    saveBindings(bindings);
    drawControls();
  });
  if (player2) {   // not on the friend's page
    player2.checked = keyboardPlayer() === 2;
    player2.onchange = () => setKeyboardPlayer(player2.checked ? 2 : 1);
  }
  $('controls').onclick = () => { waiting = null; drawControls(); dialog.showModal(); };
  $('controlsReset').onclick = () => { bindings = { ...DEFAULT_BINDINGS }; saveBindings(bindings); waiting = null; drawControls(); };
  $('controlsClose').onclick = () => dialog.close();
}
