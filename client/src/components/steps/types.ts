import type { EpisodeDetail, EpisodeSettingsReq, StepSummary } from '@manju/shared';
import type { LightboxMedia } from '../MediaLightbox';

export interface FileBufferState {
  relPath: string;
  content: string;
  savedContent: string;
  sha256: string;
  readOnly: boolean;
  exists: boolean;
  loading: boolean;
  saving: boolean;
  conflictMessage: string | null;
}

export interface StepPanelProps {
  projectId: string;
  seasonId: string;
  episode: EpisodeDetail;
  stepSummary: StepSummary;
  fileState?: FileBufferState;
  filesMap?: Record<string, FileBufferState>;
  onEnsureFile?: (relPath: string) => void;
  onEditContent: (relPath: string, nextContent: string) => void;
  onSaveFile: (relPath: string) => Promise<void>;
  onReloadFile: (relPath: string) => Promise<void>;
  onRefreshEpisode: () => Promise<void>;
  onUpdateSettings?: (patch: EpisodeSettingsReq) => Promise<boolean>;
  settingsSaving?: boolean;
  onOpenLightbox: (media: LightboxMedia) => void;
  validationVersion?: number;
}
