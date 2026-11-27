import type { IconPack } from '../../types';
import { frostActionIcons } from './actions';
import { frostCoreIcons } from './core';

export const nordicFrostIcons: IconPack = {
  ...frostActionIcons,
  ...frostCoreIcons,
};
