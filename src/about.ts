// The about page's Router presets, listed from the presets file.
import presets from '../presets.json';

document.getElementById('presets')!.replaceChildren(...presets.routers.flatMap((p) => [
  Object.assign(document.createElement('dt'), { textContent: p.name }),
  Object.assign(document.createElement('dd'), { textContent: p.provenance }),
]));
