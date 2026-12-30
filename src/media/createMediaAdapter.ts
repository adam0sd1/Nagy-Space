import type { MediaAdapter, MediaProviderKind } from './MediaAdapter';
import { DailyAdapter } from './DailyAdapter';
import { P2PAdapter } from './P2PAdapter';

export function createMediaAdapter(provider: MediaProviderKind): MediaAdapter {
  if (provider === 'daily') {
    return new DailyAdapter();
  }
  return new P2PAdapter();
}
