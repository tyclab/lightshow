import { pick } from '../state.js';
import { autoStatus } from '../transport-model.js';
import { settingsSig, saveSettings, at } from '../setup-state.js';

const CHANGES = [
  { key: 'effects', label: 'Effects', help: 'The effect of each look, and Rising Wall over a build-up.' },
  { key: 'colours', label: 'Colours', help: 'Four new base colours with each look.' },
  { key: 'accents', label: 'Accents', help: 'The burst on a drop or a spike, and the doubled pace of a build-up.' },
];

// The auto show is the live director (src/show/live-director.ts). Music's Auto show panel says what it is doing and holds
// the switches for what it changes (the settings' autoShow), saved as they are switched; the header's Auto show switch
// starts and stops it.
export function AutoMode() {
  const status = autoStatus(pick(['live']));
  const data = settingsSig.value;
  const stored = at(data && data.settings, 'autoShow') || {};
  const save = async (key, box) => {
    const res = await saveSettings({ autoShow: { [key]: box.checked } });
    if (!res.ok) box.checked = !box.checked;
  };
  return (
    <section class="panel setup-section auto-show" aria-labelledby="auto-show-title">
      <header class="panel-head">
        <h2 class="panel-title" id="auto-show-title">Auto show</h2>
        <span class={`auto-badge auto-badge-${status.id}`}>{status.text}</span>
      </header>
      <p class="section-desc">Answers what the live input hears. The Auto show switch in the header starts and stops it.</p>
      <p class="auto-show-status" role="status">{status.title}</p>
      <div class="setting-rows" role="group" aria-labelledby="auto-show-changes-title">
        <h3 class="panel-title" id="auto-show-changes-title">Auto show changes</h3>
        {CHANGES.map(({ key, label, help }) => (
          <div key={key} class="setting-row">
            <div class="setting-field">
              <label for={`auto-show-${key}`}>{label}</label>
              <div class="setting-control">
                <input id={`auto-show-${key}`} type="checkbox" checked={stored[key] !== false} disabled={!data}
                  aria-describedby={`auto-show-${key}-help`} onChange={(e) => save(key, e.currentTarget)} />
              </div>
            </div>
            <p class="setting-help" id={`auto-show-${key}-help`}>{help}</p>
          </div>
        ))}
        <p class="setting-help">With Colours on, each look gives the effects new base colours; a palette picked on Show plays over
          them until the effect changes, and on a classic pattern until the next look.</p>
      </div>
    </section>
  );
}
