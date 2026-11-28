import './design-system/tokens/base.css';
import './design-system/tokens/semantic.css';
import './design-system/tokens/fonts.css';
import './design-system/tokens/tailwind.css';
import '@xterm/xterm/css/xterm.css';
import './design-system/tokens/components.css';
import './design-system/tokens/file-icons.css';
import './design-system/tokens/animations.css';
import './design-system/tokens/skins/field.css';
import './design-system/tokens/skins/ceramic.css';
import './design-system/tokens/skins/frost.css';
import './design-system/tokens/skins/moss.css';
import './design-system/tokens/skins/dusk.css';
import './design-system/tokens/skins/eink.css';
import './design-system/tokens/skins/arcade.css';
import './design-system/tokens/skins/pixel.css';
import './design-system/tokens/skins/neon.css';
import './design-system/tokens/skins/crt.css';
import './design-system/tokens/skins/paper.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { useI18nStore } from './core/i18n';
import { applySkinToDom, useSkinStore } from './skins';

const { activeSkin, glassEnabled, fxEnabled } = useSkinStore.getState();
applySkinToDom(activeSkin, glassEnabled, fxEnabled);
document.documentElement.lang = useI18nStore.getState().resolvedLocale;

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
