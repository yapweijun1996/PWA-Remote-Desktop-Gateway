/** Offline shell contains no node, identity, clipboard or desktop data. */
import {setupPreferences} from './preferences.mjs';
import {applyTranslations} from './i18n.mjs';
import {keepPageScale} from './page-scale.mjs';
keepPageScale();
setupPreferences();
applyTranslations();
