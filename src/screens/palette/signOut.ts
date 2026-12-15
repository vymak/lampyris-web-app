/*
 * Signing out from the palette, as Settings does it: the next connection starts on the overview, and the server's
 * templates and the palette's recent items go too.
 */
import { paths } from '@/app/paths';
import { signOut } from '@/data/settings';
import { dataSourceKey, removeTemplateSource } from '@/screens/templates/templateStore';
import { closeOverlay, forgetRecent } from './paletteStore';

export async function signOutNow(): Promise<void> {
  window.history.replaceState(null, '', paths.dashboard());
  const key = dataSourceKey();
  if (key) {
    removeTemplateSource(key);
    forgetRecent(key);
  }
  try {
    await signOut();
  } finally {
    closeOverlay();
  }
}
