import type { IconPack } from '../../types';
import { cliIcons } from './cli';
import { fileSystemIcons } from './files';
import { peekIcons } from './peek';
import { statusIcons } from './status';
import { workspaceActionIcons } from './workspace-actions';
import { workspaceNavIcons } from './workspace-nav';

export const famicomArcadeIcons: IconPack = {
  ...workspaceNavIcons,
  ...workspaceActionIcons,
  ...fileSystemIcons,
  ...peekIcons,
  ...cliIcons,
  ...statusIcons,
};
